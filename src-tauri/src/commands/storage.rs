use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

use tauri::{AppHandle, Manager};

use crate::compat;
use crate::db::{self, DbState};
use crate::models::dto::IpcResult;
use crate::models::storage::{
    StorageCapabilities, StorageCategory, StorageMeasurement, StorageOverview, StoragePartTypeRow,
    StorageProjectRow, StorageSessionPage,
};
use crate::schema::SchemaMode;

#[derive(Clone)]
struct CacheEntry {
    key: CacheKey,
    shell: StorageOverview,
    snapshot: Option<compat::storage::StorageSnapshot>,
    snapshot_computing: bool,
    snapshot_computing_since: Option<Instant>,
    snapshot_failed: bool,
    exact_categories: Option<Vec<StorageCategory>>,
    exact_partial: bool,
    exact_computing: bool,
    exact_computing_since: Option<Instant>,
    exact_failed: bool,
    /// 当 DB 文件 key 变化但仍有上一份可用快照时，先返回它（SWR），避免空壳闪烁。
    stale_overview: Option<StorageOverview>,
}

const EXACT_TIMEOUT: Duration = Duration::from_secs(30);
const FAST_TIMEOUT: Duration = Duration::from_secs(30);

fn should_abandon_exact(started: Option<Instant>, now: Instant, timeout: Duration) -> bool {
    started
        .map(|s| now.saturating_duration_since(s) > timeout)
        .unwrap_or(false)
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct CacheKey {
    path: String,
    db_mtime_ms: u128,
    db_len: u64,
    wal_mtime_ms: u128,
    wal_len: u64,
}

fn overview_cache() -> &'static Mutex<Option<CacheEntry>> {
    static CACHE: OnceLock<Mutex<Option<CacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

fn snapshot_build_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn snapshot_generation() -> &'static AtomicU64 {
    static GEN: OnceLock<AtomicU64> = OnceLock::new();
    GEN.get_or_init(|| AtomicU64::new(0))
}

fn should_store_snapshot(generation_at_start: u64, current_generation: u64) -> bool {
    generation_at_start == current_generation
}

fn mark_snapshot_failed(cache: &mut Option<CacheEntry>, key: &CacheKey, generation_at_start: u64, current_generation: u64) {
    if !should_store_snapshot(generation_at_start, current_generation) {
        return;
    }
    if let Some(entry) = cache.as_mut() {
        if &entry.key == key {
            entry.snapshot_computing = false;
            entry.snapshot_computing_since = None;
            entry.snapshot_failed = true;
        }
    }
}

pub fn invalidate_storage_cache() {
    snapshot_generation().fetch_add(1, Ordering::SeqCst);
    if let Ok(mut guard) = overview_cache().lock() {
        *guard = None;
    }
}

fn file_sig(path: &str) -> (u128, u64) {
    let Ok(meta) = std::fs::metadata(path) else {
        return (0, 0);
    };
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);
    (mtime, meta.len())
}

fn cache_key_for(path: &str) -> Option<CacheKey> {
    let db_meta = std::fs::metadata(path).ok()?;
    let db_mtime_ms = db_meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let (wal_mtime_ms, wal_len) = file_sig(&format!("{path}-wal"));
    Some(CacheKey {
        path: path.to_string(),
        db_mtime_ms,
        db_len: db_meta.len(),
        wal_mtime_ms,
        wal_len,
    })
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn with_measurement(mut overview: StorageOverview, measurement: StorageMeasurement) -> StorageOverview {
    overview.measurement = measurement;
    overview
}

fn best_overview_from_entry(entry: &CacheEntry) -> Option<StorageOverview> {
    // Prefer the most complete data we already have.
    let mut value = if let Some(snapshot) = &entry.snapshot {
        if let Some(exact) = &entry.exact_categories {
            let mut v = snapshot.overview.clone();
            v.categories = exact.clone();
            v.partial = entry.exact_partial;
            v.measurement = StorageMeasurement::Exact;
            v
        } else {
            snapshot.overview.clone()
        }
    } else if let Some(stale) = &entry.stale_overview {
        let mut v = stale.clone();
        v.refreshing = false;
        v
    } else if !entry.shell.categories.is_empty() {
        entry.shell.clone()
    } else {
        return None;
    };
    if value.categories.is_empty() {
        return None;
    }
    value.refreshing = true;
    Some(value)
}

fn stale_overview_for_key(entry: &CacheEntry, new_key: &CacheKey) -> Option<StorageOverview> {
    if entry.key.path != new_key.path || entry.key == *new_key {
        return None;
    }
    best_overview_from_entry(entry)
}

fn stale_overview_for_same_path(entry: &CacheEntry, key: &CacheKey) -> Option<StorageOverview> {
    if entry.key.path != key.path {
        return None;
    }
    best_overview_from_entry(entry)
}

fn merge_exact_categories(
    fast: &StorageOverview,
    dbstat: &[compat::storage::CategoryBytes],
) -> (Vec<StorageCategory>, bool) {
    use std::collections::BTreeMap;
    let mut by_key: BTreeMap<String, i64> = BTreeMap::new();
    for row in dbstat {
        *by_key.entry(row.key.clone()).or_insert(0) += row.bytes;
    }

    let mut categories: Vec<StorageCategory> = fast
        .categories
        .iter()
        .filter(|c| {
            c.key != "index_overhead" && c.key != "freelist" && c.key != "wal" && c.key != "other"
        })
        .cloned()
        .collect();

    let mut known_payload: i64 = 0;
    let mut partial = fast.partial;
    for c in &mut categories {
        if let Some(bytes) = by_key.get(&c.key) {
            c.bytes = (*bytes).max(0);
            c.available = true;
        }
        known_payload = known_payload.saturating_add(c.bytes.max(0));
    }

    let other_bytes = by_key.get("other").copied().unwrap_or(0).max(0);
    if other_bytes > 0 {
        categories.push(StorageCategory {
            key: "other".to_string(),
            label: "其他表".to_string(),
            bytes: other_bytes,
            share_percent: 0.0,
            available: true,
            detail: Some("dbstat: 非核心业务表".to_string()),
        });
    }

    let index_overhead_bytes = by_key.get("index_overhead").copied().unwrap_or(0).max(0);
    let freelist_bytes = fast.freelist_bytes.max(0);
    let wal_bytes = fast.wal_bytes.max(0);
    let total_bytes = fast.total_bytes;

    let known_before_residual = known_payload
        .saturating_add(other_bytes)
        .saturating_add(index_overhead_bytes)
        .saturating_add(freelist_bytes)
        .saturating_add(wal_bytes);
    let residual_adjustment = total_bytes - known_before_residual;
    if residual_adjustment != 0 {
        partial = true;
    }
    let index_overhead = (index_overhead_bytes + residual_adjustment).max(0);

    categories.push(StorageCategory {
        key: "index_overhead".to_string(),
        label: "索引/元数据开销".to_string(),
        bytes: index_overhead,
        share_percent: 0.0,
        available: true,
        detail: Some("dbstat 索引/元数据 + 对账残差".to_string()),
    });
    categories.push(StorageCategory {
        key: "freelist".to_string(),
        label: "空闲页".to_string(),
        bytes: freelist_bytes,
        share_percent: 0.0,
        available: true,
        detail: Some("PRAGMA freelist_count * page_size".to_string()),
    });
    categories.push(StorageCategory {
        key: "wal".to_string(),
        label: "WAL 日志".to_string(),
        bytes: wal_bytes,
        share_percent: 0.0,
        available: true,
        detail: Some("数据库 -wal 文件大小".to_string()),
    });

    let denom = if total_bytes > 0 {
        total_bytes as f64
    } else {
        1.0
    };
    for c in &mut categories {
        c.share_percent = (c.bytes.max(0) as f64) * 100.0 / denom;
    }
    let sum: i64 = categories.iter().map(|c| c.bytes).sum();
    if sum != total_bytes {
        if let Some(idx) = categories.iter_mut().find(|c| c.key == "index_overhead") {
            idx.bytes += total_bytes - sum;
            idx.share_percent = (idx.bytes.max(0) as f64) * 100.0 / denom;
            partial = true;
        }
    }
    (categories, partial)
}

fn ensure_snapshot(
    state: &DbState,
    force: bool,
) -> Result<(Option<CacheKey>, compat::storage::StorageSnapshot), String> {
    let pool = state.clone_inner();
    let conn = db::get_db(&pool)?;
    let path = conn.path().unwrap_or("").to_string();
    let mode = state.schema().map(|s| s.mode).unwrap_or(SchemaMode::Unsupported);
    let key = cache_key_for(&path);

    let Some(key) = key else {
        // In-memory / unstatable DB path: build directly, no cache.
        let snapshot = compat::storage::snapshot(&conn, mode).map_err(|e| e.to_string())?;
        return Ok((None, snapshot));
    };

    if !force {
        if let Ok(guard) = overview_cache().lock() {
            if let Some(entry) = guard.as_ref() {
                if entry.key == key {
                    if let Some(snapshot) = &entry.snapshot {
                        return Ok((Some(key.clone()), snapshot.clone()));
                    }
                }
            }
        }
    } else {
        invalidate_storage_cache();
    }

    let _build_guard = snapshot_build_lock().lock().unwrap_or_else(|e| e.into_inner());
    // double-check after lock
    if !force {
        if let Ok(guard) = overview_cache().lock() {
            if let Some(entry) = guard.as_ref() {
                if entry.key == key {
                    if let Some(snapshot) = &entry.snapshot {
                        return Ok((Some(key.clone()), snapshot.clone()));
                    }
                }
            }
        }
    }

    let generation_at_start = snapshot_generation().load(Ordering::SeqCst);
    let shell = match compat::storage::overview_shell(&conn, mode) {
        Ok(v) => v,
        Err(e) => {
            if let Ok(mut guard) = overview_cache().lock() {
                mark_snapshot_failed(&mut guard, &key, generation_at_start, snapshot_generation().load(Ordering::SeqCst));
            }
            return Err(e.to_string());
        }
    };
    if should_store_snapshot(generation_at_start, snapshot_generation().load(Ordering::SeqCst)) {
        if let Ok(mut guard) = overview_cache().lock() {
            let dominated = guard.as_ref().is_some_and(|e| e.key == key && (e.snapshot.is_some() || e.snapshot_computing));
            if !dominated {
                *guard = Some(CacheEntry {
                    key: key.clone(),
                    shell: shell.clone(),
                    snapshot: None,
                    snapshot_computing: true,
                    snapshot_computing_since: Some(Instant::now()),
                    snapshot_failed: false,
                    exact_categories: None,
                    exact_partial: false,
                    exact_computing: false,
                    exact_computing_since: None,
                    exact_failed: false,
                    stale_overview: None,
                });
            }
        }
    }

    let snapshot = match compat::storage::snapshot(&conn, mode) {
        Ok(v) => v,
        Err(e) => {
            if let Ok(mut guard) = overview_cache().lock() {
                mark_snapshot_failed(&mut guard, &key, generation_at_start, snapshot_generation().load(Ordering::SeqCst));
            }
            return Err(e.to_string());
        }
    };
    let current_generation = snapshot_generation().load(Ordering::SeqCst);
    if should_store_snapshot(generation_at_start, current_generation) {
        if let Ok(mut guard) = overview_cache().lock() {
            match guard.as_mut() {
                Some(entry) if entry.key == key => {
                    entry.snapshot = Some(snapshot.clone());
                    entry.snapshot_computing = false;
                    entry.snapshot_computing_since = None;
                    entry.snapshot_failed = false;
                    entry.stale_overview = None;
                }
                None => {
                    *guard = Some(CacheEntry {
                        key: key.clone(),
                        shell,
                        snapshot: Some(snapshot.clone()),
                        snapshot_computing: false,
                        snapshot_computing_since: None,
                        snapshot_failed: false,
                        exact_categories: None,
                        exact_partial: false,
                        exact_computing: false,
                        exact_computing_since: None,
                        exact_failed: false,
                        stale_overview: None,
                    });
                }
                Some(_) => {
                    // Stale build finished after key changed; do not overwrite newer cache.
                }
            }
        }
    } else {
        log::debug!("storage snapshot build finished for stale generation; skipping cache store");
    }
    Ok((Some(key), snapshot))
}

/// DB 打开后后台预热：构建共享 snapshot 并写入缓存，避免首屏首个 storage 请求冷启动过慢。
pub fn prewarm_overview(state: &DbState) {
    let state = state.clone();
    std::thread::spawn(move || {
        let _ = ensure_snapshot(&state, false);
    });
}

fn spawn_exact_job(state: DbState, key: CacheKey, fast: StorageOverview, mode: SchemaMode) {
    let bg_pool = state.clone_inner();
    std::thread::spawn(move || {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            (|| -> Result<(Vec<StorageCategory>, bool), String> {
                let conn = db::get_db(&bg_pool)?;
                let rows = compat::storage::dbstat_breakdown(&conn, mode)?;
                Ok(merge_exact_categories(&fast, &rows))
            })()
        }))
        .unwrap_or_else(|_| Err("dbstat panicked".to_string()));

        if let Ok(mut guard) = overview_cache().lock() {
            if let Some(entry) = guard.as_mut() {
                if entry.key == key {
                    match result {
                        Ok((categories, partial)) => {
                            entry.exact_categories = Some(categories);
                            entry.exact_partial = partial;
                            entry.exact_computing = false;
                            entry.exact_computing_since = None;
                            entry.exact_failed = false;
                            if let Some(s) = entry.snapshot.as_mut() {
                                s.overview.partial = partial;
                                s.overview.computed_at = now_ms();
                            }
                        }
                        Err(err) => {
                            log::warn!("storage exact(dbstat) failed, degrade to fast: {}", err);
                            entry.exact_computing = false;
                            entry.exact_computing_since = None;
                            entry.exact_failed = true;
                        }
                    }
                }
            }
        }
    });
}

fn spawn_snapshot_job(state: DbState, key: CacheKey) {
    std::thread::spawn(move || {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            ensure_snapshot(&state, false)
        }))
        .unwrap_or_else(|_| Err("snapshot panicked".to_string()));

        match result {
            Ok((Some(k), snapshot)) => {
                // ensure_snapshot already stored snapshot; start exact if needed.
                let mut should_spawn_exact = false;
                let mut fast_for_exact: Option<StorageOverview> = None;
                if let Ok(mut guard) = overview_cache().lock() {
                    if let Some(entry) = guard.as_mut() {
                        if entry.key == k && entry.exact_categories.is_none() && !entry.exact_computing && !entry.exact_failed {
                            entry.exact_computing = true;
                            entry.exact_computing_since = Some(Instant::now());
                            should_spawn_exact = true;
                            fast_for_exact = Some(snapshot.overview.clone());
                        }
                    }
                }
                if should_spawn_exact {
                    if let Some(fast) = fast_for_exact {
                        let mode = state.schema().map(|s| s.mode).unwrap_or(SchemaMode::Unsupported);
                        spawn_exact_job(state, k, fast, mode);
                    }
                }
            }
            Ok((None, _)) => {
                // Unstatable path: no cache/exact background job.
            }
            Err(err) => {
                log::warn!("storage snapshot build failed: {}", err);
                if let Ok(mut guard) = overview_cache().lock() {
                    if let Some(entry) = guard.as_mut() {
                        if entry.key == key {
                            entry.snapshot_computing = false;
                            entry.snapshot_computing_since = None;
                            entry.snapshot_failed = true;
                            entry.shell.partial = true;
                        }
                    }
                }
            }
        }
    });
}

/// storage:capabilities — 探测当前库可用的存储归因能力（只读）。
#[tauri::command]
pub async fn storage_capabilities(app: AppHandle) -> IpcResult<StorageCapabilities> {
    let state = app.state::<DbState>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let pool = state.clone_inner();
        let conn = match db::get_db(&pool) {
            Ok(c) => c,
            Err(e) => return IpcResult::err(e),
        };
        match compat::storage::capabilities(&conn) {
            Ok(caps) => IpcResult::ok(caps),
            Err(e) => IpcResult::err(e.to_string()),
        }
    })
    .await
    .unwrap_or_else(|e| IpcResult::err(format!("thread error: {e}")))
}

/// storage:overview — 快速体积归因（只读，默认走缓存；分类/精确层后台计算）。
#[tauri::command]
pub async fn storage_overview(app: AppHandle, force: Option<bool>) -> IpcResult<StorageOverview> {
    let state = app.state::<DbState>().inner().clone();
    let force = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let pool = state.clone_inner();
        let conn = match db::get_db(&pool) {
            Ok(c) => c,
            Err(e) => return IpcResult::err(e),
        };

        let path = conn.path().unwrap_or("").to_string();
        let key = cache_key_for(&path);
        let mut forced_stale: Option<StorageOverview> = None;
        if !force {
            if let Some(k) = key.clone() {
                if let Ok(mut guard) = overview_cache().lock() {
                    if let Some(entry) = guard.as_mut() {
                        if entry.key == k {
                            if entry.snapshot_computing
                                && should_abandon_exact(entry.snapshot_computing_since, Instant::now(), FAST_TIMEOUT)
                            {
                                log::warn!("storage snapshot build timeout, degrade to shell");
                                entry.snapshot_computing = false;
                                entry.snapshot_computing_since = None;
                                entry.snapshot_failed = true;
                                entry.shell.partial = true;
                            }

                            if let Some(exact) = &entry.exact_categories {
                                if let Some(snapshot) = &entry.snapshot {
                                    let mut value = snapshot.overview.clone();
                                    value.categories = exact.clone();
                                    value.measurement = StorageMeasurement::Exact;
                                    value.partial = entry.exact_partial;
                                    return IpcResult::ok(value);
                                }
                            }

                            if let Some(snapshot) = &entry.snapshot {
                                if entry.exact_computing
                                    && should_abandon_exact(entry.exact_computing_since, Instant::now(), EXACT_TIMEOUT)
                                {
                                    log::warn!("storage exact(dbstat) timeout, degrade to fast");
                                    entry.exact_computing = false;
                                    entry.exact_computing_since = None;
                                    entry.exact_failed = true;
                                }
                                if entry.exact_computing {
                                    return IpcResult::ok(with_measurement(snapshot.overview.clone(), StorageMeasurement::Computing));
                                }
                                if !entry.exact_computing && !entry.exact_failed && entry.exact_categories.is_none() {
                                    entry.exact_computing = true;
                                    entry.exact_computing_since = Some(Instant::now());
                                    let fast_clone = snapshot.overview.clone();
                                    let mode = state.schema().map(|s| s.mode).unwrap_or(SchemaMode::Unsupported);
                                    drop(guard);
                                    spawn_exact_job(state.clone(), k.clone(), fast_clone.clone(), mode);
                                    return IpcResult::ok(with_measurement(fast_clone, StorageMeasurement::Computing));
                                }
                                return IpcResult::ok(snapshot.overview.clone());
                            }

                            if entry.snapshot_computing {
                                if let Some(stale) = &entry.stale_overview {
                                    return IpcResult::ok(stale.clone());
                                }
                                return IpcResult::ok(entry.shell.clone());
                            }
                            // snapshot failed previously - retry by falling through
                        } else if let Some(stale) = stale_overview_for_key(entry, &k) {
                            // SWR: key 变化（通常是 WAL/mtime）但已有旧快照，先返回旧数据并后台重建。
                            let stale_clone = stale.clone();
                            let shell = match compat::storage::overview_shell(&conn, state.schema().map(|s| s.mode).unwrap_or(SchemaMode::Unsupported)) {
                                Ok(v) => v,
                                Err(_) => entry.shell.clone(),
                            };
                            *entry = CacheEntry {
                                key: k.clone(),
                                shell,
                                snapshot: None,
                                snapshot_computing: true,
                                snapshot_computing_since: Some(Instant::now()),
                                snapshot_failed: false,
                                exact_categories: None,
                                exact_partial: false,
                                exact_computing: false,
                                exact_computing_since: None,
                                exact_failed: false,
                                stale_overview: Some(stale_clone.clone()),
                            };
                            drop(guard);
                            spawn_snapshot_job(state.clone(), k.clone());
                            return IpcResult::ok(stale_clone);
                        }
                    }
                }
            }
        } else {
            // force refresh: 保留旧数据给前端，避免骨架闪烁；仍然使旧缓存失效并提升 generation。
            if let Some(k) = key.clone() {
                if let Ok(guard) = overview_cache().lock() {
                    if let Some(entry) = guard.as_ref() {
                        forced_stale = stale_overview_for_same_path(entry, &k);
                    }
                }
            }
            invalidate_storage_cache();
        }

        let mode = state.schema().map(|s| s.mode).unwrap_or(SchemaMode::Unsupported);
        let shell = match compat::storage::overview_shell(&conn, mode) {
            Ok(v) => v,
            Err(e) => return IpcResult::err(e.to_string()),
        };

        let Some(k) = key else {
            return match compat::storage::overview_fast(&conn, mode) {
                Ok(v) => IpcResult::ok(v),
                Err(e) => IpcResult::err(e.to_string()),
            };
        };

        let mut stale = forced_stale;
        if stale.is_none() {
            if let Ok(guard) = overview_cache().lock() {
                if let Some(entry) = guard.as_ref() {
                    stale = stale_overview_for_same_path(entry, &k);
                }
            }
        }
        if let Ok(mut guard) = overview_cache().lock() {
            *guard = Some(CacheEntry {
                key: k.clone(),
                shell: shell.clone(),
                snapshot: None,
                snapshot_computing: true,
                snapshot_computing_since: Some(Instant::now()),
                snapshot_failed: false,
                exact_categories: None,
                exact_partial: false,
                exact_computing: false,
                exact_computing_since: None,
                exact_failed: false,
                stale_overview: stale.clone(),
            });
        }

        spawn_snapshot_job(state, k);
        if let Some(stale) = stale {
            return IpcResult::ok(stale);
        }
        IpcResult::ok(shell)
    })
    .await
    .unwrap_or_else(|e| IpcResult::err(format!("thread error: {e}")))
}

/// storage:by-project — 项目级体积归因（只读，共享 snapshot）。
#[tauri::command]
pub async fn storage_by_project(app: AppHandle) -> IpcResult<Vec<StorageProjectRow>> {
    let state = app.state::<DbState>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || match ensure_snapshot(&state, false) {
        Ok((_, snapshot)) => IpcResult::ok(snapshot.projects),
        Err(e) => IpcResult::err(e),
    })
    .await
    .unwrap_or_else(|e| IpcResult::err(format!("thread error: {e}")))
}

/// storage:by-session — 会话级体积归因（只读，共享 snapshot 内存过滤/分页）。
#[tauri::command]
pub async fn storage_by_session(
    app: AppHandle,
    project_id: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
    sort: Option<String>,
) -> IpcResult<StorageSessionPage> {
    let state = app.state::<DbState>().inner().clone();
    let limit = limit.unwrap_or(50);
    let offset = offset.unwrap_or(0);
    let sort = sort.unwrap_or_else(|| "reclaim".to_string());
    tauri::async_runtime::spawn_blocking(move || match ensure_snapshot(&state, false) {
        Ok((_, snapshot)) => IpcResult::ok(compat::storage::filter_sort_page_sessions(
            snapshot.sessions,
            project_id,
            limit,
            offset,
            &sort,
        )),
        Err(e) => IpcResult::err(e),
    })
    .await
    .unwrap_or_else(|e| IpcResult::err(format!("thread error: {e}")))
}

/// storage:by-part-type — Part 类型体积归因（只读）。
#[tauri::command]
pub async fn storage_by_part_type(
    app: AppHandle,
    session_id: Option<String>,
) -> IpcResult<Vec<StoragePartTypeRow>> {
    let state = app.state::<DbState>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let pool = state.clone_inner();
        let conn = match db::get_db(&pool) {
            Ok(c) => c,
            Err(e) => return IpcResult::err(e),
        };
        let mode = state.schema().map(|s| s.mode).unwrap_or(SchemaMode::Unsupported);
        match compat::storage::by_part_type(&conn, mode, session_id.as_deref()) {
            Ok(rows) => IpcResult::ok(rows),
            Err(e) => IpcResult::err(e.to_string()),
        }
    })
    .await
    .unwrap_or_else(|e| IpcResult::err(format!("thread error: {e}")))
}

#[cfg(test)]
mod tests {
    use super::{cache_key_for, merge_exact_categories, should_abandon_exact};
    use crate::compat::storage::CategoryBytes;
    use crate::models::storage::{StorageCategory, StorageMeasurement, StorageOverview};
    use std::fs;
    use std::time::{Duration, Instant};

    #[test]
    fn snapshot_generation_guard_blocks_stale_writeback() {
        assert!(super::should_store_snapshot(3, 3));
        assert!(!super::should_store_snapshot(3, 4));
        assert!(!super::should_store_snapshot(0, 1));
    }

    #[test]
    fn mark_snapshot_failed_only_clears_matching_key_and_generation() {
        fn entry(key: &str, computing: bool) -> super::CacheEntry {
            super::CacheEntry {
                key: super::CacheKey {
                    path: key.to_string(),
                    db_mtime_ms: 1,
                    db_len: 1,
                    wal_mtime_ms: 0,
                    wal_len: 0,
                },
                shell: StorageOverview {
                    file_bytes: 0, wal_bytes: 0, total_bytes: 0, freelist_bytes: 0, page_bytes: 0,
                    categories: vec![], measurement: StorageMeasurement::Computing, computed_at: 0, partial: false, refreshing: false,
                },
                snapshot: None,
                snapshot_computing: computing,
                snapshot_computing_since: Some(std::time::Instant::now()),
                snapshot_failed: false,
                exact_categories: None,
                exact_partial: false,
                exact_computing: false,
                exact_computing_since: None,
                exact_failed: false,
                stale_overview: None,
            }
        }

        let key = super::CacheKey { path: "a".into(), db_mtime_ms: 1, db_len: 1, wal_mtime_ms: 0, wal_len: 0 };
        let mut cache = Some(entry("a", true));
        super::mark_snapshot_failed(&mut cache, &key, 1, 1);
        let c = cache.unwrap();
        assert!(!c.snapshot_computing);
        assert!(c.snapshot_computing_since.is_none());
        assert!(c.snapshot_failed);

        let mut cache = Some(entry("b", true));
        super::mark_snapshot_failed(&mut cache, &key, 1, 1);
        let c = cache.unwrap();
        assert!(c.snapshot_computing, "different key must not be touched");
        assert!(!c.snapshot_failed);

        let mut cache = Some(entry("a", true));
        super::mark_snapshot_failed(&mut cache, &key, 1, 2);
        let c = cache.unwrap();
        assert!(c.snapshot_computing, "stale generation must not mutate cache");
        assert!(!c.snapshot_failed);
    }

    #[test]
    fn storage_exact_timeout_helper() {
        let now = Instant::now();
        assert!(!should_abandon_exact(Some(now), now, Duration::from_secs(30)));
        assert!(!should_abandon_exact(
            Some(now),
            now + Duration::from_secs(30),
            Duration::from_secs(30)
        ));
        assert!(should_abandon_exact(
            Some(now),
            now + Duration::from_secs(31),
            Duration::from_secs(30)
        ));
        assert!(!should_abandon_exact(None, now, Duration::from_secs(30)));
    }

    #[test]
    fn merge_exact_categories_keeps_other_bucket() {
        let fast = StorageOverview {
            file_bytes: 1000,
            wal_bytes: 50,
            total_bytes: 1000,
            freelist_bytes: 100,
            page_bytes: 950,
            refreshing: false,
            categories: vec![
                StorageCategory {
                    key: "messages".into(),
                    label: "消息".into(),
                    bytes: 10,
                    share_percent: 0.0,
                    available: true,
                    detail: None,
                },
                StorageCategory {
                    key: "content_blocks".into(),
                    label: "内容块".into(),
                    bytes: 20,
                    share_percent: 0.0,
                    available: true,
                    detail: None,
                },
                StorageCategory {
                    key: "archive".into(),
                    label: "归档事件".into(),
                    bytes: 0,
                    share_percent: 0.0,
                    available: false,
                    detail: None,
                },
                StorageCategory {
                    key: "legacy_frozen".into(),
                    label: "旧表冻结数据".into(),
                    bytes: 0,
                    share_percent: 0.0,
                    available: false,
                    detail: None,
                },
                StorageCategory {
                    key: "index_overhead".into(),
                    label: "索引/元数据开销".into(),
                    bytes: 820,
                    share_percent: 0.0,
                    available: true,
                    detail: None,
                },
                StorageCategory {
                    key: "freelist".into(),
                    label: "空闲页".into(),
                    bytes: 100,
                    share_percent: 0.0,
                    available: true,
                    detail: None,
                },
                StorageCategory {
                    key: "wal".into(),
                    label: "WAL 日志".into(),
                    bytes: 50,
                    share_percent: 0.0,
                    available: true,
                    detail: None,
                },
            ],
            measurement: StorageMeasurement::Fast,
            computed_at: 0,
            partial: false,
        };

        let dbstat = vec![
            CategoryBytes { key: "messages".into(), bytes: 200 },
            CategoryBytes { key: "content_blocks".into(), bytes: 300 },
            CategoryBytes { key: "index_overhead".into(), bytes: 120 },
            CategoryBytes { key: "other".into(), bytes: 80 },
        ];

        let (cats, partial) = merge_exact_categories(&fast, &dbstat);
        let other = cats.iter().find(|c| c.key == "other").expect("other category");
        assert_eq!(other.bytes, 80);
        let idx = cats.iter().find(|c| c.key == "index_overhead").unwrap();
        assert!(idx.bytes >= 120, "index_overhead should include dbstat index bucket");
        let sum: i64 = cats.iter().map(|c| c.bytes).sum();
        assert_eq!(sum, fast.total_bytes);
        assert!(partial, "residual adjustment should mark partial");
    }

    #[test]
    fn stale_overview_returns_old_snapshot_when_key_changes_same_path() {
        let old_key = super::CacheKey {
            path: "/tmp/test.db".into(),
            db_mtime_ms: 1,
            db_len: 100,
            wal_mtime_ms: 1,
            wal_len: 10,
        };
        let new_key = super::CacheKey {
            path: "/tmp/test.db".into(),
            db_mtime_ms: 2,
            db_len: 100,
            wal_mtime_ms: 2,
            wal_len: 99,
        };
        let snapshot = crate::compat::storage::StorageSnapshot {
            overview: StorageOverview {
                file_bytes: 100,
                wal_bytes: 10,
                total_bytes: 110,
                freelist_bytes: 0,
                page_bytes: 100,
                categories: vec![StorageCategory {
                    key: "messages".into(),
                    label: "消息".into(),
                    bytes: 80,
                    share_percent: 72.7,
                    available: true,
                    detail: None,
                }],
                measurement: StorageMeasurement::Fast,
                computed_at: 1,
                partial: false,
                refreshing: false,
            },
            projects: vec![],
            sessions: vec![],
        };
        let entry = super::CacheEntry {
            key: old_key,
            shell: StorageOverview {
                file_bytes: 0, wal_bytes: 0, total_bytes: 0, freelist_bytes: 0, page_bytes: 0,
                categories: vec![], measurement: StorageMeasurement::Computing, computed_at: 0, partial: false, refreshing: false,
            },
            snapshot: Some(snapshot),
            snapshot_computing: false,
            snapshot_computing_since: None,
            snapshot_failed: false,
            exact_categories: None,
            exact_partial: false,
            exact_computing: false,
            exact_computing_since: None,
            exact_failed: false,
            stale_overview: None,
        };

        let stale = super::stale_overview_for_key(&entry, &new_key).expect("should return stale");
        assert!(stale.refreshing, "stale result must be marked refreshing");
        assert_eq!(stale.categories.len(), 1, "must keep old categories, not empty shell");
        assert_eq!(stale.categories[0].key, "messages");
        assert_eq!(stale.measurement, StorageMeasurement::Fast);
    }

    #[test]
    fn force_refresh_path_keeps_stale_when_key_is_same() {
        let key = super::CacheKey {
            path: "/tmp/test.db".into(), db_mtime_ms: 1, db_len: 100, wal_mtime_ms: 1, wal_len: 10,
        };
        let entry = super::CacheEntry {
            key: key.clone(),
            shell: StorageOverview {
                file_bytes: 0, wal_bytes: 0, total_bytes: 0, freelist_bytes: 0, page_bytes: 0,
                categories: vec![], measurement: StorageMeasurement::Computing, computed_at: 0, partial: false, refreshing: false,
            },
            snapshot: Some(crate::compat::storage::StorageSnapshot {
                overview: StorageOverview {
                    file_bytes: 100, wal_bytes: 10, total_bytes: 110, freelist_bytes: 0, page_bytes: 100,
                    categories: vec![StorageCategory { key: "messages".into(), label: "消息".into(), bytes: 80, share_percent: 72.7, available: true, detail: None }],
                    measurement: StorageMeasurement::Fast, computed_at: 1, partial: false, refreshing: false,
                },
                projects: vec![],
                sessions: vec![],
            }),
            snapshot_computing: false,
            snapshot_computing_since: None,
            snapshot_failed: false,
            exact_categories: None,
            exact_partial: false,
            exact_computing: false,
            exact_computing_since: None,
            exact_failed: false,
            stale_overview: None,
        };
        let stale = super::stale_overview_for_same_path(&entry, &key).expect("force refresh should keep stale");
        assert!(stale.refreshing);
        assert_eq!(stale.categories.len(), 1);
        assert_eq!(stale.categories[0].key, "messages");
    }

    #[test]
    fn failed_rebuild_keeps_serving_stale_overview() {
        let key = super::CacheKey {
            path: "/tmp/test.db".into(), db_mtime_ms: 2, db_len: 100, wal_mtime_ms: 2, wal_len: 20,
        };
        let stale = StorageOverview {
            file_bytes: 100, wal_bytes: 10, total_bytes: 110, freelist_bytes: 0, page_bytes: 100,
            categories: vec![StorageCategory { key: "messages".into(), label: "消息".into(), bytes: 80, share_percent: 72.7, available: true, detail: None }],
            measurement: StorageMeasurement::Exact, computed_at: 1, partial: false, refreshing: true,
        };
        // Simulate: rebuild failed, no snapshot, but stale_overview preserved.
        let entry = super::CacheEntry {
            key: key.clone(),
            shell: StorageOverview {
                file_bytes: 100, wal_bytes: 20, total_bytes: 120, freelist_bytes: 0, page_bytes: 100,
                categories: vec![], measurement: StorageMeasurement::Computing, computed_at: 0, partial: true, refreshing: false,
            },
            snapshot: None,
            snapshot_computing: false,
            snapshot_computing_since: None,
            snapshot_failed: true,
            exact_categories: None,
            exact_partial: false,
            exact_computing: false,
            exact_computing_since: None,
            exact_failed: false,
            stale_overview: Some(stale.clone()),
        };
        let got = super::stale_overview_for_same_path(&entry, &key).expect("should keep stale on failure");
        assert!(got.refreshing);
        assert_eq!(got.categories.len(), 1);
        assert_eq!(got.categories[0].bytes, 80);
        assert_eq!(got.measurement, StorageMeasurement::Exact, "preserve exact measurement when stale had it");
    }

    #[test]
    fn stale_overview_ignores_different_db_path() {
        let old_key = super::CacheKey {
            path: "/tmp/a.db".into(), db_mtime_ms: 1, db_len: 1, wal_mtime_ms: 0, wal_len: 0,
        };
        let new_key = super::CacheKey {
            path: "/tmp/b.db".into(), db_mtime_ms: 2, db_len: 1, wal_mtime_ms: 0, wal_len: 0,
        };
        let entry = super::CacheEntry {
            key: old_key,
            shell: StorageOverview { file_bytes: 0, wal_bytes: 0, total_bytes: 0, freelist_bytes: 0, page_bytes: 0, categories: vec![], measurement: StorageMeasurement::Computing, computed_at: 0, partial: false, refreshing: false },
            snapshot: Some(crate::compat::storage::StorageSnapshot {
                overview: StorageOverview { file_bytes: 1, wal_bytes: 0, total_bytes: 1, freelist_bytes: 0, page_bytes: 1, categories: vec![StorageCategory { key: "messages".into(), label: "m".into(), bytes: 1, share_percent: 100.0, available: true, detail: None }], measurement: StorageMeasurement::Fast, computed_at: 0, partial: false, refreshing: false },
                projects: vec![],
                sessions: vec![],
            }),
            snapshot_computing: false,
            snapshot_computing_since: None,
            snapshot_failed: false,
            exact_categories: None,
            exact_partial: false,
            exact_computing: false,
            exact_computing_since: None,
            exact_failed: false,
            stale_overview: None,
        };
        assert!(super::stale_overview_for_key(&entry, &new_key).is_none());
    }

    #[test]
    fn cache_key_changes_when_wal_len_changes() {
        let dir = std::env::temp_dir().join(format!(
            "opencodew-storage-cache-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let db = dir.join("test.db");
        let wal = dir.join("test.db-wal");
        fs::write(&db, b"db").unwrap();
        fs::write(&wal, b"").unwrap();

        let k1 = cache_key_for(db.to_str().unwrap()).expect("key");
        fs::write(&wal, b"wal grew").unwrap();
        let k2 = cache_key_for(db.to_str().unwrap()).expect("key");

        assert_ne!(k1, k2, "wal length change must invalidate cache key");
        assert_eq!(k1.db_len, k2.db_len);
        assert!(k2.wal_len > k1.wal_len);

        let _ = fs::remove_file(&wal);
        let _ = fs::remove_file(&db);
        let _ = fs::remove_dir(&dir);
    }
}

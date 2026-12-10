//! ROI 与质量分析的 Tauri 命令（v1.7）。
//!
//! 只负责：解析 UI 传入的范围 / 范围口径、取连接与去重集、缓存与慢路径调度、
//! 把同步扫描放到 `spawn_blocking`（不阻塞主线程）。聚合口径全部在
//! `compat::roi_scan`。

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use chrono::{Local, TimeZone};
use tauri::{AppHandle, Manager};

use crate::commands::fork_stats::{self, DedupSet};
use crate::compat::roi_scan::{self, ScanParams};
use crate::db::{self, DbState};
use crate::models::dto::IpcResult;
use crate::models::roi::{
    DoctorCoverage, DoctorRaw, DoctorReport, OpencodeVersionRow, RoiSessionPage, RoiSnapshot, Scope,
};
use crate::schema::{self, SchemaInfo, SchemaMode};

/// 快照缓存最多保留的条目数。
const MAX_CACHE_ENTRIES: usize = 4;
/// 快照复用窗口：写入风暴期间避免每个轮询都重扫；过期后下一次请求重算。
const CACHE_TTL: Duration = Duration::from_secs(60);
/// 估算行数不超过该值时同步计算，否则转后台。
const SYNC_ROW_LIMIT: i64 = 50_000;

/// 时间范围 → `(start_ms, end_ms)`（本地时区）。
///
/// - `all`：两端都不设限；
/// - `7d` / `30d` / `90d`：从 `N-1` 天前的本地零点到当前时刻（默认 30d）。
fn window_for_range(range: &str) -> (Option<i64>, Option<i64>) {
    if range == "all" {
        return (None, None);
    }
    let days: i64 = match range {
        "7d" => 7,
        "90d" => 90,
        _ => 30,
    };
    let now = Local::now();
    let today_start = now
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .expect("本地零点一定合法");
    let start_naive = today_start - chrono::Duration::days(days - 1);
    // 夏令时切换的「午夜不存在」时 `earliest()` 返回 None；回退到 UTC 近似，
    // 绝不让左端变成 None（那会被当作「不限」，静默统计全部历史）。
    let start = Local
        .from_local_datetime(&start_naive)
        .earliest()
        .or_else(|| {
            Local
                .from_local_datetime(&(start_naive + chrono::Duration::hours(1)))
                .earliest()
        })
        .map(|dt| dt.timestamp_millis())
        .unwrap_or_else(|| start_naive.and_utc().timestamp_millis());
    (Some(start), Some(now.timestamp_millis()))
}

fn params_for(range: &str, scope: Scope) -> ScanParams {
    let (start_ms, end_ms) = window_for_range(range);
    ScanParams {
        start_ms,
        end_ms,
        scope,
    }
}

fn parse_scope(scope: Option<&str>) -> Scope {
    match scope {
        Some("all") => Scope::All,
        _ => Scope::Root,
    }
}

/// 与仪表盘一致的分叉归因集（隐藏会话 / 消息 / part）。
fn fork_set(conn: &rusqlite::Connection, start_ms: Option<i64>, end_ms: Option<i64>) -> DedupSet {
    let set = match (start_ms, end_ms) {
        (Some(start), Some(end)) => fork_stats::dedup_v2_for_window(conn, start, end),
        _ => fork_stats::dedup_v2(conn),
    }
    .unwrap_or_default();
    if set.exhausted {
        log::warn!("[roi] 分叉归因预算触顶，本次可能少算去重");
    }
    set
}

// ─── 快照缓存（Task 10）─────────────────────────────────────────────────

/// 缓存键：库身份 + 文件戳 + 扫描代次 + 查询参数。
///
/// `data_version` 是 `PRAGMA data_version`（其他连接写入时变化），`generation`
/// 是 `fork_stats::cache_generation()`（清理 / 备份恢复等应用内写入后推进）。
/// 逻辑缓存键：只含稳定的库身份、归因代次与查询参数。
///
/// **刻意不含** `PRAGMA data_version` / 文件戳：OpenCode 活跃写入时它们每次
/// 轮询都会变化，会让 in-flight 去重失效并反复触发全量扫描。新鲜度改由
/// `CACHE_TTL` 控制；应用内写操作由 `generation` 立即失效。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
struct CacheKey {
    path: String,
    generation: u64,
    range: String,
    scope: Scope,
}

impl CacheKey {
    fn new(path: &str, generation: u64, range: &str, scope: Scope) -> Self {
        Self {
            path: path.to_string(),
            generation,
            range: range.to_string(),
            scope,
        }
    }
}

/// 缓存条目 + 计算时间，用于 TTL 判定。
struct CacheEntry {
    snapshot: Arc<RoiSnapshot>,
    computed_at: Instant,
}

/// 缓存内容 + 插入顺序（最多 4 条，按插入顺序淘汰最旧）。
#[derive(Default)]
struct SnapshotCache {
    entries: BTreeMap<CacheKey, CacheEntry>,
    order: VecDeque<CacheKey>,
}

fn snapshot_cache() -> &'static Mutex<SnapshotCache> {
    static CACHE: OnceLock<Mutex<SnapshotCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(SnapshotCache::default()))
}

fn in_flight() -> &'static Mutex<BTreeSet<CacheKey>> {
    static SET: OnceLock<Mutex<BTreeSet<CacheKey>>> = OnceLock::new();
    SET.get_or_init(|| Mutex::new(BTreeSet::new()))
}

fn compute_errors() -> &'static Mutex<BTreeMap<CacheKey, String>> {
    static ERRORS: OnceLock<Mutex<BTreeMap<CacheKey, String>>> = OnceLock::new();
    ERRORS.get_or_init(|| Mutex::new(BTreeMap::new()))
}

fn lock<T>(mutex: &'static Mutex<T>) -> MutexGuard<'static, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn cache_get(key: &CacheKey) -> Option<Arc<RoiSnapshot>> {
    let mut cache = lock(snapshot_cache());
    let fresh = cache
        .entries
        .get(key)
        .filter(|entry| entry.computed_at.elapsed() < CACHE_TTL)
        .map(|entry| Arc::clone(&entry.snapshot));
    if fresh.is_some() {
        // 命中即刷新为「最新」，淘汰时先丢真正最旧的条目。
        cache.order.retain(|existing| existing != key);
        cache.order.push_back(key.clone());
    }
    fresh
}

fn cache_put(key: CacheKey, snapshot: Arc<RoiSnapshot>) {
    let mut cache = lock(snapshot_cache());
    cache.entries.insert(
        key.clone(),
        CacheEntry {
            snapshot,
            computed_at: Instant::now(),
        },
    );
    cache.order.retain(|existing| existing != &key);
    cache.order.push_back(key);
    while cache.entries.len() > MAX_CACHE_ENTRIES {
        let Some(oldest) = cache.order.pop_front() else {
            break;
        };
        cache.entries.remove(&oldest);
    }
}

fn is_in_flight(key: &CacheKey) -> bool {
    lock(in_flight()).contains(key)
}

fn mark_in_flight(key: &CacheKey) {
    lock(in_flight()).insert(key.clone());
}

fn clear_in_flight(key: &CacheKey) {
    lock(in_flight()).remove(key);
}

/// 后台线程的清理守卫：即使扫描 panic，`Drop` 也会清掉 in-flight，
/// 避免该键永久停留在 `computing`。
struct InFlightGuard(CacheKey);

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        clear_in_flight(&self.0);
    }
}

/// 取走并清除上一次后台计算的错误（下一次轮询返回它）。
fn take_compute_error(key: &CacheKey) -> Option<String> {
    lock(compute_errors()).remove(key)
}



fn cache_key(conn: &rusqlite::Connection, range: &str, scope: Scope) -> CacheKey {
    let path = conn.path().unwrap_or("").to_string();
    CacheKey::new(&path, fork_stats::cache_generation(), range, scope)
}

/// 估算窗口内 assistant 消息行数（走 `time_created` 索引）。
fn estimate_rows(conn: &rusqlite::Connection, params: &ScanParams) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM session_message \
         WHERE type = 'assistant' AND time_created BETWEEN ?1 AND ?2",
        rusqlite::params![
            params.start_ms.unwrap_or(0),
            params.end_ms.unwrap_or(i64::MAX)
        ],
        |row| row.get(0),
    )
}

/// 同步扫描一次并写入缓存。
fn compute_and_cache(
    conn: &rusqlite::Connection,
    params: &ScanParams,
    range: &str,
    key: &CacheKey,
) -> Result<Arc<RoiSnapshot>, String> {
    let hidden = fork_set(conn, params.start_ms, params.end_ms);
    let mut snapshot = roi_scan::scan(conn, params, &hidden)?;
    snapshot.window.range = range.to_string();
    let snapshot = Arc::new(snapshot);
    cache_put(key.clone(), Arc::clone(&snapshot));
    Ok(snapshot)
}

/// roi:snapshot — 一次扫描产出 ROI 全部区块（只读，带缓存与慢路径）。
///
/// `range ∈ {7d,30d,90d,all}`（默认 30d），`scope ∈ {root,all}`（默认 root）。
#[tauri::command]
pub async fn roi_snapshot(
    app: AppHandle,
    range: Option<String>,
    scope: Option<String>,
    force: Option<bool>,
) -> IpcResult<RoiSnapshot> {
    let range = range.unwrap_or_else(|| "30d".to_string());
    let scope_mode = parse_scope(scope.as_deref());
    let force = force.unwrap_or(false);
    let params = params_for(&range, scope_mode);
    let state = app.state::<DbState>().inner().clone();

    tauri::async_runtime::spawn_blocking(move || {
        let pool = state.clone_inner();
        let conn = match db::get_db(&pool) {
            Ok(conn) => conn,
            Err(error) => return IpcResult::err(error),
        };
        let key = cache_key(&conn, &range, scope_mode);

        // 1) 上一次后台计算失败：返回错误并清除。
        if let Some(error) = take_compute_error(&key) {
            return IpcResult::err(error);
        }
        // 2) 缓存命中（force 时跳过）：原样返回（保留 generatedAtMs）。
        if !force {
            if let Some(snapshot) = cache_get(&key) {
                return IpcResult::ok((*snapshot).clone());
            }
        }
        // 3) 正在计算：返回 computing 占位，前端轮询。
        if is_in_flight(&key) {
            return IpcResult::ok(roi_scan::pending_snapshot(&params, &range));
        }

        // 4) 小结果同步算；大结果转后台并立刻返回 computing。
        let estimated = estimate_rows(&conn, &params).unwrap_or(0);
        if estimated <= SYNC_ROW_LIMIT {
            return match compute_and_cache(&conn, &params, &range, &key) {
                Ok(snapshot) => IpcResult::ok((*snapshot).clone()),
                Err(error) => IpcResult::err(error),
            };
        }

        mark_in_flight(&key);
        let background_state = state.clone();
        let background_range = range.clone();
        std::thread::spawn(move || {
            // 守卫保证 panic 时也会清 in-flight，不会永久 computing。
            let _guard = InFlightGuard(key.clone());
            let result = (|| -> Result<(), String> {
                let pool = background_state.clone_inner();
                let conn = db::get_db(&pool)?;
                compute_and_cache(&conn, &params, &background_range, &key)?;
                Ok(())
            })();
            if let Err(error) = result {
                lock(compute_errors()).insert(key.clone(), error);
            }
        });
        IpcResult::ok(roi_scan::pending_snapshot(&params, &range))
    })
    .await
    .unwrap_or_else(|error| IpcResult::err(format!("thread error: {error}")))
}

/// roi:sessions — 维度下钻会话列表（只读）。
///
/// `dimension ∈ {outcome, latency, cost, tool, subagent}`；`value` 为空表示
/// 该维度全部。`limit` 默认 50、`offset` 默认 0。
#[tauri::command]
pub async fn roi_sessions(
    app: AppHandle,
    range: Option<String>,
    scope: Option<String>,
    dimension: Option<String>,
    value: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> IpcResult<RoiSessionPage> {
    let range = range.unwrap_or_else(|| "30d".to_string());
    let scope_mode = parse_scope(scope.as_deref());
    let dimension = dimension.unwrap_or_else(|| "outcome".to_string());
    let limit = limit.unwrap_or(50);
    let offset = offset.unwrap_or(0);
    let params = params_for(&range, scope_mode);
    let state = app.state::<DbState>().inner().clone();

    tauri::async_runtime::spawn_blocking(move || {
        let pool = state.clone_inner();
        let conn = match db::get_db(&pool) {
            Ok(conn) => conn,
            Err(error) => return IpcResult::err(error),
        };
        let hidden = fork_set(&conn, params.start_ms, params.end_ms);
        match roi_scan::scan_sessions(
            &conn,
            &params,
            &hidden,
            &dimension,
            value.as_deref(),
            limit,
            offset,
        ) {
            Ok(page) => IpcResult::ok(page),
            Err(error) => IpcResult::err(error),
        }
    })
    .await
    .unwrap_or_else(|error| IpcResult::err(format!("thread error: {error}")))
}

// ─── Doctor（Task 11）───────────────────────────────────────────────────

const KNOWN_MESSAGE_TYPES: &[&str] = &[
    "user",
    "assistant",
    "system",
    "idle",
    "synthetic",
    "compaction",
    "shell",
    "agent-switched",
    "model-switched",
    "location-switched",
];

const KNOWN_PART_TYPES: &[&str] = &[
    "text",
    "reasoning",
    "tool",
    "file",
    "step-start",
    "step-finish",
    "agent",
    "compaction",
    "subtask",
];

/// 未知 `type` 的计数。表名只来自编译期常量（不做外部拼接）。
fn unknown_type_count(
    conn: &rusqlite::Connection,
    table: &str,
    known: &[&str],
) -> Result<i64, String> {
    let sql = match table {
        "session_message" => "SELECT type, COUNT(*) FROM session_message GROUP BY type",
        "session_part" => "SELECT type, COUNT(*) FROM session_part GROUP BY type",
        _ => return Err(format!("未知表名：{table}")),
    };
    let mut stmt = conn.prepare(sql).map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, Option<String>>(0)?, row.get::<_, i64>(1)?))
        })
        .map_err(|error| error.to_string())?;
    let mut unknown = 0i64;
    for row in rows {
        let (kind, count) = row.map_err(|error| error.to_string())?;
        if !kind.as_deref().is_some_and(|kind| known.contains(&kind)) {
            unknown += count;
        }
    }
    Ok(unknown)
}

/// OpenCode 版本分布（Top 10）。
fn version_rows(
    conn: &rusqlite::Connection,
    mode: SchemaMode,
) -> Result<Vec<OpencodeVersionRow>, String> {
    let table = if mode.is_v2() {
        "session_v2"
    } else {
        "session"
    };
    if !crate::compat::table_exists(conn, table).map_err(|error| error.to_string())? {
        return Ok(Vec::new());
    }
    let columns = schema::table_columns(conn, table).map_err(|error| error.to_string())?;
    if !columns.iter().any(|column| column == "version") {
        return Ok(Vec::new());
    }
    let mut stmt = conn
        .prepare(&format!(
            "SELECT COALESCE(NULLIF(version, ''), 'unknown') AS version, COUNT(*) \
             FROM {table} GROUP BY version ORDER BY COUNT(*) DESC LIMIT 10"
        ))
        .map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(OpencodeVersionRow {
                version: row.get(0)?,
                sessions: row.get(1)?,
            })
        })
        .map_err(|error| error.to_string())?;
    let mut versions = Vec::new();
    for row in rows {
        versions.push(row.map_err(|error| error.to_string())?);
    }
    Ok(versions)
}

/// roi:doctor — 兼容性、指标覆盖、成本对账与脱敏诊断 JSON（只读）。
#[tauri::command]
pub async fn roi_doctor(
    app: AppHandle,
    range: Option<String>,
    scope: Option<String>,
) -> IpcResult<DoctorReport> {
    let range = range.unwrap_or_else(|| "30d".to_string());
    let scope_mode = parse_scope(scope.as_deref());
    let params = params_for(&range, scope_mode);
    let state = app.state::<DbState>().inner().clone();

    tauri::async_runtime::spawn_blocking(move || {
        let pool = state.clone_inner();
        let conn = match db::get_db(&pool) {
            Ok(conn) => conn,
            Err(error) => return IpcResult::err(error),
        };
        let mode = state
            .schema()
            .map(|info| info.mode)
            .unwrap_or_else(|| schema::detect_mode(&conn).unwrap_or(SchemaMode::Unsupported));

        let capabilities = match crate::compat::storage::capabilities(&conn) {
            Ok(capabilities) => capabilities,
            Err(error) => return IpcResult::err(error.to_string()),
        };
        let compat = crate::compat::compat_report::inspect(&conn, mode);

        // 快照：优先命中缓存，未命中同步计算并写缓存（Doctor 不做后台计算）。
        let key = cache_key(&conn, &range, scope_mode);
        let (snapshot, cache_hit) = match cache_get(&key) {
            Some(snapshot) => (snapshot, true),
            None => match compute_and_cache(&conn, &params, &range, &key) {
                Ok(snapshot) => (snapshot, false),
                Err(error) => return IpcResult::err(error),
            },
        };

        let unknown_message_types =
            unknown_type_count(&conn, "session_message", KNOWN_MESSAGE_TYPES).unwrap_or(0);
        let unknown_part_types =
            if crate::compat::table_exists(&conn, "session_part").unwrap_or(false) {
                unknown_type_count(&conn, "session_part", KNOWN_PART_TYPES).unwrap_or(0)
            } else {
                0
            };

        let schema_info = state
            .schema()
            .or_else(|| schema::detect(&conn).ok())
            .unwrap_or_else(|| SchemaInfo {
                mode,
                migration_phase: schema::MigrationPhase::Unknown,
                has_legacy_tables: false,
                v2_session_count: 0,
                unsupported_reason: Some("schema 探测失败".to_string()),
            });

        let coverage = DoctorCoverage {
            outcomes: snapshot.outcomes.recorded.clone(),
            ttft: snapshot.latency.ttft_coverage.clone(),
            variant_fallback_sessions: snapshot.latency.fallback_sessions,
            tool_sources: snapshot.tools.sources.clone(),
        };
        let reconciliation = match roi_scan::reconcile(
            &conn,
            &params,
            &fork_set(&conn, params.start_ms, params.end_ms),
        ) {
            Ok(reconciliation) => reconciliation,
            Err(error) => return IpcResult::err(error),
        };
        let raw = DoctorRaw {
            unknown_part_types,
            unknown_message_types,
            scan_ms: snapshot.elapsed_ms,
            cache_hit,
            last_computed_ms: snapshot.generated_at_ms,
        };
        let opencode_versions = version_rows(&conn, mode).unwrap_or_default();

        let mut report = DoctorReport {
            schema: schema_info,
            capabilities,
            compat,
            coverage,
            reconciliation,
            raw,
            json: String::new(),
            opencode_versions,
        };
        report.json = report.sanitized_json();
        IpcResult::ok(report)
    })
    .await
    .unwrap_or_else(|error| IpcResult::err(format!("thread error: {error}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_key_changes_with_scope_and_range() {
        let a = CacheKey::new("/db", 4, "30d", Scope::Root);
        let b = CacheKey::new("/db", 4, "30d", Scope::All);
        let c = CacheKey::new("/db", 4, "all", Scope::Root);
        let d = CacheKey::new("/db", 5, "30d", Scope::Root);
        assert_ne!(a, b);
        assert_ne!(a, c);
        assert_ne!(a, d, "归因代次变化必须换键");
    }

    #[test]
    fn doctor_json_has_no_paths_or_titles() {
        let report = DoctorReport::sample_for_test();
        let json = report.sanitized_json();
        assert!(!json.contains("/Users/"));
        assert!(!json.contains("ses_"));
        assert!(!json.contains("title"));
        assert!(json.contains("coverage"));
    }

    /// 真库 golden：验证不变量，不硬编码具体数字。
    ///
    /// `OPENCODE_W_TEST_DB=~/.local/share/opencode/opencode.db cargo test --release golden_real_db_invariants -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn golden_real_db_invariants() {
        let path = std::env::var("OPENCODE_W_TEST_DB").expect("OPENCODE_W_TEST_DB required");
        let conn =
            rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
                .unwrap();
        let hidden = DedupSet::default();

        for (range, scope) in [("30d", Scope::Root), ("all", Scope::Root), ("all", Scope::All)] {
            let params = params_for(range, scope);
            let snap = roi_scan::scan(&conn, &params, &hidden).expect("scan");

            let slice_sum: f64 = snap.cost.by_outcome.iter().map(|s| s.amount).sum();
            assert!(
                (slice_sum - snap.cost.total).abs() < 0.02,
                "{range}/{scope:?}: 四分片之和 {slice_sum} 应等于总成本 {}",
                snap.cost.total
            );
            assert!(snap.outcomes.recorded.measured <= snap.outcomes.recorded.total);
            assert!(snap.outcomes.inferred.measured <= snap.outcomes.inferred.total);
            assert!(snap.errors.finish_coverage.measured <= snap.errors.finish_coverage.total);
            assert!(snap.latency.ttft.sample <= snap.latency.ttft_coverage.total);
            assert!(snap.latency.ttft.p50 <= snap.latency.ttft.p90);
            assert!(snap.latency.ttft.p90 <= snap.latency.ttft.p95);
            assert!((0.0..=1.0).contains(&snap.tools.error_rate));
            assert!(
                snap.tools.sources.new_table + snap.tools.sources.inline <= snap.tools.calls,
                "工具来源之和不应超过调用数"
            );
            assert!(
                snap.scope.counted_sessions
                    <= snap.scope.root_sessions + snap.scope.subagent_sessions
            );
            assert_eq!(snap.cost.subagent.in_scope, scope == Scope::All);

            println!(
                "{range}/{scope:?}: sessions={} messages={} recorded={}/{} cost={:.2} slices={:.2} sub={:.2} tools={} ttftP50={}",
                snap.scope.counted_sessions,
                snap.scope.messages,
                snap.outcomes.recorded.measured,
                snap.outcomes.recorded.total,
                snap.cost.total,
                slice_sum,
                snap.cost.subagent.amount,
                snap.tools.calls,
                snap.latency.ttft.p50
            );
        }
    }

    #[test]
    #[ignore]
    fn bench_real_db() {
        let path = std::env::var("OPENCODE_W_TEST_DB").expect("OPENCODE_W_TEST_DB required");
        let conn =
            rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
                .unwrap();
        for (range, scope) in [
            ("30d", Scope::Root),
            ("all", Scope::Root),
            ("all", Scope::All),
        ] {
            let params = params_for(range, scope);
            let started = std::time::Instant::now();
            let snapshot = roi_scan::scan(&conn, &params, &DedupSet::default()).unwrap();
            println!(
                "{range}/{scope:?}: {:?} sessions={}",
                started.elapsed(),
                snapshot.scope.counted_sessions
            );
            if std::env::var("OPENCODE_W_ROI_TIMING").ok().as_deref() == Some("1") {
                let serialize_started = std::time::Instant::now();
                let json = serde_json::to_string(&snapshot).unwrap();
                println!(
                    "[roi-timing] serialize: {:?} bytes={}",
                    serialize_started.elapsed(),
                    json.len()
                );
            }
        }
    }
}

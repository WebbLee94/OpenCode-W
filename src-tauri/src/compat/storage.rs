use rusqlite::{Connection, OptionalExtension};

use crate::models::storage::{
    StorageCapabilities, StorageCategory, StorageMeasurement, StorageOverview,
};
use crate::schema::{self, SchemaMode};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CategoryBytes {
    pub key: String,
    pub bytes: i64,
}

/// 探测当前库可用的存储能力（只读，不写 schema）。
pub fn capabilities(conn: &Connection) -> rusqlite::Result<StorageCapabilities> {
    let mode = schema::detect_mode(conn).unwrap_or(SchemaMode::Unsupported);
    let has_event = crate::compat::table_exists(conn, "event")?;
    let has_session_part = crate::compat::table_exists(conn, "session_part")?;
    let has_todo = crate::compat::table_exists(conn, "todo")?;
    let has_project = crate::compat::table_exists(conn, "project")?;
    let has_blob = crate::compat::table_exists(conn, "blob")?;
    let has_fts = has_fts_table(conn)?;
    Ok(StorageCapabilities {
        mode,
        has_event,
        has_session_part,
        has_todo,
        has_project,
        has_fts,
        has_blob,
    })
}

fn has_fts_table(conn: &Connection) -> rusqlite::Result<bool> {
    let hit = conn
        .query_row(
            "SELECT 1 FROM main.sqlite_master \
             WHERE type IN ('table', 'view') \
               AND (name LIKE 'session_search%' OR name LIKE 'sqlite_fts%') \
             LIMIT 1",
            [],
            |row| row.get::<_, i64>(0),
        )
        .optional()?;
    Ok(hit.is_some())
}

/// 精确体积归因：按 dbstat 的 btree 页面统计（只读）。
/// 返回按存储分类聚合的字节数；freelist/wal 不来自 dbstat，由调用方补齐。
pub fn dbstat_breakdown(conn: &Connection, mode: SchemaMode) -> Result<Vec<CategoryBytes>, String> {
    let mut stmt = conn
        .prepare("SELECT name, SUM(pgsize) FROM dbstat GROUP BY name")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })
        .map_err(|e| e.to_string())?;

    use std::collections::BTreeMap;
    let mut agg: BTreeMap<String, i64> = BTreeMap::new();
    for row in rows {
        let (name, bytes) = row.map_err(|e| e.to_string())?;
        let key = map_dbstat_name(&name, mode);
        *agg.entry(key).or_insert(0) += bytes;
    }

    Ok(agg
        .into_iter()
        .map(|(key, bytes)| CategoryBytes { key, bytes })
        .collect())
}

fn map_dbstat_name(name: &str, mode: SchemaMode) -> String {
    match mode {
        SchemaMode::V2Fresh | SchemaMode::V2Mixed => match name {
            "session_message" => "messages".to_string(),
            "session_part" => "content_blocks".to_string(),
            "event" => "archive".to_string(),
            "message" | "part" | "file" => "legacy_frozen".to_string(),
            _ if is_index_or_meta(name) => "index_overhead".to_string(),
            // 其他业务表（session/project/todo/blob 等）归入索引/元数据开销口径外的 other
            _ => "other".to_string(),
        },
        SchemaMode::V1 => match name {
            "message" => "messages".to_string(),
            "part" => "content_blocks".to_string(),
            "event" => "archive".to_string(),
            "file" => "legacy_frozen".to_string(),
            _ if is_index_or_meta(name) => "index_overhead".to_string(),
            _ => "other".to_string(),
        },
        SchemaMode::Unsupported => {
            if is_index_or_meta(name) {
                "index_overhead".to_string()
            } else {
                "other".to_string()
            }
        }
    }
}

fn is_index_or_meta(name: &str) -> bool {
    name.starts_with("sqlite_")
        || name.starts_with("idx_")
        || name.contains("_idx")
        || name.ends_with("_index")
        || name.starts_with("fts")
}

/// 即时外壳（只读）：只返回文件/页/freelist/WAL/总量，不扫描表 payload。
pub fn overview_shell(conn: &Connection, _mode: SchemaMode) -> rusqlite::Result<StorageOverview> {
    let page_size = pragma_i64(conn, "page_size")?;
    let page_count = pragma_i64(conn, "page_count")?;
    let freelist_count = pragma_i64(conn, "freelist_count")?;
    let page_bytes = page_count.saturating_mul(page_size);
    let freelist_bytes = freelist_count.saturating_mul(page_size);
    let (file_bytes, wal_bytes) = file_sizes(conn).unwrap_or((0, 0));
    let total_bytes = if file_bytes > 0 || wal_bytes > 0 {
        file_bytes.saturating_add(wal_bytes)
    } else {
        page_bytes
    };
    let computed_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    Ok(StorageOverview {
        file_bytes,
        wal_bytes,
        total_bytes,
        freelist_bytes,
        page_bytes,
        categories: Vec::new(),
        measurement: StorageMeasurement::Computing,
        computed_at,
        partial: false,
        refreshing: false,
    })
}

/// 快速体积归因（只读）：按固定分类统计 payload/文件/WAL/freelist/索引开销。
pub fn overview_fast(conn: &Connection, mode: SchemaMode) -> rusqlite::Result<StorageOverview> {
    let page_size = pragma_i64(conn, "page_size")?;
    let page_count = pragma_i64(conn, "page_count")?;
    let freelist_count = pragma_i64(conn, "freelist_count")?;
    let page_bytes = page_count.saturating_mul(page_size);
    let freelist_bytes = freelist_count.saturating_mul(page_size);

    let (file_bytes, wal_bytes) = file_sizes(conn).unwrap_or((0, 0));
    let total_base = if file_bytes > 0 || wal_bytes > 0 {
        file_bytes.saturating_add(wal_bytes)
    } else {
        page_bytes
    };

    let has_session_message = crate::compat::table_exists(conn, "session_message")?;
    let has_session_part = crate::compat::table_exists(conn, "session_part")?;
    let has_event = crate::compat::table_exists(conn, "event")?;
    let has_message = crate::compat::table_exists(conn, "message")?;
    let has_part = crate::compat::table_exists(conn, "part")?;
    let has_file = crate::compat::table_exists(conn, "file")?;

    let (messages_bytes, messages_available, messages_detail) = match mode {
        SchemaMode::V2Fresh | SchemaMode::V2Mixed => (
            table_payload_bytes(conn, "session_message", "data", has_session_message)?,
            has_session_message,
            Some(if has_session_message {
                "session_message.data"
            } else {
                "session_message 表不存在"
            }
            .to_string()),
        ),
        SchemaMode::V1 => (
            table_payload_bytes(conn, "message", "data", has_message)?,
            has_message,
            Some(if has_message {
                "message.data"
            } else {
                "message 表不存在"
            }
            .to_string()),
        ),
        SchemaMode::Unsupported => (0, false, Some("数据库模式不受支持".to_string())),
    };

    let (content_blocks_bytes, content_available, content_detail) = match mode {
        SchemaMode::V2Fresh | SchemaMode::V2Mixed => (
            table_payload_bytes(conn, "session_part", "data", has_session_part)?,
            has_session_part,
            Some(if has_session_part {
                "session_part.data"
            } else {
                "session_part 表不存在"
            }
            .to_string()),
        ),
        SchemaMode::V1 => (
            table_payload_bytes(conn, "part", "data", has_part)?,
            has_part,
            Some(if has_part {
                "part.data"
            } else {
                "part 表不存在"
            }
            .to_string()),
        ),
        SchemaMode::Unsupported => (0, false, Some("数据库模式不受支持".to_string())),
    };

    let archive_bytes = table_payload_bytes(conn, "event", "data", has_event)?;
    let archive_detail = if has_event {
        Some("event.data".to_string())
    } else {
        Some("event 表不存在".to_string())
    };

    let (legacy_bytes, legacy_available, legacy_detail) = match mode {
        SchemaMode::V2Mixed => {
            let msg = table_payload_bytes(conn, "message", "data", has_message)?;
            let part = table_payload_bytes(conn, "part", "data", has_part)?;
            let file = table_payload_bytes(conn, "file", "data", has_file)?;
            let total = msg.saturating_add(part).saturating_add(file);
            let mut sources: Vec<&str> = Vec::new();
            if has_message { sources.push("message"); }
            if has_part { sources.push("part"); }
            if has_file { sources.push("file"); }
            let detail = if sources.is_empty() {
                "无旧表".to_string()
            } else {
                format!("{} payload", sources.join("/"))
            };
            (
                total,
                has_message || has_part || has_file,
                Some(detail),
            )
        }
        SchemaMode::V1 => {
            // v1 下 message/part 已归入主分类；legacy_frozen 不适用
            (0, false, Some("v1 无冻结旧表分类".to_string()))
        }
        SchemaMode::V2Fresh => (0, false, Some("无 legacy 冻结表".to_string())),
        SchemaMode::Unsupported => (0, false, Some("数据库模式不受支持".to_string())),
    };

    let mut categories: Vec<StorageCategory> = vec![StorageCategory {
        key: "messages".to_string(),
        label: "消息".to_string(),
        bytes: messages_bytes,
        share_percent: 0.0,
        available: messages_available,
        detail: messages_detail,
    }];
    categories.push(StorageCategory {
        key: "content_blocks".to_string(),
        label: "内容块".to_string(),
        bytes: content_blocks_bytes,
        share_percent: 0.0,
        available: content_available,
        detail: content_detail,
    });
    categories.push(StorageCategory {
        key: "archive".to_string(),
        label: "归档事件".to_string(),
        bytes: archive_bytes,
        share_percent: 0.0,
        available: has_event,
        detail: archive_detail,
    });
    categories.push(StorageCategory {
        key: "legacy_frozen".to_string(),
        label: "旧表冻结数据".to_string(),
        bytes: legacy_bytes,
        share_percent: 0.0,
        available: legacy_available,
        detail: legacy_detail,
    });

    let known_payload: i64 = categories.iter().map(|c| c.bytes).sum();
    let known_total = known_payload
        .saturating_add(freelist_bytes)
        .saturating_add(wal_bytes);

    let mut partial = false;
    let mut total_bytes = total_base;
    if known_total > total_bytes {
        // 夹具/异常：内容合计大于文件大小，取较大值并标记 partial。
        total_bytes = known_total;
        partial = true;
    }

    let raw_index = total_bytes - known_total;
    let index_overhead = if raw_index < 0 {
        // 理论上不应发生（已被上面兜底），保守处理。
        partial = true;
        0
    } else {
        raw_index
    };
    // 若因兜底导致 sum != total_bytes，调 total_bytes 保证一致。
    let sum_without_total = known_payload
        .saturating_add(index_overhead)
        .saturating_add(freelist_bytes)
        .saturating_add(wal_bytes);
    if sum_without_total != total_bytes {
        total_bytes = sum_without_total;
        partial = true;
    }

    categories.push(StorageCategory {
        key: "index_overhead".to_string(),
        label: "索引/元数据开销".to_string(),
        bytes: index_overhead,
        share_percent: 0.0,
        available: true,
        detail: Some("total - payload - freelist - wal".to_string()),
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

    // share_percent
    let denom = if total_bytes > 0 { total_bytes as f64 } else { 1.0 };
    for c in &mut categories {
        c.share_percent = (c.bytes.max(0) as f64) * 100.0 / denom;
    }

    let computed_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);

    Ok(StorageOverview {
        file_bytes,
        wal_bytes,
        total_bytes,
        freelist_bytes,
        page_bytes,
        categories,
        measurement: StorageMeasurement::Fast,
        computed_at,
        partial,
        refreshing: false,
    })
}



fn pragma_i64(conn: &Connection, name: &str) -> rusqlite::Result<i64> {
    // name is compile-time constant in our usage; PRAGMA doesn't accept bind params.
    conn.query_row(&format!("PRAGMA {name}"), [], |row| row.get::<_, i64>(0))
}

fn file_sizes(conn: &Connection) -> Option<(i64, i64)> {
    let path = conn.path()?;
    if path.is_empty() {
        return None;
    }
    let db = std::fs::metadata(path).ok().map(|m| m.len() as i64).unwrap_or(0);
    let wal_path = format!("{path}-wal");
    let wal = std::fs::metadata(&wal_path)
        .ok()
        .map(|m| m.len() as i64)
        .unwrap_or(0);
    Some((db, wal))
}

fn table_payload_bytes(
    conn: &Connection,
    table: &str,
    column: &str,
    exists: bool,
) -> rusqlite::Result<i64> {
    if !exists {
        return Ok(0);
    }
    // table/column are fixed constants from callers.
    let sql = format!(
        "SELECT COALESCE(SUM(COALESCE(octet_length({column}), 0)), 0) FROM {table}"
    );
    let v = conn
        .query_row(&sql, [], |row| row.get::<_, i64>(0))
        .optional()?
        .unwrap_or(0);
    Ok(v.max(0))
}


type ProjectNameMap = std::collections::BTreeMap<String, (Option<String>, Option<String>)>;

#[derive(Debug, Clone)]
struct SessionInfo {
    id: String,
    project_id: Option<String>,
    title: String,
    directory: String,
    last_active: i64,
}

#[derive(Debug, Clone, Default)]
struct AggBytes {
    message_bytes: i64,
    part_bytes: i64,
    message_count: i64,
}

fn session_source(mode: SchemaMode) -> Option<(&'static str, &'static str, &'static str)> {
    match mode {
        SchemaMode::V1 => Some(("session", "message", "part")),
        SchemaMode::V2Fresh | SchemaMode::V2Mixed => Some(("session_v2", "session_message", "session_part")),
        SchemaMode::Unsupported => None,
    }
}

fn load_project_names(conn: &Connection) -> rusqlite::Result<ProjectNameMap> {
    let mut map = std::collections::BTreeMap::new();
    if !crate::compat::table_exists(conn, "project")? {
        return Ok(map);
    }
    let has_name = table_has_column(conn, "project", "name")?;
    let has_worktree = table_has_column(conn, "project", "worktree")?;
    let name_expr = if has_name { "name" } else { "NULL" };
    let worktree_expr = if has_worktree { "worktree" } else { "NULL" };
    let sql = format!("SELECT id, {name_expr} AS name, {worktree_expr} AS worktree FROM project");
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let name: Option<String> = row.get(1)?;
        let worktree: Option<String> = row.get(2)?;
        map.insert(id, (name, worktree));
    }
    Ok(map)
}

fn table_has_column(conn: &Connection, table: &str, column: &str) -> rusqlite::Result<bool> {
    let sql = format!("PRAGMA table_info({table})");
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let name: String = row.get(1)?;
        if name == column {
            return Ok(true);
        }
    }
    Ok(false)
}

fn normalize_opt(s: Option<String>) -> Option<String> {
    s.and_then(|v| {
        let t = v.trim().to_string();
        if t.is_empty() { None } else { Some(t) }
    })
}

fn project_name_for(
    project_id: &Option<String>,
    directory: &str,
    project_names: &ProjectNameMap,
) -> String {
    if let Some(pid) = project_id {
        if let Some((name, worktree)) = project_names.get(pid) {
            if let Some(n) = normalize_opt(name.clone()) {
                return n;
            }
            if let Some(w) = normalize_opt(worktree.clone()) {
                return w;
            }
        }
    }
    if let Some(d) = normalize_opt(Some(directory.to_string())) {
        return d;
    }
    "未关联项目".to_string()
}

fn load_sessions(conn: &Connection, mode: SchemaMode) -> rusqlite::Result<Vec<SessionInfo>> {
    let Some((session_table, _, _)) = session_source(mode) else {
        return Ok(Vec::new());
    };
    if !crate::compat::table_exists(conn, session_table)? {
        return Ok(Vec::new());
    }
    let has_title = table_has_column(conn, session_table, "title")?;
    let has_project = table_has_column(conn, session_table, "project_id")?;
    let has_dir = table_has_column(conn, session_table, "directory")?;
    let has_updated = table_has_column(conn, session_table, "time_updated")?;
    let has_created = table_has_column(conn, session_table, "time_created")?;
    let title_expr = if has_title { "title" } else { "NULL" };
    let project_expr = if has_project { "project_id" } else { "NULL" };
    let dir_expr = if has_dir { "directory" } else { "NULL" };
    let updated_expr = if has_updated { "time_updated" } else { "0" };
    let created_expr = if has_created { "time_created" } else { "0" };
    let sql = format!(
        "SELECT id, {project_expr} AS project_id, {title_expr} AS title, {dir_expr} AS directory, \
         COALESCE({updated_expr}, {created_expr}, 0) AS last_active FROM {session_table}"
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let project_id = normalize_opt(row.get::<_, Option<String>>(1)?);
        let title = normalize_opt(row.get::<_, Option<String>>(2)?).unwrap_or_else(|| "未命名会话".to_string());
        let directory = row.get::<_, Option<String>>(3)?.unwrap_or_default();
        let last_active: i64 = row.get(4)?;
        out.push(SessionInfo {
            id,
            project_id,
            title,
            directory,
            last_active,
        });
    }
    Ok(out)
}

fn load_session_ids(conn: &Connection, table: &str) -> rusqlite::Result<std::collections::BTreeSet<String>> {
    let mut out = std::collections::BTreeSet::new();
    if !crate::compat::table_exists(conn, table)? {
        return Ok(out);
    }
    let mut stmt = conn.prepare(&format!("SELECT id FROM {table}"))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        out.insert(id);
    }
    Ok(out)
}

fn load_message_aggs(conn: &Connection, mode: SchemaMode) -> rusqlite::Result<std::collections::BTreeMap<String, AggBytes>> {
    let mut map: std::collections::BTreeMap<String, AggBytes> = std::collections::BTreeMap::new();
    let Some((_, message_table, part_table)) = session_source(mode) else {
        return Ok(map);
    };
    if crate::compat::table_exists(conn, message_table)? {
        let sql = format!(
            "SELECT session_id, COALESCE(SUM(COALESCE(octet_length(data), 0)), 0) AS bytes, COUNT(*) \
             FROM {message_table} GROUP BY session_id"
        );
        let mut stmt = conn.prepare(&sql)?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let sid: String = row.get(0)?;
            let bytes: i64 = row.get(1)?;
            let count: i64 = row.get(2)?;
            let e = map.entry(sid).or_default();
            e.message_bytes = bytes.max(0);
            e.message_count = count.max(0);
        }
    }

    if crate::compat::table_exists(conn, part_table)? {
        let sql = format!(
            "SELECT session_id, COALESCE(SUM(COALESCE(octet_length(data), 0)), 0) AS bytes \
             FROM {part_table} GROUP BY session_id"
        );
        let mut stmt = conn.prepare(&sql)?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let sid: String = row.get(0)?;
            let bytes: i64 = row.get(1)?;
            let e = map.entry(sid).or_default();
            e.part_bytes = bytes.max(0);
        }
    }
    Ok(map)
}

fn load_archive_bytes(conn: &Connection) -> rusqlite::Result<std::collections::BTreeMap<String, i64>> {
    let mut map = std::collections::BTreeMap::new();
    if !crate::compat::table_exists(conn, "event")? {
        return Ok(map);
    }
    let mut stmt = conn.prepare(
        "SELECT aggregate_id, COALESCE(SUM(COALESCE(octet_length(data), 0)), 0) \
         FROM event GROUP BY aggregate_id",
    )?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let agg: String = row.get(0)?;
        let bytes: i64 = row.get(1)?;
        map.insert(agg, bytes.max(0));
    }
    Ok(map)
}

fn load_legacy_frozen_payload(conn: &Connection) -> rusqlite::Result<(i64, i64)> {
    let msg = table_payload_bytes(conn, "message", "data", crate::compat::table_exists(conn, "message")?)?;
    let part = table_payload_bytes(conn, "part", "data", crate::compat::table_exists(conn, "part")?)?;
    let file = table_payload_bytes(conn, "file", "data", crate::compat::table_exists(conn, "file")?)?;
    // Fold file payload into part_bytes bucket for attribution visibility (legacy frozen payload).
    Ok((msg.max(0), part.max(0).saturating_add(file.max(0))))
}

#[derive(Debug, Clone)]
pub struct StorageSnapshot {
    pub overview: StorageOverview,
    pub projects: Vec<crate::models::storage::StorageProjectRow>,
    pub sessions: Vec<crate::models::storage::StorageSessionRow>,
}

#[derive(Debug, Clone)]
struct LoadedData {
    sessions: Vec<SessionInfo>,
    project_names: ProjectNameMap,
    msg_aggs: std::collections::BTreeMap<String, AggBytes>,
    archive: std::collections::BTreeMap<String, i64>,
    legacy_msg_bytes: i64,
    legacy_part_bytes: i64,
    legacy_session_ids: std::collections::BTreeSet<String>,
}

fn load_data(conn: &Connection, mode: SchemaMode) -> rusqlite::Result<LoadedData> {
    let sessions = load_sessions(conn, mode)?;
    let project_names = load_project_names(conn)?;
    let msg_aggs = load_message_aggs(conn, mode)?;
    let archive = load_archive_bytes(conn)?;
    let (legacy_msg_bytes, legacy_part_bytes) = if mode == SchemaMode::V2Mixed {
        load_legacy_frozen_payload(conn)?
    } else {
        (0, 0)
    };
    let legacy_session_ids = if mode == SchemaMode::V2Mixed {
        load_session_ids(conn, "session")?
    } else {
        std::collections::BTreeSet::new()
    };
    Ok(LoadedData {
        sessions,
        project_names,
        msg_aggs,
        archive,
        legacy_msg_bytes,
        legacy_part_bytes,
        legacy_session_ids,
    })
}

fn overview_from_data(
    conn: &Connection,
    mode: SchemaMode,
    data: &LoadedData,
) -> rusqlite::Result<StorageOverview> {
    let page_size = pragma_i64(conn, "page_size")?;
    let page_count = pragma_i64(conn, "page_count")?;
    let freelist_count = pragma_i64(conn, "freelist_count")?;
    let page_bytes = page_count.saturating_mul(page_size);
    let freelist_bytes = freelist_count.saturating_mul(page_size);
    let (file_bytes, wal_bytes) = file_sizes(conn).unwrap_or((0, 0));
    let total_base = if file_bytes > 0 || wal_bytes > 0 {
        file_bytes.saturating_add(wal_bytes)
    } else {
        page_bytes
    };

    let has_session_message = crate::compat::table_exists(conn, "session_message")?;
    let has_session_part = crate::compat::table_exists(conn, "session_part")?;
    let has_event = crate::compat::table_exists(conn, "event")?;
    let has_message = crate::compat::table_exists(conn, "message")?;
    let has_part = crate::compat::table_exists(conn, "part")?;
    let has_file = crate::compat::table_exists(conn, "file")?;

    let (messages_bytes, messages_available, messages_detail) = match mode {
        SchemaMode::V2Fresh | SchemaMode::V2Mixed => {
            let bytes = data.msg_aggs.values().map(|a| a.message_bytes).sum::<i64>();
            (
                bytes,
                has_session_message,
                Some(if has_session_message { "session_message.data" } else { "session_message 表不存在" }.to_string()),
            )
        }
        SchemaMode::V1 => {
            let bytes = data.msg_aggs.values().map(|a| a.message_bytes).sum::<i64>();
            (
                bytes,
                has_message,
                Some(if has_message { "message.data" } else { "message 表不存在" }.to_string()),
            )
        }
        SchemaMode::Unsupported => (0, false, Some("数据库模式不受支持".to_string())),
    };

    let (content_blocks_bytes, content_available, content_detail) = match mode {
        SchemaMode::V2Fresh | SchemaMode::V2Mixed => {
            let bytes = data.msg_aggs.values().map(|a| a.part_bytes).sum::<i64>();
            (
                bytes,
                has_session_part,
                Some(if has_session_part { "session_part.data" } else { "session_part 表不存在" }.to_string()),
            )
        }
        SchemaMode::V1 => {
            let bytes = data.msg_aggs.values().map(|a| a.part_bytes).sum::<i64>();
            (
                bytes,
                has_part,
                Some(if has_part { "part.data" } else { "part 表不存在" }.to_string()),
            )
        }
        SchemaMode::Unsupported => (0, false, Some("数据库模式不受支持".to_string())),
    };

    let archive_bytes = data.archive.values().copied().sum::<i64>();
    let archive_detail = Some(if has_event { "event.data".to_string() } else { "event 表不存在".to_string() });

    let (legacy_bytes, legacy_available, legacy_detail) = match mode {
        SchemaMode::V2Mixed => {
            let total = data.legacy_msg_bytes.saturating_add(data.legacy_part_bytes);
            let mut sources: Vec<&str> = Vec::new();
            if has_message { sources.push("message"); }
            if has_part { sources.push("part"); }
            if has_file { sources.push("file"); }
            let detail = if sources.is_empty() { "无旧表".to_string() } else { format!("{} payload", sources.join("/")) };
            (total, has_message || has_part || has_file, Some(detail))
        }
        SchemaMode::V1 => (0, false, Some("v1 无冻结旧表分类".to_string())),
        SchemaMode::V2Fresh => (0, false, Some("无 legacy 冻结表".to_string())),
        SchemaMode::Unsupported => (0, false, Some("数据库模式不受支持".to_string())),
    };

    let mut categories: Vec<StorageCategory> = vec![StorageCategory {
        key: "messages".to_string(), label: "消息".to_string(), bytes: messages_bytes, share_percent: 0.0,
        available: messages_available, detail: messages_detail,
    }];
    categories.push(StorageCategory {
        key: "content_blocks".to_string(), label: "内容块".to_string(), bytes: content_blocks_bytes, share_percent: 0.0,
        available: content_available, detail: content_detail,
    });
    categories.push(StorageCategory {
        key: "archive".to_string(), label: "归档事件".to_string(), bytes: archive_bytes, share_percent: 0.0,
        available: has_event, detail: archive_detail,
    });
    categories.push(StorageCategory {
        key: "legacy_frozen".to_string(), label: "旧表冻结数据".to_string(), bytes: legacy_bytes, share_percent: 0.0,
        available: legacy_available, detail: legacy_detail,
    });

    let known_payload: i64 = categories.iter().map(|c| c.bytes).sum();
    let known_total = known_payload.saturating_add(freelist_bytes).saturating_add(wal_bytes);
    let mut partial = false;
    let mut total_bytes = total_base;
    if known_total > total_bytes {
        total_bytes = known_total;
        partial = true;
    }
    let raw_index = total_bytes - known_total;
    let index_overhead = if raw_index < 0 { partial = true; 0 } else { raw_index };
    let sum_without_total = known_payload.saturating_add(index_overhead).saturating_add(freelist_bytes).saturating_add(wal_bytes);
    if sum_without_total != total_bytes {
        total_bytes = sum_without_total;
        partial = true;
    }
    categories.push(StorageCategory { key: "index_overhead".to_string(), label: "索引/元数据开销".to_string(), bytes: index_overhead, share_percent: 0.0, available: true, detail: Some("total - payload - freelist - wal".to_string()) });
    categories.push(StorageCategory { key: "freelist".to_string(), label: "空闲页".to_string(), bytes: freelist_bytes, share_percent: 0.0, available: true, detail: Some("PRAGMA freelist_count * page_size".to_string()) });
    categories.push(StorageCategory { key: "wal".to_string(), label: "WAL 日志".to_string(), bytes: wal_bytes, share_percent: 0.0, available: true, detail: Some("数据库 -wal 文件大小".to_string()) });

    let denom = if total_bytes > 0 { total_bytes as f64 } else { 1.0 };
    for c in &mut categories { c.share_percent = (c.bytes.max(0) as f64) * 100.0 / denom; }
    let computed_at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
    Ok(StorageOverview {
        file_bytes, wal_bytes, total_bytes, freelist_bytes, page_bytes, categories,
        measurement: StorageMeasurement::Fast, computed_at, partial, refreshing: false,
    })
}


fn projects_from_data(
    mode: SchemaMode,
    data: &LoadedData,
) -> Vec<crate::models::storage::StorageProjectRow> {
    use crate::models::storage::StorageProjectRow;

    let mut by_project: std::collections::BTreeMap<String, StorageProjectRow> = std::collections::BTreeMap::new();
    let mut known_session_ids: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();

    for s in &data.sessions {
        known_session_ids.insert(s.id.clone());
        let name = project_name_for(&s.project_id, &s.directory, &data.project_names);
        let (key, row_project_id, drillable) = match &s.project_id {
            Some(pid) => (format!("id:{pid}"), Some(pid.clone()), true),
            None => ("unassigned:__unassigned__".to_string(), Some("__unassigned__".to_string()), true),
        };
        let agg = data.msg_aggs.get(&s.id).cloned().unwrap_or_default();
        let archive_bytes = data.archive.get(&s.id).copied().unwrap_or(0);
        let entry = by_project.entry(key.clone()).or_insert(StorageProjectRow {
            project_id: row_project_id,
            project_name: if drillable && key.starts_with("unassigned:") { "未关联项目".to_string() } else { name.clone() },
            session_count: 0,
            message_bytes: 0,
            part_bytes: 0,
            archive_bytes: 0,
            total_bytes: 0,
            drillable,
        });
        if entry.project_name == "未关联项目" && !name.is_empty() && name != "未关联项目" && !key.starts_with("unassigned:") {
            entry.project_name = name;
        }
        entry.session_count += 1;
        entry.message_bytes += agg.message_bytes;
        entry.part_bytes += agg.part_bytes;
        entry.archive_bytes += archive_bytes;
        entry.total_bytes = entry.message_bytes + entry.part_bytes + entry.archive_bytes;
    }

    let legacy_ids = &data.legacy_session_ids;
    let mut known_any = known_session_ids.clone();
    for id in legacy_ids {
        known_any.insert(id.clone());
    }

    let mut legacy_frozen_archive: i64 = 0;
    let mut orphan_bytes: i64 = 0;
    for (agg_id, bytes) in &data.archive {
        if known_session_ids.contains(agg_id) {
            continue;
        }
        if legacy_ids.contains(agg_id) {
            legacy_frozen_archive += *bytes;
        } else if !known_any.contains(agg_id) {
            orphan_bytes += *bytes;
        }
    }

    let (legacy_msg_bytes, legacy_part_bytes) = (data.legacy_msg_bytes, data.legacy_part_bytes);
    if mode == SchemaMode::V2Mixed && (legacy_msg_bytes > 0 || legacy_part_bytes > 0 || legacy_frozen_archive > 0) {
        let total = legacy_msg_bytes.saturating_add(legacy_part_bytes).saturating_add(legacy_frozen_archive);
        by_project.insert(
            "legacy:__legacy_frozen__".to_string(),
            StorageProjectRow {
                project_id: Some("__legacy_frozen__".to_string()),
                project_name: "旧版冻结数据".to_string(),
                session_count: 0,
                message_bytes: legacy_msg_bytes,
                part_bytes: legacy_part_bytes,
                archive_bytes: legacy_frozen_archive,
                total_bytes: total,
                drillable: false,
            },
        );
    }

    if orphan_bytes > 0 {
        by_project.insert(
            "orphan:__orphan__".to_string(),
            StorageProjectRow {
                project_id: Some("__orphan__".to_string()),
                project_name: "已删除 / 未关联会话".to_string(),
                session_count: 0,
                message_bytes: 0,
                part_bytes: 0,
                archive_bytes: orphan_bytes,
                total_bytes: orphan_bytes,
                drillable: false,
            },
        );
    }

    let mut rows: Vec<StorageProjectRow> = by_project.into_values().collect();
    rows.sort_by(|a, b| {
        b.total_bytes
            .cmp(&a.total_bytes)
            .then_with(|| b.archive_bytes.cmp(&a.archive_bytes))
            .then_with(|| a.project_name.cmp(&b.project_name))
    });
    rows
}

#[cfg(test)]
pub fn by_project(
    conn: &Connection,
    mode: SchemaMode,
) -> rusqlite::Result<Vec<crate::models::storage::StorageProjectRow>> {
    let data = load_data(conn, mode)?;
    Ok(projects_from_data(mode, &data))
}

fn sessions_from_data(data: &LoadedData) -> Vec<crate::models::storage::StorageSessionRow> {
    use crate::models::storage::StorageSessionRow;
    let mut rows: Vec<StorageSessionRow> = Vec::new();
    for s in &data.sessions {
        let agg = data.msg_aggs.get(&s.id).cloned().unwrap_or_default();
        let archive_bytes = data.archive.get(&s.id).copied().unwrap_or(0);
        let reclaimable_bytes = agg.message_bytes.saturating_add(agg.part_bytes);
        rows.push(StorageSessionRow {
            session_id: s.id.clone(),
            title: s.title.clone(),
            project_id: s.project_id.clone(),
            message_count: agg.message_count,
            message_bytes: agg.message_bytes,
            part_bytes: agg.part_bytes,
            reclaimable_bytes,
            archive_bytes,
            last_active: s.last_active,
        });
    }
    rows
}

pub fn filter_sort_page_sessions(
    mut rows: Vec<crate::models::storage::StorageSessionRow>,
    project_id: Option<String>,
    limit: i64,
    offset: i64,
    sort: &str,
) -> crate::models::storage::StorageSessionPage {
    use crate::models::storage::StorageSessionPage;
    let filter_pid = normalize_opt(project_id);
    if matches!(filter_pid.as_deref(), Some("__orphan__") | Some("__legacy_frozen__")) {
        return StorageSessionPage { rows: Vec::new(), total: 0 };
    }
    if let Some(pid) = filter_pid.as_deref() {
        rows.retain(|r| match pid {
            "__unassigned__" => r.project_id.is_none(),
            _ => r.project_id.as_deref() == Some(pid),
        });
    }
    match sort {
        "archive" => rows.sort_by(|a, b| b.archive_bytes.cmp(&a.archive_bytes).then_with(|| b.reclaimable_bytes.cmp(&a.reclaimable_bytes)).then_with(|| b.last_active.cmp(&a.last_active))),
        "total" => rows.sort_by(|a, b| (b.reclaimable_bytes + b.archive_bytes).cmp(&(a.reclaimable_bytes + a.archive_bytes)).then_with(|| b.last_active.cmp(&a.last_active))),
        "recent" => rows.sort_by(|a, b| b.last_active.cmp(&a.last_active).then_with(|| b.reclaimable_bytes.cmp(&a.reclaimable_bytes))),
        _ => rows.sort_by(|a, b| b.reclaimable_bytes.cmp(&a.reclaimable_bytes).then_with(|| b.archive_bytes.cmp(&a.archive_bytes)).then_with(|| b.last_active.cmp(&a.last_active))),
    }
    let total = rows.len() as i64;
    let offset = offset.max(0) as usize;
    let limit = limit.clamp(1, 200) as usize;
    let paged = rows.into_iter().skip(offset).take(limit).collect();
    StorageSessionPage { rows: paged, total }
}

#[cfg(test)]
pub fn by_session(
    conn: &Connection,
    mode: SchemaMode,
    project_id: Option<String>,
    limit: i64,
    offset: i64,
    sort: &str,
) -> rusqlite::Result<crate::models::storage::StorageSessionPage> {
    let data = load_data(conn, mode)?;
    let rows = sessions_from_data(&data);
    Ok(filter_sort_page_sessions(rows, project_id, limit, offset, sort))
}

pub fn snapshot(conn: &Connection, mode: SchemaMode) -> rusqlite::Result<StorageSnapshot> {
    let data = load_data(conn, mode)?;
    let overview = overview_from_data(conn, mode, &data)?;
    let projects = projects_from_data(mode, &data);
    let sessions = sessions_from_data(&data);
    Ok(StorageSnapshot { overview, projects, sessions })
}

pub fn by_part_type(
    conn: &Connection,
    mode: SchemaMode,
    session_id: Option<&str>,
) -> rusqlite::Result<Vec<crate::models::storage::StoragePartTypeRow>> {
    use crate::models::storage::StoragePartTypeRow;

    if matches!(mode, SchemaMode::V1 | SchemaMode::Unsupported) {
        return Ok(Vec::new());
    }

    let mut rows: Vec<StoragePartTypeRow> = Vec::new();
    let sid = session_id;

    // event source: only message.part.updated.1, deduped by part.id keeping MAX(seq)
    if crate::compat::table_exists(conn, "event")? {
        // Non-null part.id: dedupe by pid keeping the row with MAX(seq) (latest stream update)
        let mut stmt = conn.prepare(
            "WITH ranked AS (
               SELECT rowid AS rid,
                      json_extract(data, '$.part.id') AS pid,
                      ROW_NUMBER() OVER (
                        PARTITION BY json_extract(data, '$.part.id')
                        ORDER BY seq DESC, rowid DESC
                      ) AS rn
               FROM event
               WHERE type = 'message.part.updated.1'
                 AND (?1 IS NULL OR aggregate_id = ?1)
                 AND json_extract(data, '$.part.id') IS NOT NULL
             )
             SELECT COALESCE(NULLIF(json_extract(e.data, '$.part.type'), ''), 'unknown') AS part_type,
                    COUNT(*) AS cnt,
                    COALESCE(SUM(COALESCE(octet_length(e.data), 0)), 0) AS bytes
             FROM event e
             JOIN ranked r ON r.rid = e.rowid AND r.rn = 1
             GROUP BY part_type",
        )?;
        let mut q = stmt.query(rusqlite::params![sid])?;
        while let Some(row) = q.next()? {
            let part_type: String = row.get(0)?;
            let count: i64 = row.get(1)?;
            let unique_bytes: i64 = row.get(2)?;
            rows.push(StoragePartTypeRow {
                part_type,
                source: "event".to_string(),
                count,
                unique_bytes,
            });
        }

        // NULL part.id rows: cannot be deduped by part.id, so count per row (known limitation).
        // Preserve concrete type when present; missing/empty type -> unknown.
        let mut stmt = conn.prepare(
            "SELECT COALESCE(NULLIF(json_extract(data, '$.part.type'), ''), 'unknown') AS part_type,
                    COUNT(*) AS cnt,
                    COALESCE(SUM(COALESCE(octet_length(data), 0)), 0) AS bytes
             FROM event
             WHERE type = 'message.part.updated.1'
               AND (?1 IS NULL OR aggregate_id = ?1)
               AND json_extract(data, '$.part.id') IS NULL
             GROUP BY part_type",
        )?;
        let mut q = stmt.query(rusqlite::params![sid])?;
        while let Some(row) = q.next()? {
            let part_type: String = row.get(0)?;
            let count: i64 = row.get(1)?;
            let unique_bytes: i64 = row.get(2)?;
            rows.push(StoragePartTypeRow {
                part_type,
                source: "event".to_string(),
                count,
                unique_bytes,
            });
        }
    }

    // inline source: session_message.data.content[]
    if crate::compat::table_exists(conn, "session_message")? {
        let mut stmt = conn.prepare(
            "SELECT COALESCE(NULLIF(json_extract(j.value, '$.type'), ''), 'unknown') AS part_type,
                    COUNT(*) AS cnt,
                    COALESCE(SUM(COALESCE(octet_length(j.value), 0)), 0) AS bytes
             FROM session_message sm,
                  json_each(sm.data, '$.content') j
             WHERE (?1 IS NULL OR sm.session_id = ?1)
             GROUP BY part_type",
        )?;
        let mut q = stmt.query(rusqlite::params![sid])?;
        while let Some(row) = q.next()? {
            let part_type: String = row.get(0)?;
            let count: i64 = row.get(1)?;
            let unique_bytes: i64 = row.get(2)?;
            rows.push(StoragePartTypeRow {
                part_type,
                source: "inline".to_string(),
                count,
                unique_bytes,
            });
        }
    }

    // session_part source
    if crate::compat::table_exists(conn, "session_part")? {
        let mut stmt = conn.prepare(
            "SELECT COALESCE(NULLIF(type, ''), 'unknown') AS part_type,
                    COUNT(*) AS cnt,
                    COALESCE(SUM(COALESCE(octet_length(data), 0)), 0) AS bytes
             FROM session_part
             WHERE (?1 IS NULL OR session_id = ?1)
             GROUP BY part_type",
        )?;
        let mut q = stmt.query(rusqlite::params![sid])?;
        while let Some(row) = q.next()? {
            let part_type: String = row.get(0)?;
            let count: i64 = row.get(1)?;
            let unique_bytes: i64 = row.get(2)?;
            rows.push(StoragePartTypeRow {
                part_type,
                source: "session_part".to_string(),
                count,
                unique_bytes,
            });
        }
    }

    rows.sort_by(|a, b| {
        b.unique_bytes
            .cmp(&a.unique_bytes)
            .then_with(|| a.source.cmp(&b.source))
            .then_with(|| a.part_type.cmp(&b.part_type))
    });
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::{
        by_part_type, by_project, by_session, capabilities, dbstat_breakdown, overview_fast,
        overview_shell,
    };
    use crate::models::storage::StorageMeasurement;
    use crate::schema::{fixtures, SchemaMode};
    use rusqlite::Connection;

    fn connect(schema: Option<&str>) -> Connection {
        let conn = Connection::open_in_memory().expect("in-memory database opens");
        if let Some(schema) = schema {
            conn.execute_batch(schema).expect("fixture schema applies");
        }
        conn
    }

    fn insert_v2_session(conn: &Connection, id: &str, project_id: &str) {
        conn.execute(
            "INSERT INTO session_v2 (id, project_id, slug, directory, title, version, time_created, time_updated)
             VALUES (?1, ?2, ?3, '/tmp/project', ?4, '2.1.2', 1000, 2000)",
            rusqlite::params![id, project_id, format!("slug-{id}"), format!("title-{id}")],
        )
        .expect("v2 session inserts");
    }

    fn insert_v2_message(conn: &Connection, id: &str, session_id: &str, bytes: usize) {
        let payload = "x".repeat(bytes.max(2).saturating_sub(2));
        let data = format!("\"{}\"", payload);
        conn.execute(
            "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)
             VALUES (?1, ?2, 'assistant', 1, 1000, 2000, ?3)",
            rusqlite::params![id, session_id, data],
        )
        .expect("v2 message inserts");
    }

    fn insert_event(conn: &Connection, id: &str, aggregate_id: &str, seq: i64, bytes: usize) {
        conn.execute_batch(fixtures::event_schema()).ok();
        // event_sequence row needed due to FK in fixture
        conn.execute(
            "INSERT OR IGNORE INTO event_sequence (aggregate_id, seq, owner_id) VALUES (?1, ?2, NULL)",
            rusqlite::params![aggregate_id, seq],
        )
        .ok();
        let payload = "y".repeat(bytes.max(2).saturating_sub(2));
        let data = format!("\"{}\"", payload);
        conn.execute(
            "INSERT INTO event (id, aggregate_id, seq, type, data) VALUES (?1, ?2, ?3, 'test', ?4)",
            rusqlite::params![id, aggregate_id, seq, data],
        )
        .expect("event inserts");
    }

    #[test]
    fn capabilities_detect_v2_fixture() {
        let conn = connect(Some(fixtures::v2_schema()));
        conn.execute_batch(fixtures::session_part_schema())
            .expect("session_part schema applies");
        let caps = capabilities(&conn).unwrap();
        assert!(caps.has_session_part);
        assert!(!caps.has_event); // fixture 未建 event
        assert_eq!(caps.mode, SchemaMode::V2Fresh);
    }

    #[test]
    fn capabilities_detect_v1_fixture() {
        let conn = connect(Some(fixtures::v1_schema()));
        let caps = capabilities(&conn).unwrap();
        assert_eq!(caps.mode, SchemaMode::V1);
        assert!(!caps.has_session_part);
    }

    #[test]
    fn overview_fast_sums_to_total_on_v2_fixture() {
        let conn = connect(Some(fixtures::v2_schema()));
        let o = overview_fast(&conn, SchemaMode::V2Fresh).unwrap();
        let sum: i64 = o.categories.iter().map(|c| c.bytes).sum();
        assert_eq!(sum, o.total_bytes);
        assert_eq!(o.measurement, StorageMeasurement::Fast);
        assert!(o.categories.iter().any(|c| c.key == "messages"));
        assert!(o.categories.iter().any(|c| c.key == "content_blocks"));
    }

    #[test]
    fn overview_shell_is_instant_and_empty() {
        let conn = connect(Some(fixtures::v2_schema()));
        let o = overview_shell(&conn, SchemaMode::V2Fresh).unwrap();
        assert_eq!(o.measurement, StorageMeasurement::Computing);
        assert!(o.categories.is_empty());
        assert!(o.total_bytes >= 0);
        assert!(!o.partial);
    }

    #[test]
    fn dbstat_breakdown_maps_event_and_message() {
        let conn = connect(Some(fixtures::v2_schema()));
        insert_v2_session(&conn, "ses_a", "proj_a");
        insert_v2_message(&conn, "m1", "ses_a", 4096);
        let rows = dbstat_breakdown(&conn, SchemaMode::V2Fresh).unwrap();
        assert!(
            rows.iter().any(|r| r.key == "messages" && r.bytes > 0),
            "session_message bytes should map to messages category: {:?}",
            rows
        );
    }

    #[test]
    fn dbstat_breakdown_reports_other_for_non_core_tables() {
        let conn = connect(Some(fixtures::v2_schema()));
        // session_v2 is a real business table but not a payload category; should map to other.
        insert_v2_session(&conn, "ses_a", "proj_a");
        let rows = dbstat_breakdown(&conn, SchemaMode::V2Fresh).unwrap();
        assert!(
            rows.iter().any(|r| r.key == "other" && r.bytes > 0),
            "non-core business tables should be reported as other: {:?}",
            rows
        );
    }

    #[test]
    #[ignore]
    fn storage_overview_fast_real_db() {
        use std::time::{Duration, Instant};
        let path = std::env::var("OPENCODE_W_TEST_DB").expect("OPENCODE_W_TEST_DB");
        let conn =
            Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let mode = crate::schema::detect_mode(&conn).expect("detect mode");

        let cold_started = Instant::now();
        let cold = overview_fast(&conn, mode).unwrap();
        let cold_elapsed = cold_started.elapsed();
        eprintln!("fast overview cold: {:?}", cold_elapsed);

        let warm_started = Instant::now();
        let o = overview_fast(&conn, mode).unwrap();
        let warm_elapsed = warm_started.elapsed();
        eprintln!("fast overview warm: {:?}", warm_elapsed);

        let sum: i64 = o.categories.iter().map(|c| c.bytes).sum();
        assert_eq!(sum, o.total_bytes, "categories must sum to total_bytes");
        assert_eq!(cold.measurement, StorageMeasurement::Fast);
        // First paint is guarded by storage_overview_shell_real_db (<1s).
        // Fast is a background full aggregation; keep a stable bound to catch gross regressions.
        assert!(
            warm_elapsed < Duration::from_secs(5),
            "warm fast overview too slow: {:?} (cold {:?})",
            warm_elapsed,
            cold_elapsed
        );
    }

    #[test]
    #[ignore]
    fn storage_overview_shell_real_db() {
        use std::time::{Duration, Instant};
        let path = std::env::var("OPENCODE_W_TEST_DB").expect("OPENCODE_W_TEST_DB");
        let conn =
            Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let mode = crate::schema::detect_mode(&conn).expect("detect mode");

        let started = Instant::now();
        let o = overview_shell(&conn, mode).unwrap();
        let elapsed = started.elapsed();
        eprintln!("shell overview: {:?}", elapsed);
        assert!(
            elapsed < Duration::from_secs(1),
            "shell overview too slow: {:?}",
            elapsed
        );
        assert!(o.categories.is_empty());
        assert_eq!(o.measurement, StorageMeasurement::Computing);
        assert!(o.total_bytes > 0);
    }

    #[test]
    #[ignore]
    fn storage_overview_exact_real_db() {
        use std::time::{Duration, Instant};
        let path = std::env::var("OPENCODE_W_TEST_DB").expect("OPENCODE_W_TEST_DB");
        let conn =
            Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let mode = crate::schema::detect_mode(&conn).expect("detect mode");
        let started = Instant::now();
        let rows = dbstat_breakdown(&conn, mode).unwrap();
        let elapsed = started.elapsed();
        let total: i64 = rows.iter().map(|r| r.bytes).sum();
        assert!(total > 0, "dbstat should report bytes");
        assert!(
            elapsed < Duration::from_secs(30),
            "dbstat too slow: {:?}",
            elapsed
        );
        eprintln!(
            "dbstat_breakdown: {:?}, total={} rows={:?}",
            elapsed, total, rows
        );
    }

    #[test]
    fn overview_fast_marks_v1_part_type_unavailable() {
        let conn = connect(Some(fixtures::v1_schema()));
        let o = overview_fast(&conn, SchemaMode::V1).unwrap();
        let msg = o.categories.iter().find(|c| c.key == "messages").unwrap();
        assert!(msg.available);
        assert_eq!(msg.detail.as_deref(), Some("message.data"));
        let legacy = o
            .categories
            .iter()
            .find(|c| c.key == "legacy_frozen")
            .unwrap();
        assert!(!legacy.available);
        assert_eq!(o.measurement, StorageMeasurement::Fast);
    }

    #[test]
    fn overview_fast_marks_v2_mixed_legacy() {
        let conn = connect(Some(fixtures::v2_schema()));
        conn.execute_batch(fixtures::v1_schema())
            .expect("legacy schema applies");
        let o = overview_fast(&conn, SchemaMode::V2Mixed).unwrap();
        let legacy = o
            .categories
            .iter()
            .find(|c| c.key == "legacy_frozen")
            .unwrap();
        assert!(legacy.available);
        let sum: i64 = o.categories.iter().map(|c| c.bytes).sum();
        assert_eq!(sum, o.total_bytes);
    }

    #[test]
    fn projects_include_orphan_archive_bucket() {
        let conn = connect(Some(fixtures::v2_schema()));
        insert_v2_session(&conn, "ses_a", "proj_a");
        insert_event(&conn, "evt_orphan", "ses_missing", 1, 1024);
        let rows = by_project(&conn, SchemaMode::V2Fresh).unwrap();
        assert!(rows.iter().any(|r| r.project_name == "已删除 / 未关联会话" && r.archive_bytes > 0));
    }

    #[test]
    fn sessions_reclaimable_excludes_archive() {
        let conn = connect(Some(fixtures::v2_schema()));
        insert_v2_session(&conn, "ses_a", "proj_a");
        insert_v2_message(&conn, "m1", "ses_a", 100);
        insert_event(&conn, "e1", "ses_a", 1, 500);
        let page = by_session(&conn, SchemaMode::V2Fresh, None, 50, 0, "reclaim").unwrap();
        let row = page.rows.iter().find(|r| r.session_id == "ses_a").unwrap();
        assert_eq!(row.reclaimable_bytes, 100);
        assert_eq!(row.archive_bytes, 500);
    }

    fn insert_legacy_session(conn: &Connection, id: &str, project_id: Option<&str>) {
        conn.execute(
            "INSERT INTO session (id, project_id, parent_id, slug, directory, title, version, time_created, time_updated)
             VALUES (?1, ?2, NULL, ?3, '/tmp/project', ?4, '1.3.5', 1000, 2000)",
            rusqlite::params![id, project_id.unwrap_or("proj_legacy"), format!("slug-{id}"), format!("title-{id}")],
        )
        .expect("legacy session inserts");
    }

    #[test]
    fn mixed_legacy_session_event_goes_to_legacy_frozen_not_orphan() {
        let conn = connect(Some(fixtures::v2_schema()));
        conn.execute_batch(fixtures::v1_schema()).expect("legacy schema applies");
        insert_v2_session(&conn, "ses_v2", "proj_a");
        insert_legacy_session(&conn, "ses_legacy", Some("proj_legacy"));
        // event belongs to legacy-only session => legacy frozen bucket, not orphan
        insert_event(&conn, "evt_legacy", "ses_legacy", 1, 300);

        let rows = by_project(&conn, SchemaMode::V2Mixed).unwrap();
        let legacy = rows.iter().find(|r| r.project_id.as_deref() == Some("__legacy_frozen__")).unwrap();
        assert!(!legacy.drillable);
        assert!(legacy.archive_bytes >= 300);
        let orphan = rows.iter().find(|r| r.project_id.as_deref() == Some("__orphan__"));
        assert!(orphan.is_none(), "legacy-only session archive must not be classified as orphan");
    }

    #[test]
    fn unassigned_drill_returns_only_null_project_sessions() {
        let conn = connect(Some(fixtures::v2_schema()));
        // one unassigned, one assigned
        conn.execute(
            "INSERT INTO session_v2 (id, project_id, slug, directory, title, version, time_created, time_updated)
             VALUES ('ses_none', '', 'slug-none', '/tmp/p', 'none', '2.1.2', 1000, 2000)",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO session_v2 (id, project_id, slug, directory, title, version, time_created, time_updated)
             VALUES ('ses_p', 'proj_a', 'slug-p', '/tmp/p', 'p', '2.1.2', 1000, 2000)",
            [],
        ).unwrap();
        let page = by_session(&conn, SchemaMode::V2Fresh, Some("__unassigned__".to_string()), 50, 0, "reclaim").unwrap();
        assert_eq!(page.total, 1);
        assert_eq!(page.rows[0].session_id, "ses_none");
        assert!(page.rows[0].project_id.is_none());
    }

    #[test]
    fn pseudo_buckets_are_not_drillable() {
        let conn = connect(Some(fixtures::v2_schema()));
        insert_v2_session(&conn, "ses_a", "proj_a");
        insert_event(&conn, "evt_orphan", "ses_missing", 1, 128);

        let orphan = by_session(&conn, SchemaMode::V2Fresh, Some("__orphan__".to_string()), 50, 0, "reclaim").unwrap();
        assert_eq!(orphan.total, 0);
        assert!(orphan.rows.is_empty());
        let legacy = by_session(&conn, SchemaMode::V2Mixed, Some("__legacy_frozen__".to_string()), 50, 0, "reclaim").unwrap();
        assert_eq!(legacy.total, 0);
        assert!(legacy.rows.is_empty());
    }

    #[test]
    fn session_limit_is_capped_at_200() {
        let conn = connect(Some(fixtures::v2_schema()));
        for i in 0..210 {
            let id = format!("ses_{i}");
            conn.execute(
                "INSERT INTO session_v2 (id, project_id, slug, directory, title, version, time_created, time_updated)
                 VALUES (?1, 'proj_a', ?2, '/tmp/p', ?3, '2.1.2', 1000, 2000)",
                rusqlite::params![id, format!("slug-{i}"), format!("title-{i}")],
            ).unwrap();
        }
        let page = by_session(&conn, SchemaMode::V2Fresh, None, 999, 0, "reclaim").unwrap();
        assert_eq!(page.total, 210);
        assert_eq!(page.rows.len(), 200);
    }

    #[test]
    fn snapshot_overview_matches_fast() {
        let conn = connect(Some(fixtures::v2_schema()));
        insert_v2_session(&conn, "ses_a", "proj_a");
        insert_v2_message(&conn, "m1", "ses_a", 120);
        insert_event(&conn, "e1", "ses_a", 1, 300);

        let fast = overview_fast(&conn, SchemaMode::V2Fresh).expect("fast");
        let snap = super::snapshot(&conn, SchemaMode::V2Fresh).expect("snapshot");
        assert_eq!(fast.categories.len(), snap.overview.categories.len());
        for (f, s) in fast.categories.iter().zip(snap.overview.categories.iter()) {
            assert_eq!(f.key, s.key);
            assert_eq!(f.bytes, s.bytes, "category bytes drift for {}", f.key);
            assert_eq!(f.available, s.available, "category availability drift for {}", f.key);
        }
        assert_eq!(fast.total_bytes, snap.overview.total_bytes);
        assert_eq!(fast.wal_bytes, snap.overview.wal_bytes);
        assert_eq!(fast.freelist_bytes, snap.overview.freelist_bytes);
    }

    #[test]
    fn snapshot_matches_project_and_session_builders() {
        let conn = connect(Some(fixtures::v2_schema()));
        insert_v2_session(&conn, "ses_a", "proj_a");
        insert_v2_session(&conn, "ses_b", "proj_a");
        insert_v2_message(&conn, "m1", "ses_a", 120);
        insert_v2_message(&conn, "m2", "ses_b", 80);
        insert_event(&conn, "e1", "ses_a", 1, 300);

        let snap = super::snapshot(&conn, SchemaMode::V2Fresh).expect("snapshot");
        let sum: i64 = snap.overview.categories.iter().map(|c| c.bytes).sum();
        assert_eq!(sum, snap.overview.total_bytes, "snapshot overview categories must sum to total");

        let projects = super::by_project(&conn, SchemaMode::V2Fresh).expect("projects");
        let sessions = super::by_session(&conn, SchemaMode::V2Fresh, None, 200, 0, "reclaim").expect("sessions");
        assert_eq!(snap.projects.len(), projects.len(), "snapshot projects len must match");
        assert_eq!(snap.sessions.len(), sessions.rows.len(), "snapshot sessions len must match");
        for (a, b) in snap.projects.iter().zip(projects.iter()) {
            assert_eq!(a.project_id, b.project_id);
            assert_eq!(a.project_name, b.project_name);
            assert_eq!(a.session_count, b.session_count);
            assert_eq!(a.total_bytes, b.total_bytes);
            assert_eq!(a.message_bytes, b.message_bytes);
            assert_eq!(a.part_bytes, b.part_bytes);
            assert_eq!(a.archive_bytes, b.archive_bytes);
        }
        for (a, b) in snap.sessions.iter().zip(sessions.rows.iter()) {
            assert_eq!(a.session_id, b.session_id);
            assert_eq!(a.reclaimable_bytes, b.reclaimable_bytes);
            assert_eq!(a.archive_bytes, b.archive_bytes);
            assert_eq!(a.message_count, b.message_count);
        }

        let proj_total: i64 = snap.projects.iter().map(|p| p.total_bytes).sum();
        let sess_total: i64 = snap.sessions.iter().map(|s| s.reclaimable_bytes + s.archive_bytes).sum();
        assert!(proj_total > 0);
        assert_eq!(proj_total, sess_total);
    }

    #[test]
    #[ignore]
    fn storage_snapshot_real_db() {
        use std::time::{Duration, Instant};
        let path = std::env::var("OPENCODE_W_TEST_DB").expect("OPENCODE_W_TEST_DB");
        let conn =
            Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let mode = crate::schema::detect_mode(&conn).expect("detect mode");

        let shell_started = Instant::now();
        let _shell = overview_shell(&conn, mode).unwrap();
        let shell_elapsed = shell_started.elapsed();
        eprintln!("shell overview: {:?}", shell_elapsed);
        assert!(shell_elapsed < Duration::from_secs(1), "shell too slow: {:?}", shell_elapsed);

        let cold_started = Instant::now();
        let snap = super::snapshot(&conn, mode).unwrap();
        let cold_elapsed = cold_started.elapsed();
        eprintln!("snapshot cold: {:?} projects={} sessions={}", cold_elapsed, snap.projects.len(), snap.sessions.len());

        let warm_started = Instant::now();
        let snap2 = super::snapshot(&conn, mode).unwrap();
        let warm_elapsed = warm_started.elapsed();
        eprintln!("snapshot warm: {:?}", warm_elapsed);

        let sum: i64 = snap.overview.categories.iter().map(|c| c.bytes).sum();
        assert_eq!(sum, snap.overview.total_bytes);
        assert!(!snap.projects.is_empty(), "real db should have projects");
        assert!(!snap.sessions.is_empty(), "real db should have sessions");
        assert_eq!(snap2.projects.len(), snap.projects.len());
        assert_eq!(snap2.sessions.len(), snap.sessions.len());
    }


    fn json_with_pad(prefix: &str, suffix: &str, target_bytes: usize) -> String {
        let base_len = prefix.len() + suffix.len();
        let pad_len = target_bytes.saturating_sub(base_len);
        format!("{prefix}{}{suffix}", "x".repeat(pad_len))
    }

    fn insert_event_part(
        conn: &Connection,
        aggregate_id: &str,
        _msg_id: &str,
        part_id: &str,
        part_type: &str,
        seq: i64,
        bytes: usize,
    ) {
        conn.execute_batch(fixtures::event_schema()).ok();
        conn.execute(
            "INSERT OR IGNORE INTO event_sequence (aggregate_id, seq, owner_id) VALUES (?1, ?2, NULL)",
            rusqlite::params![aggregate_id, seq],
        )
        .ok();
        let data = json_with_pad(
            &format!(r#"{{"part":{{"id":"{part_id}","type":"{part_type}","pad":""#),
            r#""}}"#,
            bytes,
        );
        let id = format!("evt_{aggregate_id}_{part_id}_{seq}");
        conn.execute(
            "INSERT INTO event (id, aggregate_id, seq, type, data) VALUES (?1, ?2, ?3, 'message.part.updated.1', ?4)",
            rusqlite::params![id, aggregate_id, seq, data],
        )
        .expect("event part inserts");
    }

    fn insert_event_part_null_pid(
        conn: &Connection,
        aggregate_id: &str,
        seq: i64,
        part_type: &str,
        bytes: usize,
    ) {
        conn.execute_batch(fixtures::event_schema()).ok();
        conn.execute(
            "INSERT OR IGNORE INTO event_sequence (aggregate_id, seq, owner_id) VALUES (?1, ?2, NULL)",
            rusqlite::params![aggregate_id, seq],
        )
        .ok();
        let data = json_with_pad(
            &format!(r#"{{"part":{{"type":"{part_type}","pad":""#),
            r#""}}"#,
            bytes,
        );
        let id = format!("evt_{aggregate_id}_null_{seq}");
        conn.execute(
            "INSERT INTO event (id, aggregate_id, seq, type, data) VALUES (?1, ?2, ?3, 'message.part.updated.1', ?4)",
            rusqlite::params![id, aggregate_id, seq, data],
        )
        .expect("null-pid event part inserts");
    }

    fn insert_session_part(conn: &Connection, session_id: &str, msg_id: &str, ordinal: i64, part_type: &str, bytes: usize) {
        conn.execute_batch(fixtures::session_part_schema()).ok();
        // Ensure parent session/message rows exist to satisfy FK.
        conn.execute(
            "INSERT OR IGNORE INTO session_v2 (id, project_id, slug, directory, title, version, time_created, time_updated)
             VALUES (?1, 'proj_test', ?2, '/tmp/p', 't', '2.1.2', 1000, 2000)",
            rusqlite::params![session_id, format!("slug-{session_id}")],
        ).ok();
        conn.execute(
            "INSERT OR IGNORE INTO session_message (id, session_id, type, seq, time_created, time_updated, data)
             VALUES (?1, ?2, 'assistant', 1, 1000, 2000, '{}')",
            rusqlite::params![msg_id, session_id],
        ).ok();
        let data = json_with_pad(&format!(r#"{{"type":"{part_type}","pad":""#), r#""}"#, bytes);
        conn.execute(
            "INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data)
             VALUES (?1, ?2, ?3, ?4, NULL, 1000, 2000, ?5)",
            rusqlite::params![msg_id, session_id, ordinal, part_type, data],
        )
        .expect("session_part inserts");
    }

    #[test]
    fn part_types_dedupe_event_stream_updates() {
        let conn = connect(Some(fixtures::v2_schema()));
        insert_v2_session(&conn, "ses_a", "proj_a");
        insert_event_part(&conn, "ses_a", "msg_1", "part_1", "tool", 1, 100);
        insert_event_part(&conn, "ses_a", "msg_1", "part_1", "tool", 2, 400);
        let rows = by_part_type(&conn, SchemaMode::V2Fresh, Some("ses_a")).unwrap();
        let tool = rows
            .iter()
            .find(|r| r.part_type == "tool" && r.source == "event")
            .unwrap();
        assert_eq!(tool.count, 1);
        assert_eq!(tool.unique_bytes, 400); // 取最大 seq 的那条
    }

    #[test]
    fn part_types_include_unknown() {
        let conn = connect(Some(fixtures::v2_schema()));
        insert_session_part(&conn, "ses_a", "m1", 0, "future-type", 128);
        let rows = by_part_type(&conn, SchemaMode::V2Fresh, Some("ses_a")).unwrap();
        assert!(rows
            .iter()
            .any(|r| r.part_type == "future-type" && r.source == "session_part"));
    }

    #[test]
    fn part_types_null_pid_goes_to_unknown() {
        let conn = connect(Some(fixtures::v2_schema()));
        insert_v2_session(&conn, "ses_a", "proj_a");
        // NULL pid but concrete type: type must be preserved (counted per row, not deduped).
        insert_event_part_null_pid(&conn, "ses_a", 1, "tool", 120);
        // NULL pid and missing type: falls back to unknown.
        conn.execute_batch(fixtures::event_schema()).ok();
        conn.execute(
            "INSERT OR IGNORE INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('ses_a', 2, NULL)",
            [],
        )
        .ok();
        conn.execute(
            "INSERT INTO event (id, aggregate_id, seq, type, data) VALUES ('evt_ses_a_null_2', 'ses_a', 2, 'message.part.updated.1', '{\"part\":{\"pad\":\"x\"}}')",
            [],
        )
        .expect("null-pid missing-type event inserts");

        let rows = by_part_type(&conn, SchemaMode::V2Fresh, Some("ses_a")).unwrap();

        let tool = rows
            .iter()
            .find(|r| r.part_type == "tool" && r.source == "event")
            .unwrap();
        assert_eq!(tool.count, 1);
        assert!(tool.unique_bytes > 0);

        let unknown = rows
            .iter()
            .find(|r| r.part_type == "unknown" && r.source == "event")
            .unwrap();
        assert_eq!(unknown.count, 1);
        assert!(unknown.unique_bytes > 0);

        // must not be dropped (and must not crash dedupe join)
        assert!(!rows.is_empty());
    }
}

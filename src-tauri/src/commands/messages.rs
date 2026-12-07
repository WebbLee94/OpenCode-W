//! Messages commands — migrated from electron/ipc/messages.ts
//!
//! Implements 4 Tauri commands + parse_part_data (the 216-line TS function).
//! SQL statements are copied verbatim from the Electron implementation.

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::compat;
use crate::db::{self, DbState};
use crate::models::dto::{
    IpcResult, MessageDTO, PartAttachment, PartTimeRange, PartTokens, SearchResult,
};

// ─── Output types ─────────────────────────────────────────────────────────
// PartDTOOut mirrors shared/types.ts PartDTO with precise serde renames.
// dto.rs::PartDTO uses snake_case, but the frontend expects mixed naming:
//   - toolName, callID, toolState, fileMime, fileName, fileUrl, fileSource
//   - patchHash, patchFiles, snapshotData, agentName, agentSource, stepSnapshot
//   - subtaskPrompt, subtaskDescription, subtaskAgent, subtaskModel, subtaskCommand
//   - retryAttempt, retryError, retryTime, compactionAuto, compactionOverflow
//   - message_id, session_id, data_size (stay snake_case)

#[derive(Debug, Clone, Serialize)]
pub struct PartDTOOut {
    pub id: String,
    pub message_id: String,
    pub session_id: String,
    #[serde(rename = "type")]
    pub part_type: String,
    pub data_size: i64,

    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub synthetic: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ignored: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time: Option<PartTimeRange>,

    // ToolPart
    #[serde(skip_serializing_if = "Option::is_none", rename = "toolName")]
    pub tool_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "callID")]
    pub call_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "toolState")]
    pub tool_state: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<PartAttachment>>,

    // FilePart
    #[serde(skip_serializing_if = "Option::is_none", rename = "fileMime")]
    pub file_mime: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "fileName")]
    pub file_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "fileUrl")]
    pub file_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "fileSource")]
    pub file_source: Option<serde_json::Value>,

    // PatchPart
    #[serde(skip_serializing_if = "Option::is_none", rename = "patchHash")]
    pub patch_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "patchFiles")]
    pub patch_files: Option<Vec<String>>,

    // SnapshotPart
    #[serde(skip_serializing_if = "Option::is_none", rename = "snapshotData")]
    pub snapshot_data: Option<String>,

    // AgentPart
    #[serde(skip_serializing_if = "Option::is_none", rename = "agentName")]
    pub agent_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "agentSource")]
    pub agent_source: Option<serde_json::Value>,

    // StepStartPart
    #[serde(skip_serializing_if = "Option::is_none", rename = "stepSnapshot")]
    pub step_snapshot: Option<String>,

    // StepFinishPart
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cost: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tokens: Option<PartTokens>,

    // SubtaskPart
    #[serde(skip_serializing_if = "Option::is_none", rename = "subtaskPrompt")]
    pub subtask_prompt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "subtaskDescription")]
    pub subtask_description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "subtaskAgent")]
    pub subtask_agent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "subtaskModel")]
    pub subtask_model: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "subtaskCommand")]
    pub subtask_command: Option<String>,

    // RetryPart
    #[serde(skip_serializing_if = "Option::is_none", rename = "retryAttempt")]
    pub retry_attempt: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "retryError")]
    pub retry_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "retryTime")]
    pub retry_time: Option<i64>,
    /// canonical `error.statusCode`；`retryError` 保持字符串兼容旧前端。
    #[serde(skip_serializing_if = "Option::is_none", rename = "retryStatusCode")]
    pub retry_status_code: Option<i64>,
    /// canonical `error.isRetryable`；缺失表示上游未记录。
    #[serde(skip_serializing_if = "Option::is_none", rename = "retryRetryable")]
    pub retry_retryable: Option<bool>,

    // CompactionPart
    #[serde(skip_serializing_if = "Option::is_none", rename = "compactionAuto")]
    pub compaction_auto: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "compactionOverflow")]
    pub compaction_overflow: Option<bool>,
    /// 新版本 compaction 可能带 `tail_start_id`（保留对话起点），可选透传。
    #[serde(skip_serializing_if = "Option::is_none", rename = "compactionTailStartId")]
    pub compaction_tail_start_id: Option<String>,
}

impl PartDTOOut {
    pub(crate) fn new(
        id: &str,
        message_id: &str,
        session_id: &str,
        part_type: String,
        data_size: i64,
    ) -> Self {
        Self {
            id: id.to_string(),
            message_id: message_id.to_string(),
            session_id: session_id.to_string(),
            part_type,
            data_size,
            summary: None,
            metadata: None,
            text: None,
            synthetic: None,
            ignored: None,
            time: None,
            tool_name: None,
            call_id: None,
            tool_state: None,
            status: None,
            input: None,
            output: None,
            title: None,
            error: None,
            attachments: None,
            file_mime: None,
            file_name: None,
            file_url: None,
            file_source: None,
            patch_hash: None,
            patch_files: None,
            snapshot_data: None,
            agent_name: None,
            agent_source: None,
            step_snapshot: None,
            reason: None,
            cost: None,
            tokens: None,
            subtask_prompt: None,
            subtask_description: None,
            subtask_agent: None,
            subtask_model: None,
            subtask_command: None,
            retry_attempt: None,
            retry_error: None,
            retry_time: None,
            retry_status_code: None,
            retry_retryable: None,
            compaction_auto: None,
            compaction_overflow: None,
            compaction_tail_start_id: None,
        }
    }
}

/// MessageDetailDTO — extends MessageDTO with raw content + parsed parts.
/// Defined here because dto.rs doesn't include it.
#[derive(Debug, Clone, Serialize)]
pub struct MessageDetailDTO {
    pub id: String,
    pub session_id: String,
    pub role: String,
    pub data_size: i64,
    pub time_created: i64,
    pub content: String,
    pub parts: Vec<PartDTOOut>,
}

/// MessageListResult — matches frontend expectation `{ data, total, page, pageSize }`.
/// Defined here because dto.rs::Paginated uses `items`/`page_size` (snake_case).
#[derive(Debug, Clone, Serialize)]
pub struct MessageListResult {
    pub data: Vec<MessageDTO>,
    pub total: i64,
    pub page: i64,
    #[serde(rename = "pageSize")]
    pub page_size: i64,
}

// ─── Row helpers ──────────────────────────────────────────────────────────

/// Extract time_created from a rusqlite Row, handling both INTEGER and TEXT.
fn row_get_time(row: &rusqlite::Row, idx: usize) -> rusqlite::Result<i64> {
    let val: rusqlite::types::Value = row.get(idx)?;
    Ok(match val {
        rusqlite::types::Value::Integer(i) => i,
        rusqlite::types::Value::Real(f) => f as i64,
        rusqlite::types::Value::Text(s) => parse_date_string(&s),
        _ => 0,
    })
}

/// Parse an ISO date string to millisecond timestamp.
fn parse_date_string(s: &str) -> i64 {
    use chrono::TimeZone;
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(s) {
        return dt.timestamp_millis();
    }
    if let Ok(dt) = chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S") {
        return chrono::Utc.from_utc_datetime(&dt).timestamp_millis();
    }
    if let Ok(dt) = chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S") {
        return chrono::Utc.from_utc_datetime(&dt).timestamp_millis();
    }
    if let Ok(d) = chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        return chrono::Utc
            .from_utc_datetime(&d.and_hms_opt(0, 0, 0).unwrap())
            .timestamp_millis();
    }
    0
}

// ─── parse_part_data ──────────────────────────────────────────────────────

/// 解析一条 v1 `part.data` 行为 `PartDTOOut`。
///
/// 12 种 Part 的字段映射统一收敛到 [`crate::compat::part_shape`]；v1 与
/// v2 内联块、event 载荷共用同一套语义，避免三处各写一份后悄悄漂移。
/// `data_size` 仍按原始 JSON 字节数计算，保持 v1 IPC 输出不变。
fn parse_part_data(
    row_id: &str,
    row_message_id: &str,
    row_session_id: &str,
    row_data: &str,
) -> PartDTOOut {
    let data: serde_json::Value =
        serde_json::from_str(row_data).unwrap_or(serde_json::Value::Null);

    crate::compat::part_shape::map_part(
        crate::compat::part_shape::PartMeta {
            id: row_id,
            message_id: row_message_id,
            session_id: row_session_id,
            data_size: row_data.len() as i64,
        },
        &data,
    )
}

// ─── Row mappers ──────────────────────────────────────────────────────────

fn map_message_row(row: &rusqlite::Row) -> rusqlite::Result<MessageDTO> {
    let id: String = row.get(0)?;
    let session_id: String = row.get(1)?;
    let role: String = row
        .get::<_, Option<String>>(2)?
        .unwrap_or_else(|| "user".to_string());
    let data_size: i64 = row.get::<_, Option<i64>>(3)?.unwrap_or(0);
    let time_created = row_get_time(row, 4)?;
    let content_preview: String = row.get::<_, Option<String>>(5)?.unwrap_or_default();
    Ok(MessageDTO {
        id,
        session_id,
        role,
        data_size,
        time_created,
        content: if content_preview.is_empty() {
            None
        } else {
            Some(content_preview)
        },
    })
}

// ─── Commands ─────────────────────────────────────────────────────────────

/// messages:list — paginated message list for a session.
///
/// Frontend calls: `invokeSafe('messages_list', { sessionId, page, pageSize })`
/// Tauri maps snake_case params to camelCase automatically.
#[tauri::command]
pub async fn messages_list(
    app: AppHandle,
    session_id: String,
    page: Option<i64>,
    page_size: Option<i64>,
) -> IpcResult<MessageListResult> {
    let state = app.state::<DbState>();
    let schema = state.schema();
    let db = state.clone_inner();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = match db::get_db(&db) {
            Ok(c) => c,
            Err(e) => return IpcResult::err(e),
        };

        let page = page.unwrap_or(1).max(1);
        let page_size = page_size.unwrap_or(50).clamp(1, 200);
        let offset = (page - 1) * page_size;

        // v2 方言：读 `session_message` 并合并旧表尾消息；v1 / 未迁移会话返回 None，
        // 继续执行下面原封不动的 v1 SQL。
        let env = compat::env(&conn, schema.as_ref());
        if env.is_v2() {
            match compat::messages::list(&conn, &env, &session_id, page, page_size) {
                Ok(Some(result)) => return IpcResult::ok(result),
                Ok(None) => {}
                Err(e) => return IpcResult::err(e),
            }
        }

        // Count total
        let total: i64 = match conn.query_row(
            "SELECT COUNT(*) as cnt FROM message WHERE session_id = ?",
            rusqlite::params![&session_id],
            |row| row.get(0),
        ) {
            Ok(t) => t,
            Err(e) => return IpcResult::err(e.to_string()),
        };

        // Query messages — SQL copied verbatim from messages.ts
        let sql = r#"SELECT id, session_id, json_extract(data, '$.role') as role, LENGTH(data) as data_size, time_created,
                COALESCE(
                  (SELECT GROUP_CONCAT(json_extract(p.data, '$.text'), char(10) || char(10))
                   FROM part p
                   WHERE p.message_id = message.id AND json_extract(p.data, '$.type') = 'text'
                   ORDER BY p.id ASC),
                  json_extract(data, '$.content'),
                  json_extract(data, '$.text'),
                  ''
                ) as content_preview
        FROM message
        WHERE session_id = ?
        ORDER BY time_created ASC
        LIMIT ? OFFSET ?"#;

        let mut stmt = match conn.prepare(sql) {
            Ok(s) => s,
            Err(e) => return IpcResult::err(e.to_string()),
        };

        let rows = match stmt.query_map(rusqlite::params![&session_id, page_size, offset], map_message_row) {
            Ok(r) => r,
            Err(e) => return IpcResult::err(e.to_string()),
        };

        let mut messages = Vec::new();
        for row in rows {
            match row {
                Ok(m) => messages.push(m),
                Err(e) => return IpcResult::err(e.to_string()),
            }
        }

        IpcResult::ok(MessageListResult {
            data: messages,
            total,
            page,
            page_size,
        })
    })
    .await
    .unwrap_or_else(|e| IpcResult::err(format!("thread error: {}", e)))
}

/// messages:detail — single message with parsed parts.
///
/// Frontend calls: `invokeSafe('messages_detail', messageId)`
/// ipc.ts wraps single string arg as `{ value: messageId }`.
#[tauri::command]
pub async fn messages_detail(
    app: AppHandle,
    value: String,
) -> IpcResult<Option<MessageDetailDTO>> {
    let state = app.state::<DbState>();
    let schema = state.schema();
    let db = state.clone_inner();
    tauri::async_runtime::spawn_blocking(move || {
        let message_id = value;

        let conn = match db::get_db(&db) {
            Ok(c) => c,
            Err(e) => return IpcResult::err(e),
        };

        // v2 消息：content[] → PartDTO 映射 + 合成 step-finish。
        // 查不到时回退旧表（尾消息），v2-fresh 库则直接视为「无此消息」。
        let env = compat::env(&conn, schema.as_ref());
        if env.is_v2() {
            match compat::messages::detail(&conn, &message_id) {
                Ok(Some(detail)) => return IpcResult::ok(Some(detail)),
                Ok(None) => {
                    if !env.has_legacy_tables {
                        return IpcResult::ok(None);
                    }
                }
                Err(e) => return IpcResult::err(e),
            }
        }

        // Get message — select specific columns (schema: id, session_id, data, time_created)
        let row = match conn.query_row(
            "SELECT id, session_id, data, time_created FROM message WHERE id = ?",
            rusqlite::params![&message_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                    row_get_time(row, 3)?,
                ))
            },
        ) {
            Ok(r) => r,
            Err(rusqlite::Error::QueryReturnedNoRows) => return IpcResult::ok(None),
            Err(e) => return IpcResult::err(e.to_string()),
        };

        let (id, session_id, data_str, time_created) = row;

        // Parse content and role from data JSON
        let content;
        let mut role = "user".to_string();

        match serde_json::from_str::<serde_json::Value>(&data_str) {
            Ok(parsed) => {
                if parsed.is_string() {
                    content = parsed.as_str().unwrap_or("").to_string();
                } else {
                    // Object, array, number, etc.
                    if let Some(r) = parsed.get("role").and_then(|v| v.as_str()) {
                        role = r.to_string();
                    }
                    if let Some(c) = parsed.get("content") {
                        content = if let Some(s) = c.as_str() {
                            s.to_string()
                        } else {
                            serde_json::to_string_pretty(c).unwrap_or_default()
                        };
                    } else {
                        content = serde_json::to_string_pretty(&parsed).unwrap_or_default();
                    }
                }
            }
            Err(_) => {
                // Parse failed — use raw data string
                content = data_str.clone();
            }
        }

        let data_size = data_str.len() as i64;

        // Get parts — schema: id, message_id, session_id, data
        let mut stmt = match conn.prepare(
            "SELECT id, message_id, session_id, data FROM part WHERE message_id = ? ORDER BY id ASC",
        ) {
            Ok(s) => s,
            Err(e) => return IpcResult::err(e.to_string()),
        };

        let part_rows = match stmt.query_map(rusqlite::params![&message_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?.unwrap_or_default(),
            ))
        }) {
            Ok(r) => r,
            Err(e) => return IpcResult::err(e.to_string()),
        };

        let mut parts = Vec::new();
        for row in part_rows {
            match row {
                Ok((p_id, p_msg_id, p_sess_id, p_data)) => {
                    parts.push(parse_part_data(&p_id, &p_msg_id, &p_sess_id, &p_data));
                }
                Err(e) => return IpcResult::err(e.to_string()),
            }
        }

        IpcResult::ok(Some(MessageDetailDTO {
            id,
            session_id,
            role,
            data_size,
            time_created,
            content,
            parts,
        }))
    })
    .await
    .unwrap_or_else(|e| IpcResult::err(format!("thread error: {}", e)))
}

/// messages:list-by-parent — query messages across parent + child sessions.
///
/// Frontend calls: `invokeSafe('messages_list_by_parent', { parentSessionId, childSessionIds, page, pageSize })`
#[tauri::command]
pub async fn messages_list_by_parent(
    app: AppHandle,
    parent_session_id: Option<String>,
    child_session_ids: Option<Vec<String>>,
    page: Option<i64>,
    page_size: Option<i64>,
) -> IpcResult<MessageListResult> {
    let state = app.state::<DbState>();
    let schema = state.schema();
    let db = state.clone_inner();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = match db::get_db(&db) {
            Ok(c) => c,
            Err(e) => return IpcResult::err(e),
        };

        let page = page.unwrap_or(1).max(1);
        let page_size = page_size.unwrap_or(50).clamp(1, 200);
        let offset = (page - 1) * page_size;

        // Collect session IDs
        let mut session_ids: Vec<String> = Vec::new();
        if let Some(parent) = &parent_session_id {
            session_ids.push(parent.clone());
        }
        if let Some(children) = &child_session_ids {
            for child in children {
                if !session_ids.contains(child) {
                    session_ids.push(child.clone());
                }
            }
        }

        if session_ids.is_empty() {
            return IpcResult::ok(MessageListResult {
                data: Vec::new(),
                total: 0,
                page,
                page_size,
            });
        }

        // 任一会话属于 v2 方言时由 compat 处理（混合方言逐会话取数后归并）；
        // 全部为 legacy 时返回 None，继续执行下面的 v1 SQL。
        let env = compat::env(&conn, schema.as_ref());
        if env.is_v2() {
            match compat::messages::list_by_parent(&conn, &env, &session_ids, page, page_size) {
                Ok(Some(result)) => return IpcResult::ok(result),
                Ok(None) => {}
                Err(e) => return IpcResult::err(e),
            }
        }

        // Build placeholders for IN clause
        let placeholders: String = session_ids
            .iter()
            .map(|_| "?")
            .collect::<Vec<_>>()
            .join(",");

        // Count total
        let count_sql = format!(
            "SELECT COUNT(*) as cnt FROM message WHERE session_id IN ({})",
            placeholders
        );
        let count_params: Vec<&dyn rusqlite::types::ToSql> = session_ids
            .iter()
            .map(|s| s as &dyn rusqlite::types::ToSql)
            .collect();
        let total: i64 = match conn.query_row(&count_sql, count_params.as_slice(), |row| row.get(0)) {
            Ok(t) => t,
            Err(e) => return IpcResult::err(e.to_string()),
        };

        // Query messages — SQL copied verbatim from messages.ts
        let query_sql = format!(
            r#"SELECT id, session_id, json_extract(data, '$.role') as role, LENGTH(data) as data_size, time_created,
                  COALESCE(
                    (SELECT GROUP_CONCAT(json_extract(p.data, '$.text'), char(10) || char(10))
                     FROM part p
                     WHERE p.message_id = message.id AND json_extract(p.data, '$.type') = 'text'
                     ORDER BY p.id ASC),
                    json_extract(data, '$.content'),
                    json_extract(data, '$.text'),
                    ''
                  ) as content_preview
           FROM message
           WHERE session_id IN ({})
           ORDER BY time_created ASC
           LIMIT ? OFFSET ?"#,
            placeholders
        );

        let mut stmt = match conn.prepare(&query_sql) {
            Ok(s) => s,
            Err(e) => return IpcResult::err(e.to_string()),
        };

        // Build params: session_ids + page_size + offset
        let mut query_params: Vec<&dyn rusqlite::types::ToSql> = session_ids
            .iter()
            .map(|s| s as &dyn rusqlite::types::ToSql)
            .collect();
        query_params.push(&page_size);
        query_params.push(&offset);

        let rows = match stmt.query_map(query_params.as_slice(), map_message_row) {
            Ok(r) => r,
            Err(e) => return IpcResult::err(e.to_string()),
        };

        let mut messages = Vec::new();
        for row in rows {
            match row {
                Ok(m) => messages.push(m),
                Err(e) => return IpcResult::err(e.to_string()),
            }
        }

        IpcResult::ok(MessageListResult {
            data: messages,
            total,
            page,
            page_size,
        })
    })
    .await
    .unwrap_or_else(|e| IpcResult::err(format!("thread error: {}", e)))
}

/// messages:search — 全文搜索。
///
/// 数据来源按优先级：
/// 1. **FTS5 sidecar**（`search::search`）：索引就绪且关键词 >= 3 字符时走
///    `MATCH`，trigram 分词支持中文子串；结果按 `time_created` 倒序取 100 条，
///    正文以不超过 200 字的 snippet 返回。
/// 2. **LIKE 回退**：索引未就绪/加载失败，或关键词 < 3 字符（trigram 下限）时，
///    在最近 30 天内用 LIKE 查询；v2 查 `session_message`，v1 沿用旧 `message`。
///
/// 任何索引侧错误都不会让命令失败：`search()` 内部 `log::warn` 后回退。
/// `SearchResult` 契约保持不变。
///
/// 前端调用：`invokeSafe('messages_search', keyword)`，
/// ipc.ts 把单字符串参数包装为 `{ value: keyword }`。
#[tauri::command]
pub async fn messages_search(
    app: AppHandle,
    value: String,
) -> IpcResult<Vec<SearchResult>> {
    let db = app.state::<DbState>().clone_inner();
    let index = app.state::<crate::search::SearchIndex>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = match db::get_db(&db) {
            Ok(c) => c,
            Err(e) => return IpcResult::err(e),
        };

        let results = crate::search::search(&conn, &index, &value);
        IpcResult::ok(results)
    })
    .await
    .unwrap_or_else(|e| IpcResult::err(format!("thread error: {}", e)))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::parse_part_data;

    /// v1 12 型：每型只断言「字段落在 DTO 的哪个槽位」，不重复 part_shape
    /// 里的双形状细节；这里锁定的是 v1 行 id / message_id / data_size 契约。
    #[test]
    fn v1_parse_part_data_covers_all_twelve_types() {
        let cases = [
            (json!({"type": "text", "text": "正文"}), "text"),
            (json!({"type": "reasoning", "text": "思考"}), "reasoning"),
            (
                json!({"type": "tool", "tool": "read", "callID": "c1", "state": {"status": "completed"}}),
                "tool",
            ),
            (json!({"type": "file", "mime": "image/png", "filename": "a.png"}), "file"),
            (json!({"type": "patch", "hash": "h", "files": ["a"]}), "patch"),
            (json!({"type": "snapshot", "snapshot": "snap"}), "snapshot"),
            (json!({"type": "agent", "name": "lead"}), "agent"),
            (json!({"type": "step-start", "snapshot": "abc"}), "step-start"),
            (json!({"type": "step-finish", "reason": "stop"}), "step-finish"),
            (json!({"type": "subtask", "description": "子任务"}), "subtask"),
            (json!({"type": "retry", "attempt": 1, "error": "boom"}), "retry"),
            (json!({"type": "compaction", "auto": true}), "compaction"),
        ];

        for (data, expected_type) in cases {
            let raw = data.to_string();
            let part = parse_part_data("part_1", "msg_1", "ses_1", &raw);
            assert_eq!(part.part_type, expected_type);
            assert_eq!(part.id, "part_1");
            assert_eq!(part.message_id, "msg_1");
            assert_eq!(part.session_id, "ses_1");
            assert_eq!(part.data_size, raw.len() as i64);
            assert!(part.summary.is_some(), "{expected_type} 必须有可读摘要");
        }
    }

    #[test]
    fn v1_step_finish_keeps_total_none_for_ipc_compatibility() {
        let part = parse_part_data(
            "p",
            "m",
            "s",
            &json!({
                "type": "step-finish",
                "reason": "stop",
                "tokens": {"input": 3, "output": 1, "cache": {"read": 2, "write": 0}}
            })
            .to_string(),
        );
        let tokens = part.tokens.expect("tokens mapped");
        assert_eq!(tokens.cache_read, 2);
        assert_eq!(tokens.total, None, "v1 的 total 由渲染端自行相加");
    }

    #[test]
    fn v1_unknown_type_and_malformed_rows_do_not_panic() {
        let unknown = parse_part_data(
            "p",
            "m",
            "s",
            &json!({"type": "future", "payload": {"x": 1}}).to_string(),
        );
        assert_eq!(unknown.part_type, "future");
        assert!(unknown.metadata.is_some(), "未知类型透传原始 JSON");

        // v1 缺 type / 非法 JSON 仍按 text 兜底（1.4.x 行为不变）。
        let missing_type = parse_part_data("p", "m", "s", &json!({"text": "旧行"}).to_string());
        assert_eq!(missing_type.part_type, "text");
        assert_eq!(missing_type.text.as_deref(), Some("旧行"));

        let broken = parse_part_data("p", "m", "s", "{not json");
        assert_eq!(broken.part_type, "text");
        assert!(broken.text.is_none());
    }
}

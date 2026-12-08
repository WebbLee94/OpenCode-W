//! v2 消息读取：方言解析 + `session_message` 分页。
//!
//! 三条硬约束（实施计划 TASK-009 ~ TASK-014）：
//!
//! 1. **v2-only 收口**：消息只读 `session_message`。迁移后留在旧表里的副本
//!    （同 id 冻结行 / 尾消息 / legacy-only 会话）不再是 OpenCode-W 的读对象
//!    ——v1 → v2 迁移由 OpenCode 自己负责。
//! 2. **类型默认安全**：`session_message.type` 只把 user / assistant / system /
//!    synthetic / compaction 当展示行，其余（idle / model-switched /
//!    agent-switched / 未来新增类型）只计入统计，不参与列表分页（LIMIT/OFFSET
//!    与 total 都只看可见行）；`CASE` 一律带 `ELSE 'system'` 兜底，不 panic
//!    （Q-03 / E-15）。
//! 3. **v1 零改动**：库是 v1 或会话只存在于旧表时返回 `Ok(None)`，由调用方继续
//!    执行原有 SQL。

use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;

use crate::commands::messages::{MessageDetailDTO, MessageListResult};
use crate::models::dto::MessageDTO;

use super::part_shape::{self, PartMeta};
use super::{event_parts, json_array, parts, v2_session_ids_in, Dialect, Env};

/// 展示层可见的 v2 消息类型（其余只计入统计，不参与列表分页）。
/// 生产路径的隐藏逻辑由 SQL 的 `visible` 列完成，这里的白名单供单测断言口径。
#[cfg(test)]
const VISIBLE_TYPES: [&str; 5] = ["user", "assistant", "system", "synthetic", "compaction"];

/// v2 消息分页主体。参数：?1 会话 id（JSON 数组）、?4 LIMIT、?5 OFFSET。
///
/// `role` 的 `CASE` 必须带 `ELSE 'system'`：未知类型不得让查询失败或 panic。
const V2_PAGE_SELECT: &str = r#"
SELECT sm.id AS id,
       sm.session_id AS session_id,
       CASE sm.type
         WHEN 'user' THEN 'user'
         WHEN 'assistant' THEN 'assistant'
         WHEN 'system' THEN 'system'
         WHEN 'synthetic' THEN 'system'
         WHEN 'compaction' THEN 'system'
         ELSE 'system'
       END AS role,
       LENGTH(sm.data) AS data_size,
       sm.time_created AS time_created,
       COALESCE(
         (SELECT GROUP_CONCAT(substr(json_extract(c.value, '$.text'), 1, 200), char(10) || char(10))
          FROM json_each(sm.data, '$.content') AS c
          WHERE json_extract(c.value, '$.type') = 'text'),
         json_extract(sm.data, '$.text'),
         ''
       ) AS preview,
       CASE sm.type
         WHEN 'user' THEN 1
         WHEN 'assistant' THEN 1
         WHEN 'system' THEN 1
         WHEN 'synthetic' THEN 1
         WHEN 'compaction' THEN 1
         ELSE 0
       END AS visible
FROM main.session_message AS sm
WHERE sm.session_id IN (SELECT value FROM json_each(?1))
"#;

/// 新版 v2 的消息分页预览：assistant 正文优先取 `session_part` 的 text 行，
/// 无 part 行时回退内联 `content[]`（消息级优先级，与取块层一致）。
///
/// 只在 `has_session_part(conn)` 为真时使用——旧库无该表，引用会报错。
/// 子查询按 `ordinal` 保证顺序，`type='text'` 只取正文块（不取 reasoning /
/// tool 输出，与内联预览口径一致）。
const V2_PAGE_SELECT_PARTS: &str = r#"
SELECT sm.id AS id,
       sm.session_id AS session_id,
       CASE sm.type
         WHEN 'user' THEN 'user'
         WHEN 'assistant' THEN 'assistant'
         WHEN 'system' THEN 'system'
         WHEN 'synthetic' THEN 'system'
         WHEN 'compaction' THEN 'system'
         ELSE 'system'
       END AS role,
       LENGTH(sm.data) AS data_size,
       sm.time_created AS time_created,
       COALESCE(
         (SELECT GROUP_CONCAT(substr(json_extract(sp.data, '$.text'), 1, 200), char(10) || char(10))
          FROM main.session_part AS sp
          WHERE sp.message_id = sm.id AND sp.type = 'text'),
         (SELECT GROUP_CONCAT(substr(json_extract(c.value, '$.text'), 1, 200), char(10) || char(10))
          FROM json_each(sm.data, '$.content') AS c
          WHERE json_extract(c.value, '$.type') = 'text'),
         json_extract(sm.data, '$.text'),
         ''
       ) AS preview,
       CASE sm.type
         WHEN 'user' THEN 1
         WHEN 'assistant' THEN 1
         WHEN 'system' THEN 1
         WHEN 'synthetic' THEN 1
         WHEN 'compaction' THEN 1
         ELSE 0
       END AS visible
FROM main.session_message AS sm
WHERE sm.session_id IN (SELECT value FROM json_each(?1))
"#;

// 已迁移会话的旧表尾消息与 legacy-only 会话合并已随 v2-only 收口取消
// （v2 模式不再读 `main.message` / `main.part`）。

/// 单会话消息分页。
///
/// 返回 `Ok(None)` 表示「不是 v2 方言」——调用方继续走原有 v1 SQL。
pub fn list(
    conn: &Connection,
    env: &Env,
    session_id: &str,
    page: i64,
    page_size: i64,
) -> Result<Option<MessageListResult>, String> {
    if !env.is_v2() || super::resolve_dialect(conn, session_id).map_err(|e| e.to_string())? != Dialect::V2
    {
        return Ok(None);
    }

    let v2_ids = vec![session_id.to_string()];
    let request = PageRequest { v2_ids: &v2_ids };

    Ok(Some(page_result(conn, &request, page, page_size)?))
}

/// 父会话 + 子会话的消息分页（混合方言时按会话分别取数后归并）。
///
/// 返回 `Ok(None)` 表示所有会话都是 legacy 方言，调用方沿用原有 v1 SQL。
pub fn list_by_parent(
    conn: &Connection,
    env: &Env,
    session_ids: &[String],
    page: i64,
    page_size: i64,
) -> Result<Option<MessageListResult>, String> {
    if !env.is_v2() || session_ids.is_empty() {
        return Ok(None);
    }

    let v2_set = v2_session_ids_in(conn, session_ids).map_err(|e| e.to_string())?;
    if v2_set.is_empty() {
        return Ok(None);
    }
    let v2_ids: Vec<String> = session_ids
        .iter()
        .filter(|id| v2_set.contains(*id))
        .cloned()
        .collect();

    let request = PageRequest { v2_ids: &v2_ids };

    Ok(Some(page_result(conn, &request, page, page_size)?))
}

/// 单条 v2 消息详情（含内容块与合成 step-finish）。
///
/// 返回 `Ok(None)` 表示 v2 表里没有这个 id（可能是旧表尾消息或已删除），
/// 调用方决定是否回退到 v1 读取。
pub fn detail(conn: &Connection, message_id: &str) -> Result<Option<MessageDetailDTO>, String> {
    let row = conn
        .query_row(
            "SELECT session_id, type, data, time_created \
             FROM main.session_message WHERE id = ?1",
            [message_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            },
        )
        .optional()
        .map_err(|e| e.to_string())?;

    let Some((session_id, message_type, data_str, time_created)) = row else {
        return Ok(None);
    };

    let data: Value = serde_json::from_str(&data_str).unwrap_or(Value::Null);

    // 统一内容源：session_part 优先、内联 content[] 兜底（1.5.0 T1-4）。
    let blocks = super::content::resolve_blocks(conn, message_id, &data)?;

    // display-only event 适配器（ADR 0014）：只服务消息详情；无 event 表时
    // `session_index` 返回 None，下面的组装与接入前逐字段一致。
    let event_index = event_parts::session_index(conn, &session_id);
    let event_message = event_index
        .as_ref()
        .and_then(|index| index.message(message_id));

    // 对齐校验与 event 是否提供 step-finish 共同决定是否保留合成 step-finish：
    // 对齐失败时 event 补丁整体放弃，合成 step-finish 必须保留，否则会少一个气泡。
    let event_can_finish = event_message
        .map(|event| {
            event.matches_content_blocks(blocks.len()) && event.has_step_finish()
        })
        .unwrap_or(false);

    let mut mapped = parts::map_message_with_blocks_opts(
        message_id,
        &session_id,
        &message_type,
        &data,
        &blocks,
        parts::MapOptions {
            synthesize_step_finish: !event_can_finish,
        },
    );

    // 消息级压缩记录：`session_message.type='compaction'` → 合成 CompactionPart。
    // 这条消息本身就是压缩事件，event 里的 compaction 补丁（挂在 user 消息上）
    // 与它不是同一条消息，因此这里不再走 event 补丁，避免出现两个边界线。
    let mut event_inserted_finish = false;
    if message_type == "compaction" {
        let part_id = format!("{message_id}:compaction");
        mapped.push(part_shape::compaction_message_part(
            PartMeta {
                id: &part_id,
                message_id,
                session_id: &session_id,
                data_size: 0,
            },
            &data,
        ));
    } else if let Some(event) = event_message {
        event_inserted_finish = event_parts::apply(
            conn,
            &session_id,
            message_id,
            &mut mapped,
            blocks.len(),
            message_type == "user",
            event,
        );
    }

    // 补丁被跳过（载荷被裁剪 / 回查失败）时回退到合成 step-finish：
    // `apply` 的返回值是唯一可信的「实际插入」信号，不能只看索引。
    if message_type == "assistant" && event_can_finish && !event_inserted_finish {
        mapped.push(parts::synthetic_step_finish(message_id, &session_id, &data));
    }

    Ok(Some(MessageDetailDTO {
        id: message_id.to_string(),
        session_id: session_id.clone(),
        role: role_for_type(&message_type).to_string(),
        data_size: data_str.len() as i64,
        time_created,
        content: parts::message_text_from_blocks(&data, &blocks),
        parts: mapped,
    }))
}

/// v2 消息类型 → 展示角色。未知类型折叠为 `system`（与 SQL 的 `CASE` 一致）。
pub fn role_for_type(message_type: &str) -> &'static str {
    match message_type {
        "user" => "user",
        "assistant" => "assistant",
        _ => "system",
    }
}

/// 该 v2 消息类型是否应在展示层出现（其余类型只计入统计）。
#[cfg(test)]
pub fn is_visible_type(message_type: &str) -> bool {
    VISIBLE_TYPES.contains(&message_type)
}

struct PageRequest<'a> {
    v2_ids: &'a [String],
}

fn page_result(
    conn: &Connection,
    request: &PageRequest<'_>,
    page: i64,
    page_size: i64,
) -> Result<MessageListResult, String> {
    let page = page.max(1);
    let page_size = page_size.clamp(1, 200);
    let offset = (page - 1) * page_size;

    let total = count_rows(conn, request)?;
    let rows = fetch_page(conn, request, page_size, offset)?;

    // 分页 SQL 已按 `visible = 1` 过滤，这里只作防御性兜底：
    // 即使将来有人误改 SQL，隐藏类型也不会泄漏到展示层。
    let data: Vec<MessageDTO> = rows
        .into_iter()
        .filter(|(_, visible)| *visible)
        .map(|(dto, _)| dto)
        .collect();

    Ok(MessageListResult {
        data,
        total,
        page,
        page_size,
    })
}

fn count_rows(conn: &Connection, request: &PageRequest<'_>) -> Result<i64, String> {
    if request.v2_ids.is_empty() {
        return Ok(0);
    }
    conn.query_row(
        // 白名单而非黑名单：未来新增的未知类型默认隐藏、不参与分页计数。
        "SELECT COUNT(*) FROM main.session_message \
         WHERE session_id IN (SELECT value FROM json_each(?1)) \
           AND type IN ('user', 'assistant', 'system', 'synthetic', 'compaction')",
        [json_array(request.v2_ids)],
        |row| row.get::<_, i64>(0),
    )
    .map_err(|e| e.to_string())
}

fn fetch_page(
    conn: &Connection,
    request: &PageRequest<'_>,
    limit: i64,
    offset: i64,
) -> Result<Vec<(MessageDTO, bool)>, String> {
    if request.v2_ids.is_empty() {
        return Ok(Vec::new());
    }

    let select = if super::content::has_session_part(conn) {
        V2_PAGE_SELECT_PARTS
    } else {
        V2_PAGE_SELECT
    };
    let sql = format!(
        "SELECT id, session_id, role, data_size, time_created, preview, visible FROM (\n\
         {select}\
         \n) WHERE visible = 1\nORDER BY time_created ASC, id ASC LIMIT ?2 OFFSET ?3"
    );

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(
            rusqlite::params![json_array(request.v2_ids), limit, offset],
            |row| {
                let preview: String = row.get::<_, Option<String>>(5)?.unwrap_or_default();
                let dto = MessageDTO {
                    id: row.get(0)?,
                    session_id: row.get(1)?,
                    role: row.get(2)?,
                    data_size: row.get(3)?,
                    time_created: row.get(4)?,
                    content: if preview.is_empty() {
                        None
                    } else {
                        Some(preview)
                    },
                };
                let visible: i64 = row.get(6)?;
                Ok((dto, visible != 0))
            },
        )
        .map_err(|e| e.to_string())?;

    let mut messages = Vec::new();
    for row in rows {
        messages.push(row.map_err(|e| e.to_string())?);
    }
    Ok(messages)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{detail, is_visible_type, list, list_by_parent, role_for_type};
    use crate::compat::test_support::{
        insert_event, insert_event_sequence, insert_legacy_message, insert_legacy_part,
        insert_legacy_session, insert_v2_message, insert_v2_session, open_env, v2_events,
        v2_mixed,
    };
    use crate::compat::{env, v2_share};

    fn assistant_data(text: &str, tokens: (i64, i64, i64, i64, i64), cost: f64) -> String {
        json!({
            "content": [{"type": "text", "text": text}],
            "finish": "stop",
            "tokens": {
                "input": tokens.0, "output": tokens.1, "reasoning": tokens.2,
                "cache": {"read": tokens.3, "write": tokens.4}
            },
            "cost": cost
        })
        .to_string()
    }

    /// v2 会话：可见消息 + 隐藏事件/未知类型（含 skill/shell/location-switched）+ 2 条旧表尾消息，
    /// 其中 1 条旧表消息与 v2 同 id（必须去重）。
    fn fixture() -> (rusqlite::Connection, crate::schema::SchemaInfo) {
        let conn = v2_mixed();
        insert_v2_session(&conn, "ses_both", Some("迁移会话"));
        insert_legacy_session(&conn, "ses_both");

        insert_v2_message(&conn, "msg_00", "ses_both", "user", 0, 100, r#"{"text":"迁移前提问"}"#);
        insert_v2_message(
            &conn,
            "msg_01",
            "ses_both",
            "assistant",
            1,
            110,
            &assistant_data("迁移前回答", (10, 2, 1, 3, 4), 0.5),
        );
        insert_v2_message(&conn, "msg_02", "ses_both", "idle", 2, 120, r#"{"outcome":"failed"}"#);
        insert_v2_message(
            &conn,
            "msg_03",
            "ses_both",
            "model-switched",
            3,
            130,
            r#"{"model":{"id":"next"}}"#,
        );
        insert_v2_message(&conn, "msg_04", "ses_both", "future-type", 4, 140, r#"{}"#);
        insert_v2_message(&conn, "msg_05", "ses_both", "assistant", 5, 150, &assistant_data("v2 新回答", (20, 5, 0, 0, 0), 0.25));
        insert_v2_message(
            &conn,
            "msg_06",
            "ses_both",
            "skill",
            6,
            151,
            r#"{"time":{"created":151},"skill":"brainstorming","name":"brainstorming","text":"skill loaded"}"#,
        );
        insert_v2_message(
            &conn,
            "msg_07",
            "ses_both",
            "shell",
            7,
            152,
            r#"{"time":{"created":152,"completed":152},"shellID":"sh_fixture","command":"ls","status":"completed","exit":0}"#,
        );
        insert_v2_message(
            &conn,
            "msg_08",
            "ses_both",
            "location-switched",
            8,
            153,
            r#"{"time":{"created":153},"location":{"directory":"/tmp/fixture"}}"#,
        );

        // 旧表：1 条与 v2 同 id（去重）、2 条尾消息
        insert_legacy_message(&conn, "msg_01", "ses_both", 110, "assistant");
        insert_legacy_part(&conn, "p_dup", "msg_01", "ses_both", r#"{"type":"text","text":"旧表重复行"}"#);
        insert_legacy_message(&conn, "msg_tail_a", "ses_both", 160, "assistant");
        insert_legacy_part(
            &conn,
            "p_tail_a",
            "msg_tail_a",
            "ses_both",
            r#"{"type":"text","text":"尾消息 A"}"#,
        );
        insert_legacy_message(&conn, "msg_tail_b", "ses_both", 170, "user");
        insert_legacy_part(
            &conn,
            "p_tail_b",
            "msg_tail_b",
            "ses_both",
            r#"{"type":"text","text":"尾消息 B"}"#,
        );

        let info = open_env(&conn);
        (conn, info)
    }

    #[test]
    fn mixed_legacy_copies_are_not_merged_into_v2_pages() {
        let (conn, info) = fixture();
        let compat = env(&conn, Some(&info));

        let result = list(&conn, &compat, "ses_both", 1, 50)
            .expect("v2 list runs")
            .expect("ses_both 是 v2 会话");

        // v2-only 收口：total = 3 条可见 v2 消息；旧表副本（同 id 行 + 尾消息）不合并。
        assert_eq!(result.total, 3);

        let ids: Vec<&str> = result.data.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["msg_00", "msg_01", "msg_05"]);
        assert_eq!(result.data[1].role, "assistant");
    }

    #[test]
    fn hidden_message_types_are_not_returned_or_counted() {
        let (conn, info) = fixture();
        let compat = env(&conn, Some(&info));

        let result = list(&conn, &compat, "ses_both", 1, 50)
            .expect("v2 list runs")
            .expect("v2 会话");

        let returned = result.data.iter().map(|m| m.id.as_str()).collect::<Vec<_>>();
        for hidden in [
            "msg_02",
            "msg_03",
            "msg_04",
            "msg_06",
            "msg_07",
            "msg_08",
        ] {
            assert!(!returned.contains(&hidden), "{hidden} 必须隐藏");
        }
        assert_eq!(
            result.total,
            returned.len() as i64,
            "隐藏类型不计入列表 total"
        );
        assert_eq!(
            returned,
            vec!["msg_00", "msg_01", "msg_05"],
            "隐藏类型不应挤占列表"
        );

        for hidden in [
            "idle",
            "agent-switched",
            "model-switched",
            "skill",
            "shell",
            "location-switched",
            "unknown-future",
        ] {
            assert!(!is_visible_type(hidden), "{hidden} 应为隐藏类型");
        }
        for visible in ["user", "assistant", "system", "synthetic", "compaction"] {
            assert!(is_visible_type(visible), "{visible} 应为可见类型");
        }
        assert_eq!(role_for_type("agent-switched"), "system");
        assert_eq!(role_for_type("synthetic"), "system");
    }

    /// 3 条可见 v2 消息，分页槽位只对 v2 行生效；旧表副本不参与分页。
    #[test]
    fn pagination_is_stable_across_v2_rows() {
        let (conn, info) = fixture();
        let compat = env(&conn, Some(&info));

        let first = list(&conn, &compat, "ses_both", 1, 2)
            .expect("page 1")
            .expect("v2 会话");
        let second = list(&conn, &compat, "ses_both", 2, 2)
            .expect("page 2")
            .expect("v2 会话");
        let third = list(&conn, &compat, "ses_both", 3, 2)
            .expect("page 3")
            .expect("v2 会话");

        for page in [&first, &second] {
            assert_eq!(page.total, 3, "total 只数可见行（隐藏类型不占槽位）");
        }
        // 隐藏类型不参与分页：3 条可见行按 2/1 连续翻页，没有空白页。
        assert_eq!(
            first.data.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            vec!["msg_00", "msg_01"]
        );
        assert_eq!(
            second.data.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            vec!["msg_05"]
        );
        assert!(third.data.is_empty(), "越界页自然为空");
    }

    #[test]
    fn hidden_types_do_not_consume_page_slots() {
        let conn = v2_mixed();
        insert_v2_session(&conn, "ses_paged", Some("分页会话"));
        insert_legacy_session(&conn, "ses_paged");

        // 20 条 v2 消息，其中 3 条隐藏类型（idle / model-switched / 未知）。
        for seq in 0..20_i64 {
            let (kind, payload) = match seq {
                4 => ("idle", r#"{"outcome":"failed"}"#.to_string()),
                11 => ("model-switched", r#"{"model":"x"}"#.to_string()),
                18 => ("unknown-future", r#"{"raw":true}"#.to_string()),
                _ if seq % 2 == 0 => ("user", r#"{"text":"提问"}"#.to_string()),
                _ => (
                    "assistant",
                    r#"{"content":[{"type":"text","text":"回答"}]}"#.to_string(),
                ),
            };
            insert_v2_message(
                &conn,
                &format!("msg_{seq:02}"),
                "ses_paged",
                kind,
                seq,
                100 + seq,
                &payload,
            );
        }
        // 迁移后旧客户端追加的 2 条尾消息（v2-only：不再合并进列表）。
        insert_legacy_message(&conn, "tail_00", "ses_paged", 200, "user");
        insert_legacy_message(&conn, "tail_01", "ses_paged", 201, "user");

        let info = open_env(&conn);
        let compat = env(&conn, Some(&info));

        let first = list(&conn, &compat, "ses_paged", 1, 10)
            .expect("page 1")
            .expect("v2 会话");
        let second = list(&conn, &compat, "ses_paged", 2, 10)
            .expect("page 2")
            .expect("v2 会话");

        // 17 条可见 v2 消息（3 条隐藏不计）；尾消息不再合并。
        assert_eq!(first.total, 17);
        assert_eq!(second.total, 17);
        assert_eq!(first.data.len(), 10);
        assert_eq!(second.data.len(), 7, "第二页必须是 7 条，而不是空白页");
        assert!(
            first.data.iter().chain(second.data.iter()).all(|m| !m.id.starts_with("tail_")),
            "旧表尾消息不再进入消息列表"
        );

        let mut ids: Vec<&str> = first
            .data
            .iter()
            .chain(second.data.iter())
            .map(|m| m.id.as_str())
            .collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), 17, "两页无重复、无遗漏");
        for hidden in ["msg_04", "msg_11", "msg_18"] {
            assert!(!ids.contains(&hidden), "{hidden} 必须隐藏且不占槽位");
        }
    }

    #[test]
    fn legacy_only_session_is_delegated_to_the_v1_path() {
        let (conn, info) = fixture();
        insert_legacy_session(&conn, "ses_legacy_only");
        insert_legacy_message(&conn, "legacy_msg", "ses_legacy_only", 500, "user");
        let compat = env(&conn, Some(&info));

        assert!(list(&conn, &compat, "ses_legacy_only", 1, 50)
            .expect("list runs")
            .is_none());
        assert!(list(&conn, &compat, "ses_missing", 1, 50)
            .expect("list runs")
            .is_none());
    }

    #[test]
    fn parent_list_merges_v2_sessions_and_skips_legacy_sessions() {
        let (conn, info) = fixture();
        insert_v2_session(&conn, "ses_child_v2", Some("子会话"));
        insert_v2_message(&conn, "child_msg", "ses_child_v2", "user", 0, 115, r#"{"text":"子会话提问"}"#);
        insert_legacy_session(&conn, "ses_child_legacy");
        insert_legacy_message(&conn, "child_legacy_msg", "ses_child_legacy", 118, "user");
        let compat = env(&conn, Some(&info));

        let sessions = vec![
            "ses_both".to_string(),
            "ses_child_v2".to_string(),
            "ses_child_legacy".to_string(),
        ];
        let result = list_by_parent(&conn, &compat, &sessions, 1, 50)
            .expect("list runs")
            .expect("存在 v2 会话时由 compat 处理");

        // v2-only 收口：3 条可见父消息 + 1 条 v2 子消息；legacy 子会话不合并。
        assert_eq!(result.total, 4);
        let ids: Vec<&str> = result.data.iter().map(|m| m.id.as_str()).collect();
        assert!(ids.contains(&"child_msg"));
        assert!(!ids.contains(&"child_legacy_msg"), "legacy 子会话正文不再读取");
        assert_eq!(
            ids,
            vec!["msg_00", "msg_01", "child_msg", "msg_05"],
            "跨会话按 time_created 归并"
        );
    }

    #[test]
    fn all_legacy_parent_list_is_delegated_to_the_v1_path() {
        let (conn, info) = fixture();
        let compat = env(&conn, Some(&info));
        let sessions = vec!["ses_legacy_only".to_string()];
        assert!(list_by_parent(&conn, &compat, &sessions, 1, 50)
            .expect("list runs")
            .is_none());
    }

    #[test]
    fn v1_database_is_never_routed_to_v2_reads() {
        let conn = v2_mixed();
        conn.execute_batch("DROP TABLE session_message; DROP TABLE session_v2;")
            .expect("v2 tables drop");
        let info = open_env(&conn);
        let compat = env(&conn, Some(&info));

        assert!(!compat.is_v2());
        assert!(list(&conn, &compat, "any", 1, 50).expect("list runs").is_none());
        assert!(list_by_parent(&conn, &compat, &["any".to_string()], 1, 50)
            .expect("list runs")
            .is_none());
    }

    #[test]
    fn detail_maps_content_blocks_and_step_finish() {
        let (conn, info) = fixture();
        let compat = env(&conn, Some(&info));
        assert_eq!(compat.mode, crate::schema::SchemaMode::V2Mixed);

        let assistant_detail = detail(&conn, "msg_01")
            .expect("detail runs")
            .expect("v2 消息存在");
        assert_eq!(assistant_detail.session_id, "ses_both");
        assert_eq!(assistant_detail.role, "assistant");
        assert_eq!(assistant_detail.content, "迁移前回答");
        assert_eq!(
            assistant_detail.parts.len(),
            2,
            "1 个 text 块 + 合成 step-finish"
        );
        assert_eq!(assistant_detail.parts[0].id, "msg_01:000001");
        assert_eq!(assistant_detail.parts[1].id, "msg_01:step-finish");
        assert_eq!(
            assistant_detail.parts[1].tokens.as_ref().and_then(|t| t.total),
            Some(20)
        );

        // key 与 v1 共享 id 的旧表行不会覆盖 v2 结果
        let user = detail(&conn, "msg_00")
            .expect("detail runs")
            .expect("v2 user 消息存在");
        assert_eq!(user.role, "user");
        assert_eq!(user.parts.len(), 1);
        assert_eq!(user.parts[0].part_type, "text");

        assert!(detail(&conn, "msg_tail_a").expect("detail runs").is_none());
    }

    #[test]
    fn share_is_unavailable_for_unshared_v2_session() {
        let (conn, info) = fixture();
        let compat = env(&conn, Some(&info));
        assert_eq!(compat.mode, crate::schema::SchemaMode::V2Mixed);
        assert!(v2_share(&conn, "ses_both").expect("share runs").is_none());
    }
    /// event 适配器接入点：assistant 消息用 event 的 step-start / step-finish，
    /// 并抑制 v2 的合成 step-finish（同一条消息只出现一个步骤尾）。
    #[test]
    fn detail_uses_event_step_finish_and_suppresses_the_synthetic_one() {
        let conn = v2_events();
        insert_v2_session(&conn, "ses_evt", Some("事件会话"));
        insert_v2_message(
            &conn,
            "msg_evt",
            "ses_evt",
            "assistant",
            0,
            100,
            &json!({
                "content": [
                    {"type": "reasoning", "text": "先想"},
                    {"type": "text", "text": "答案"}
                ],
                "finish": "stop",
                "tokens": {"input": 99, "output": 99}
            })
            .to_string(),
        );
        insert_event_sequence(&conn, "ses_evt", 10);
        let events = [
            (1, json!({"id": "prt_s", "messageID": "msg_evt", "type": "step-start"}), 100),
            (2, json!({"id": "prt_r", "messageID": "msg_evt", "type": "reasoning", "text": "先想"}), 101),
            (3, json!({"id": "prt_t", "messageID": "msg_evt", "type": "text", "text": "答案"}), 102),
            (
                4,
                json!({"id": "prt_f", "messageID": "msg_evt", "type": "step-finish",
                       "reason": "stop", "cost": 0.03,
                       "tokens": {"input": 7, "output": 2}}),
                103,
            ),
        ];
        for (seq, part, time_ms) in events {
            insert_event(
                &conn,
                &format!("evt_{seq}"),
                "ses_evt",
                seq,
                "message.part.updated.1",
                &json!({"part": part, "time": time_ms}).to_string(),
            );
        }
        open_env(&conn);

        let message = detail(&conn, "msg_evt")
            .expect("detail runs")
            .expect("v2 message exists");

        let types: Vec<&str> = message.parts.iter().map(|part| part.part_type.as_str()).collect();
        assert_eq!(types, vec!["step-start", "reasoning", "text", "step-finish"]);
        let finish_count = message
            .parts
            .iter()
            .filter(|part| part.part_type == "step-finish")
            .count();
        assert_eq!(finish_count, 1, "合成 step-finish 必须被抑制");
        let finish = message.parts.last().expect("finish");
        assert_eq!(finish.cost, Some(0.03));
        assert_eq!(finish.tokens.as_ref().map(|tokens| tokens.input), Some(7));
    }

    /// 消息级 compaction：合成 CompactionPart，`auto = reason == "auto"`，
    /// summary/status/cost/tokens 进入 DTO。
    #[test]
    fn detail_synthesizes_compaction_part_for_compaction_message() {
        let conn = v2_events();
        insert_v2_session(&conn, "ses_comp", Some("压缩会话"));
        insert_v2_message(
            &conn,
            "msg_comp",
            "ses_comp",
            "compaction",
            0,
            100,
            &json!({
                "time": {"created": 100},
                "status": "completed",
                "reason": "auto",
                "summary": "压缩后的工作摘要",
                "cost": 0.2,
                "tokens": {"input": 9, "output": 2, "reasoning": 0, "cache": {"read": 1, "write": 0}}
            })
            .to_string(),
        );
        open_env(&conn);

        let message = detail(&conn, "msg_comp")
            .expect("detail runs")
            .expect("compaction message exists");

        assert_eq!(message.parts.len(), 1, "没有正文块时只产出压缩边界");
        let part = &message.parts[0];
        assert_eq!(part.part_type, "compaction");
        assert_eq!(part.compaction_auto, Some(true));
        assert_eq!(part.status.as_deref(), Some("completed"));
        assert_eq!(part.cost, Some(0.2));
        assert_eq!(part.summary.as_deref(), Some("压缩后的工作摘要"));
        assert_eq!(part.text.as_deref(), Some("压缩后的工作摘要"), "全文进 text");
        assert_eq!(part.tokens.as_ref().map(|tokens| tokens.cache_read), Some(1));
    }

    /// event 只有 step-start（没有 step-finish）时，合成 step-finish 必须保留。
    #[test]
    fn detail_with_event_step_start_keeps_the_synthetic_finish() {
        let conn = v2_events();
        insert_v2_session(&conn, "ses_step", Some("步骤会话"));
        insert_v2_message(
            &conn,
            "msg_step",
            "ses_step",
            "assistant",
            0,
            100,
            &json!({
                "content": [{"type": "text", "text": "答案"}],
                "finish": "stop",
                "tokens": {"input": 5, "output": 1}
            })
            .to_string(),
        );
        insert_event_sequence(&conn, "ses_step", 10);
        for (seq, part, time_ms) in [
            (1, json!({"id": "prt_s", "messageID": "msg_step", "type": "step-start"}), 100),
            (2, json!({"id": "prt_t", "messageID": "msg_step", "type": "text", "text": "答案"}), 101),
        ] {
            insert_event(
                &conn,
                &format!("evt_step_{seq}"),
                "ses_step",
                seq,
                "message.part.updated.1",
                &json!({"part": part, "time": time_ms}).to_string(),
            );
        }
        open_env(&conn);

        let message = detail(&conn, "msg_step")
            .expect("detail runs")
            .expect("v2 message exists");
        let types: Vec<&str> = message.parts.iter().map(|part| part.part_type.as_str()).collect();
        assert_eq!(types, vec!["step-start", "text", "step-finish"]);
        let finish = message.parts.last().expect("finish");
        assert_eq!(finish.id, "msg_step:step-finish", "回退到合成 step-finish");
        assert_eq!(finish.tokens.as_ref().map(|tokens| tokens.input), Some(5));
    }

    /// 无 event 表时详情逐字段保持现状（不因为适配器接入多出/少掉 Part）。
    #[test]
    fn detail_without_event_table_keeps_existing_parts() {
        let (conn, _info) = fixture();
        let message = detail(&conn, "msg_01")
            .expect("detail runs")
            .expect("v2 message exists");
        assert_eq!(message.parts.len(), 2);
        assert_eq!(message.parts[1].id, "msg_01:step-finish");
    }

}

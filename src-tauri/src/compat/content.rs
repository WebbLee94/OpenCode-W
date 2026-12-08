//! v2 消息「统一内容源解析」：session_part 优先、内联 `content[]` 兜底。
//!
//! 新版 OpenCode 把 assistant 内容块从 `session_message.data.content[]`
//! 迁移到独立的 `session_part` 表。本模块提供**唯一取块入口**，让所有
//! 读取点（排行 / 详情 / 消息 / 待办 / fork / 搜索）共享同一口径。
//!
//! 优先级（对齐上游 `withParts`，消息级互斥）：
//! 1. `session_part` 中该 `message_id` 的行（按 `ordinal` 升序）→ 用 `data` 列；
//! 2. 否则 `data.content` 非空数组 → 直接用；
//! 3. 否则空（用户消息仍由 `data.text` 合成，见 `parts::map_message`）。
//!
//! 约束（SEC-001 / ADR 0012）：只读、不写库、不建索引；表名来自编译期常量，
//! 全部取值参数化；`session_part` 缺表时走能力分支，行为与旧库一致。

use std::collections::{HashMap, HashSet};

use rusqlite::Connection;
use serde_json::Value;

/// session_part 表名（编译期常量，不拼接任何外部输入）。
const SESSION_PART_TABLE: &str = "session_part";

/// 上游是否已启用 `session_part` 表（只读探测 main.sqlite_master）。
///
/// 旧 v2 库没有该表：返回 false，调用方直接读内联 `content[]`，行为零改动。
pub fn has_session_part(conn: &Connection) -> bool {
    super::table_exists(conn, SESSION_PART_TABLE).unwrap_or(false)
}

/// 取内联 `content[]` 块（消息级兜底源）。
pub fn inline_blocks(data: &Value) -> Vec<Value> {
    data.get("content")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

/// 解析一条消息的内容块。
///
/// 见模块级文档的三态优先级。单条坏 JSON 块被跳过（防御性，不 panic、
/// 不中断整条消息的展示），这与投影路径「坏 JSON 视为失败后回退」不同：
/// 此处是面向展示的取块，尽量给出可读内容。
pub fn resolve_blocks(
    conn: &Connection,
    message_id: &str,
    data: &Value,
) -> Result<Vec<Value>, String> {
    if !has_session_part(conn) {
        return Ok(inline_blocks(data));
    }

    let mut stmt = conn
        .prepare(
            "SELECT data FROM main.session_part \
             WHERE message_id = ?1 ORDER BY ordinal ASC",
        )
        .map_err(|e| format!("session_part 取块准备失败：{e}"))?;
    let rows = stmt
        .query_map([message_id], |row| row.get::<_, String>(0))
        .map_err(|e| format!("session_part 取块失败：{e}"))?;

    let mut blocks = Vec::new();
    for row in rows {
        let json = row.map_err(|e| format!("session_part 取块失败：{e}"))?;
        if let Ok(block) = serde_json::from_str::<Value>(&json) {
            blocks.push(block);
        }
    }

    if blocks.is_empty() {
        Ok(inline_blocks(data))
    } else {
        Ok(blocks)
    }
}

/// 批量取块，避免会话详情 N+1。
///
/// `data_by_id` 提供每条消息的内联 JSON（兜底源）。返回值覆盖所有
/// `message_ids`：有 part 行的消息用 part 块，其余用内联 `content[]`。
/// 供需要一次性取多条消息块的调用方使用（如批量详情）。
#[allow(dead_code)]
pub fn resolve_blocks_batch(
    conn: &Connection,
    message_ids: &[String],
    data_by_id: &HashMap<String, Value>,
) -> Result<HashMap<String, Vec<Value>>, String> {
    let mut out: HashMap<String, Vec<Value>> = HashMap::new();
    for id in message_ids {
        let inline = data_by_id
            .get(id)
            .map(inline_blocks)
            .unwrap_or_default();
        out.insert(id.clone(), inline);
    }

    if message_ids.is_empty() || !has_session_part(conn) {
        return Ok(out);
    }

    // 用 json_each 传参，避免把 message_ids 拼进 SQL；窗口下推由 IN 完成。
    let sql = "SELECT message_id, data FROM main.session_part \
               WHERE message_id IN (SELECT value FROM json_each(?1)) \
               ORDER BY message_id ASC, ordinal ASC";
    let ids = super::json_array(message_ids);
    let mut stmt = conn
        .prepare(sql)
        .map_err(|e| format!("session_part 批量取块准备失败：{e}"))?;
    let rows = stmt
        .query_map([ids], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| format!("session_part 批量取块失败：{e}"))?;

    // 第一次见到某消息的 part 行时清空内联兜底，落实消息级优先级。
    let mut replaced: HashSet<String> = HashSet::new();
    for row in rows {
        let (message_id, json) = row.map_err(|e| format!("session_part 批量取块失败：{e}"))?;
        let block = match serde_json::from_str::<Value>(&json) {
            Ok(block) => block,
            Err(_) => continue,
        };
        let entry = out.entry(message_id.clone()).or_default();
        if replaced.insert(message_id) {
            entry.clear();
        }
        entry.push(block);
    }

    Ok(out)
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use serde_json::{json, Value};

    use super::{has_session_part, inline_blocks, resolve_blocks, resolve_blocks_batch};
    use crate::compat::test_support::{
        insert_session_part, insert_v2_message, insert_v2_session, open_env, v2_fresh, v2_parts,
    };

    fn data_with(content: Vec<Value>) -> String {
        json!({ "content": content }).to_string()
    }

    #[test]
    fn old_v2_database_without_session_part_falls_back_to_inline_content() {
        let conn = v2_fresh();
        insert_v2_session(&conn, "ses_old", None);
        insert_v2_message(
            &conn,
            "msg_old",
            "ses_old",
            "assistant",
            0,
            100,
            &data_with(vec![json!({"type": "text", "text": "内联正文"})]),
        );

        assert!(!has_session_part(&conn));
        let parsed: Value = serde_json::from_str(
            &conn
                .query_row(
                    "SELECT data FROM session_message WHERE id = 'msg_old'",
                    [],
                    |row| row.get::<_, String>(0),
                )
                .unwrap(),
        )
        .unwrap();

        let blocks = resolve_blocks(&conn, "msg_old", &parsed).unwrap();
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0]["text"], "内联正文");
    }

    #[test]
    fn session_part_rows_take_priority_over_inline_content() {
        let conn = v2_parts();
        insert_v2_session(&conn, "ses_new", None);
        insert_v2_message(
            &conn,
            "msg_new",
            "ses_new",
            "assistant",
            0,
            100,
            &data_with(vec![json!({"type": "text", "text": "旧内联"})]),
        );
        insert_session_part(
            &conn,
            "msg_new",
            "ses_new",
            0,
            "text",
            &json!({"type": "text", "text": "part 正文一"}).to_string(),
        );
        insert_session_part(
            &conn,
            "msg_new",
            "ses_new",
            1,
            "tool",
            &json!({"type": "tool", "name": "read", "state": {"status": "completed"}})
                .to_string(),
        );
        open_env(&conn);

        assert!(has_session_part(&conn));
        let parsed: Value = serde_json::from_str(
            &conn
                .query_row(
                    "SELECT data FROM session_message WHERE id = 'msg_new'",
                    [],
                    |row| row.get::<_, String>(0),
                )
                .unwrap(),
        )
        .unwrap();

        let blocks = resolve_blocks(&conn, "msg_new", &parsed).unwrap();
        assert_eq!(blocks.len(), 2, "part 行优先，按 ordinal 排序，不取并集");
        assert_eq!(blocks[0]["text"], "part 正文一");
        assert_eq!(blocks[1]["name"], "read");
    }

    #[test]
    fn empty_part_table_falls_back_to_inline_content() {
        let conn = v2_parts();
        insert_v2_session(&conn, "ses_empty", None);
        insert_v2_message(
            &conn,
            "msg_empty",
            "ses_empty",
            "assistant",
            0,
            100,
            &data_with(vec![json!({"type": "text", "text": "兜底正文"})]),
        );
        open_env(&conn);

        let blocks = resolve_blocks(&conn, "msg_empty", &json!({"content": [{"type": "text", "text": "兜底正文"}]})).unwrap();
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0]["text"], "兜底正文");
    }

    #[test]
    fn inline_blocks_returns_empty_for_missing_or_non_array_content() {
        assert!(inline_blocks(&json!({})).is_empty());
        assert!(inline_blocks(&json!({"content": "not-array"})).is_empty());
        assert_eq!(inline_blocks(&json!({"content": [1, 2]})).len(), 2);
    }

    #[test]
    fn unknown_session_part_type_is_preserved() {
        let conn = v2_parts();
        insert_v2_session(&conn, "ses_future", None);
        insert_v2_message(
            &conn,
            "msg_future",
            "ses_future",
            "assistant",
            0,
            100,
            &data_with(vec![json!({"type": "text", "text": "旧内联不应被采用"})]),
        );
        insert_session_part(
            &conn,
            "msg_future",
            "ses_future",
            0,
            "future-type",
            &json!({"type": "future-type", "payload": {"x": 1}}).to_string(),
        );
        open_env(&conn);

        let parsed: Value = serde_json::from_str(
            &conn
                .query_row(
                    "SELECT data FROM session_message WHERE id = 'msg_future'",
                    [],
                    |row| row.get::<_, String>(0),
                )
                .unwrap(),
        )
        .unwrap();

        let blocks = resolve_blocks(&conn, "msg_future", &parsed).unwrap();
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0]["type"], "future-type");
        assert_eq!(blocks[0]["payload"]["x"], 1);
    }

    #[test]
    fn batch_resolves_mixed_messages_without_n_plus_1() {
        let conn = v2_parts();
        insert_v2_session(&conn, "ses_batch", None);
        insert_v2_message(
            &conn,
            "msg_parts",
            "ses_batch",
            "assistant",
            0,
            100,
            &data_with(vec![json!({"type": "text", "text": "旧内联"})]),
        );
        insert_v2_message(
            &conn,
            "msg_inline",
            "ses_batch",
            "assistant",
            1,
            110,
            &data_with(vec![json!({"type": "text", "text": "仅内联"})]),
        );
        insert_session_part(
            &conn,
            "msg_parts",
            "ses_batch",
            0,
            "text",
            &json!({"type": "text", "text": "新 part"}).to_string(),
        );
        open_env(&conn);

        let ids = vec!["msg_parts".to_string(), "msg_inline".to_string()];
        let data_by_id: HashMap<String, Value> = HashMap::from([
            (
                "msg_parts".to_string(),
                json!({"content": [{"type": "text", "text": "旧内联"}]}),
            ),
            (
                "msg_inline".to_string(),
                json!({"content": [{"type": "text", "text": "仅内联"}]}),
            ),
        ]);

        let resolved = resolve_blocks_batch(&conn, &ids, &data_by_id).unwrap();
        assert_eq!(resolved.len(), 2);
        assert_eq!(resolved["msg_parts"].len(), 1);
        assert_eq!(resolved["msg_parts"][0]["text"], "新 part");
        assert_eq!(resolved["msg_inline"].len(), 1);
        assert_eq!(resolved["msg_inline"][0]["text"], "仅内联");
    }

    #[test]
    fn batch_on_old_database_preserves_inline_blocks() {
        let conn = v2_fresh();
        let ids = vec!["msg_x".to_string()];
        let data_by_id: HashMap<String, Value> = HashMap::from([(
            "msg_x".to_string(),
            json!({"content": [{"type": "text", "text": "老库正文"}]}),
        )]);

        let resolved = resolve_blocks_batch(&conn, &ids, &data_by_id).unwrap();
        assert_eq!(resolved["msg_x"][0]["text"], "老库正文");
    }
}

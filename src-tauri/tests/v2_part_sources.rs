//! F2 / F3 / F5：v2 内联 `content[]`、`session_part` 与回退路径的数据契约。
//!
//! 覆盖设计 §7.2：
//! - v2 内联 3 型 + 未知 `future-block` + `content: []` + `data.text`；
//! - `session_part` ordinal 乱序/空洞、与内联并存、空表回退、旧 v2 无表；
//! - 边界库（空 event / 空 parts / 混合父子会话）逐字段等价现状。

mod support;

use serde_json::Value;
use support::fixtures::{
    f2_v2_content_3, f3_old_v2_without_tables, f3_v2_session_part_3, f5_empty_event_and_parts,
    f5_empty_parts_with_noise_event, f5_mixed_parent_child,
};

fn table_exists(conn: &rusqlite::Connection, name: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
        [name],
        |row| row.get::<_, i64>(0),
    )
    .is_ok()
}

fn message_data(conn: &rusqlite::Connection, id: &str) -> Value {
    let raw: String = conn
        .query_row("SELECT data FROM session_message WHERE id = ?1", [id], |row| row.get(0))
        .unwrap_or_else(|e| panic!("消息 {id} 必须存在：{e}"));
    serde_json::from_str(&raw).expect("消息 data 必须是合法 JSON")
}

fn part_rows(conn: &rusqlite::Connection, message_id: &str) -> Vec<(i64, String, Value)> {
    let mut stmt = conn
        .prepare("SELECT ordinal, type, data FROM session_part WHERE message_id = ?1 ORDER BY ordinal ASC")
        .expect("查询准备");
    stmt.query_map([message_id], |row| {
        let ordinal: i64 = row.get(0)?;
        let ty: String = row.get(1)?;
        let raw: String = row.get(2)?;
        Ok((ordinal, ty, serde_json::from_str(&raw).unwrap_or(Value::Null)))
    })
    .expect("查询执行")
    .collect::<Result<_, _>>()
    .expect("行读取")
}

// ─── F2：内联 3 型 + 未知 + 空数组 + data.text ───────────────────────────

#[test]
fn inline_content_has_three_known_types_plus_unknown_passthrough() {
    let conn = f2_v2_content_3();
    let data = message_data(&conn, "msg_inline_mixed");
    let blocks = data["content"].as_array().expect("content 是数组");

    let types: Vec<&str> = blocks.iter().filter_map(|b| b["type"].as_str()).collect();
    assert_eq!(types, vec!["text", "reasoning", "tool", "future-block"]);

    let unknown = &blocks[3];
    assert_eq!(unknown["payload"]["nested"], true);
    assert_eq!(unknown["extra"].as_array().map(Vec::len), Some(3));

    // 工具块：v2 用 id/name/state，映射层必须兼容。
    let tool = &blocks[2];
    assert_eq!(tool["id"], "call_inline_1");
    assert_eq!(tool["name"], "read");
    assert_eq!(tool["state"]["content"][0]["text"], "内联工具输出");
}

#[test]
fn empty_content_array_and_data_text_are_distinct_shapes() {
    let conn = f2_v2_content_3();

    let empty = message_data(&conn, "msg_inline_empty");
    assert_eq!(empty["content"].as_array().map(Vec::len), Some(0));

    let text_only = message_data(&conn, "msg_inline_text_only");
    assert!(
        text_only.get("content").is_none(),
        "data.text 消息不应伪造 content[]"
    );
    assert_eq!(text_only["text"], "用户内联文本");

    let compaction = message_data(&conn, "msg_inline_compaction");
    assert_eq!(compaction["text"], "合成压缩摘要");
}

#[test]
fn old_v2_without_session_part_still_has_inline_content() {
    let conn = f2_v2_content_3();
    assert!(!table_exists(&conn, "session_part"));
    assert!(!table_exists(&conn, "event"));
}

// ─── F3：session_part 排序 / 并存 / 回退 ────────────────────────────────

#[test]
fn session_part_order_follows_ordinal_even_when_rows_are_scrambled() {
    let conn = f3_v2_session_part_3();
    let rows = part_rows(&conn, "msg_ord");

    let ordinals: Vec<i64> = rows.iter().map(|(o, _, _)| *o).collect();
    assert_eq!(ordinals, vec![1, 3, 5], "ordinal 必须决定顺序，与插入顺序无关");

    let types: Vec<&str> = rows.iter().map(|(_, ty, _)| ty.as_str()).collect();
    assert_eq!(types, vec!["text", "reasoning", "tool"]);
    assert_eq!(rows[0].2["text"], "part 第一块");
    assert_eq!(rows[2].2["state"]["status"], "completed");
}

#[test]
fn session_part_ordinal_gaps_are_preserved() {
    let conn = f3_v2_session_part_3();
    let rows = part_rows(&conn, "msg_gap");

    let ordinals: Vec<i64> = rows.iter().map(|(o, _, _)| *o).collect();
    assert_eq!(ordinals, vec![10, 20], "空洞不得被重排或压缩");
    assert_eq!(rows[0].2["text"], "空洞前块");
    assert_eq!(rows[1].2["text"], "空洞后块");
}

#[test]
fn session_part_and_inline_content_coexist_for_same_message() {
    let conn = f3_v2_session_part_3();

    // 两源都存在；生产按消息级优先级取 session_part（content.rs 契约）。
    let inline = message_data(&conn, "msg_ord");
    assert_eq!(inline["content"].as_array().map(Vec::len), Some(2));
    let parts = part_rows(&conn, "msg_ord");
    assert_eq!(parts.len(), 3);
    assert_ne!(
        inline["content"][0]["text"], parts[0].2["text"],
        "夹具必须让两源内容不同，才能区分优先级"
    );
}

#[test]
fn empty_part_table_falls_back_to_inline() {
    let conn = f3_v2_session_part_3();

    assert!(part_rows(&conn, "msg_parts_empty_fallback").is_empty());
    let inline = message_data(&conn, "msg_parts_empty_fallback");
    assert_eq!(inline["content"][0]["text"], "空表回退正文");
}

#[test]
fn parts_only_message_has_no_inline_fallback() {
    let conn = f3_v2_session_part_3();
    let data = message_data(&conn, "msg_parts_only");

    assert!(
        data.get("content").is_none(),
        "仅 part 的消息不应有内联 content 兜底"
    );
    let parts = part_rows(&conn, "msg_parts_only");
    assert_eq!(parts.len(), 1);
    assert_eq!(parts[0].2["text"], "仅 part 正文");
}

#[test]
fn legacy_v2_has_neither_session_part_nor_event() {
    let conn = f3_old_v2_without_tables();
    assert!(!table_exists(&conn, "session_part"));
    assert!(!table_exists(&conn, "event"));
    assert!(!table_exists(&conn, "event_sequence"));
    assert_eq!(
        message_data(&conn, "msg_old_v2")["content"][0]["text"],
        "旧 v2 内联正文"
    );
}

// ─── F5：边界库回退 ─────────────────────────────────────────────────────

#[test]
fn empty_event_and_empty_parts_tables_yield_pure_inline_fallback() {
    let conn = f5_empty_event_and_parts();
    assert!(table_exists(&conn, "event"));
    assert!(table_exists(&conn, "session_part"));

    let event_rows: i64 = conn
        .query_row("SELECT COUNT(*) FROM event", [], |row| row.get(0))
        .expect("计数");
    let part_rows_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM session_part", [], |row| row.get(0))
        .expect("计数");
    assert_eq!(event_rows, 0);
    assert_eq!(part_rows_count, 0);

    let inline = message_data(&conn, "msg_edge_empty");
    assert_eq!(inline["content"][0]["text"], "边界回退正文");
}

#[test]
fn noise_event_from_other_aggregate_does_not_touch_this_session() {
    let conn = f5_empty_parts_with_noise_event();

    let total: i64 = conn
        .query_row("SELECT COUNT(*) FROM event", [], |row| row.get(0))
        .expect("计数");
    let for_session: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM event WHERE aggregate_id = 'ses_edge_noise'",
            [],
            |row| row.get(0),
        )
        .expect("计数");
    assert_eq!(total, 1);
    assert_eq!(for_session, 0, "其它 aggregate 的事件不得混入本会话");
}

#[test]
fn mixed_parent_child_wires_v2_and_legacy_sources_independently() {
    let conn = f5_mixed_parent_child();

    let children: Vec<String> = {
        let mut stmt = conn
            .prepare("SELECT id FROM session_v2 WHERE parent_id = 'ses_parent' ORDER BY id")
            .expect("v2 子会话查询准备");
        stmt.query_map([], |row| row.get::<_, String>(0))
            .expect("查询执行")
            .collect::<Result<_, _>>()
            .expect("行读取")
    };
    assert_eq!(children, vec!["ses_child_v2"]);

    let legacy_children: Vec<String> = {
        let mut stmt = conn
            .prepare("SELECT id FROM session WHERE parent_id = 'ses_parent' AND id NOT IN (SELECT id FROM session_v2)")
            .expect("legacy 子会话查询准备");
        stmt.query_map([], |row| row.get::<_, String>(0))
            .expect("查询执行")
            .collect::<Result<_, _>>()
            .expect("行读取")
    };
    assert_eq!(legacy_children, vec!["ses_child_legacy"]);

    // 两种方言各读各的表，互不覆盖。
    let v2_text: String = conn
        .query_row(
            "SELECT json_extract(data, '$.content[0].text') FROM session_message WHERE id = 'msg_child_v2'",
            [],
            |row| row.get(0),
        )
        .expect("v2 子消息正文");
    let legacy_text: String = conn
        .query_row(
            "SELECT json_extract(data, '$.text') FROM part WHERE id = 'prt_child_legacy'",
            [],
            |row| row.get(0),
        )
        .expect("legacy 子消息正文");
    assert_eq!(v2_text, "v2 子会话回答");
    assert_eq!(legacy_text, "legacy 子会话回答");
}

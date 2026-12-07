//! F1：v1 `part` 12 种类型的**数据契约**与排序/坏数据测试。
//!
//! 说明：本 crate 是 bin-only（无 `lib.rs`），集成测试无法直接调用
//! `commands::messages::parse_part_data`。因此这里锁定的是夹具必须提供的
//! 形状与 SQL 可见顺序；DTO 级字段断言由后端在 `commands/messages.rs`
//! 的 `#[cfg(test)]` 模块内补（见交付报告）。
//!
//! 覆盖设计 §7.2：
//! - 12 型齐全；
//! - v1 排序 `ORDER BY id`（夹具时间戳故意反向）；
//! - 双形状与缺失字段；
//! - 未知类型 / 非法 JSON 不阻塞整条消息。

mod support;

use serde_json::Value;
use support::fixtures::{f1_v1_part_12, T0};

fn part_json(conn: &rusqlite::Connection, id: &str) -> Value {
    let raw: String = conn
        .query_row("SELECT data FROM part WHERE id = ?1", [id], |row| row.get(0))
        .unwrap_or_else(|e| panic!("part {id} 必须存在：{e}"));
    serde_json::from_str(&raw).unwrap_or_else(|e| panic!("part {id} 必须是合法 JSON：{e}"))
}

#[test]
fn twelve_part_types_are_all_present() {
    let conn = f1_v1_part_12();
    let mut stmt = conn
        .prepare("SELECT id, json_extract(data, '$.type') FROM part WHERE message_id = 'msg_v1_12' ORDER BY id")
        .expect("查询准备");
    let rows: Vec<(String, String)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .expect("查询执行")
        .collect::<Result<_, _>>()
        .expect("行读取");

    let types: Vec<&str> = rows.iter().map(|(_, ty)| ty.as_str()).collect();
    assert_eq!(
        types,
        vec![
            "text",
            "reasoning",
            "tool",
            "file",
            "patch",
            "snapshot",
            "agent",
            "step-start",
            "step-finish",
            "subtask",
            "retry",
            "compaction",
        ],
        "12 种 Part 类型必须齐全且顺序确定"
    );
}

#[test]
fn v1_order_is_by_part_id_not_by_time() {
    let conn = f1_v1_part_12();
    let mut stmt = conn
        .prepare("SELECT id, time_created FROM part WHERE message_id = 'msg_v1_12' ORDER BY id")
        .expect("查询准备");
    let rows: Vec<(String, i64)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .expect("查询执行")
        .collect::<Result<_, _>>()
        .expect("行读取");

    let ids: Vec<&str> = rows.iter().map(|(id, _)| id.as_str()).collect();
    assert_eq!(
        ids,
        vec![
            "prt_v1_01_text",
            "prt_v1_02_reasoning",
            "prt_v1_03_tool",
            "prt_v1_04_file",
            "prt_v1_05_patch",
            "prt_v1_06_snapshot",
            "prt_v1_07_agent",
            "prt_v1_08_step_start",
            "prt_v1_09_step_finish",
            "prt_v1_10_subtask",
            "prt_v1_11_retry",
            "prt_v1_12_compaction",
        ],
        "v1 展示顺序必须只由 id 字典序决定"
    );

    // 夹具时间戳与 id 顺序相反：若生产误用 time_created 排序，会立刻暴露。
    let times: Vec<i64> = rows.iter().map(|(_, t)| *t).collect();
    let mut expected = times.clone();
    expected.sort_unstable_by(|a, b| b.cmp(a));
    assert_eq!(times, expected, "夹具时间戳必须是 id 顺序的逆序");
}

#[test]
fn text_reasoning_and_tool_contract_fields() {
    let conn = f1_v1_part_12();

    let text = part_json(&conn, "prt_v1_01_text");
    assert_eq!(text["text"], "合成正文一");
    assert_eq!(text["synthetic"], true);
    assert_eq!(text["metadata"]["origin"], "fixture");
    assert_eq!(text["time"]["start"], T0 + 10);

    let reasoning = part_json(&conn, "prt_v1_02_reasoning");
    assert_eq!(reasoning["text"], "合成推理过程");
    assert_eq!(reasoning["time"]["end"], T0 + 30);

    let tool = part_json(&conn, "prt_v1_03_tool");
    assert_eq!(tool["callID"], "call_fixture_1");
    assert_eq!(tool["tool"], "read");
    assert_eq!(tool["state"]["status"], "completed");
    assert_eq!(tool["state"]["output"], "合成工具输出");
    assert_eq!(tool["state"]["metadata"]["bytes"], 42);
}

#[test]
fn file_patch_snapshot_agent_contract_fields() {
    let conn = f1_v1_part_12();

    let file = part_json(&conn, "prt_v1_04_file");
    assert_eq!(file["mime"], "image/png");
    assert_eq!(file["filename"], "合成图.png");
    assert_eq!(file["source"]["type"], "file");

    let patch = part_json(&conn, "prt_v1_05_patch");
    assert_eq!(patch["hash"].as_str().map(str::len), Some(40));
    assert_eq!(patch["files"].as_array().map(Vec::len), Some(3));

    assert_eq!(part_json(&conn, "prt_v1_06_snapshot")["snapshot"], "snap_fixture_0001");

    let agent = part_json(&conn, "prt_v1_07_agent");
    assert_eq!(agent["name"], "ag-fixture");
    assert_eq!(agent["source"]["value"], "@ag-fixture");
}

#[test]
fn step_finish_subtask_retry_compaction_contract_fields() {
    let conn = f1_v1_part_12();

    let finish = part_json(&conn, "prt_v1_09_step_finish");
    assert_eq!(finish["reason"], "stop");
    assert_eq!(finish["tokens"]["cache"]["read"], 7);
    assert_eq!(finish["tokens"]["cache"]["write"], 3);

    let subtask = part_json(&conn, "prt_v1_10_subtask");
    assert_eq!(subtask["prompt"], "合成子任务提示");
    assert_eq!(subtask["agent"], "ag-sub");
    assert!(
        subtask["model"].is_object(),
        "subtask.model 必须是对象而不是字符串化 JSON"
    );
    assert_eq!(subtask["model"]["modelID"], "claude-sonnet-4-6");

    let retry = part_json(&conn, "prt_v1_11_retry");
    assert_eq!(retry["attempt"], 2);
    assert!(retry["error"].is_object());
    assert_eq!(retry["error"]["statusCode"], 429);

    assert_eq!(part_json(&conn, "prt_v1_12_compaction")["auto"], true);
}

#[test]
fn step_start_has_string_object_and_missing_variants() {
    let conn = f1_v1_part_12();

    let object = part_json(&conn, "prt_v1_08_step_start");
    assert!(object["snapshot"].is_object());
    assert_eq!(object["snapshot"]["step_name"], "规划");

    let string = part_json(&conn, "prt_v1_13_step_start_string");
    assert_eq!(string["snapshot"], "snap_string_abc");

    let missing = part_json(&conn, "prt_v1_14_step_start_missing");
    assert!(
        missing.get("snapshot").is_none(),
        "缺少 snapshot 的 step-start 必须保留该形状"
    );
}

#[test]
fn step_finish_flat_tokens_and_result_alias() {
    let conn = f1_v1_part_12();
    let flat = part_json(&conn, "prt_v1_15_step_finish_flat");

    assert!(flat.get("reason").is_none());
    assert_eq!(flat["result"], "tool-calls");
    assert_eq!(flat["tokens"]["cache_read"], 3);
    assert_eq!(flat["tokens"]["cache_write"], 4);
    assert!(
        flat["tokens"].get("cache").is_none(),
        "平铺 tokens 不得伪造嵌套 cache"
    );
}

#[test]
fn retry_error_string_and_missing_file_url_variants() {
    let conn = f1_v1_part_12();

    let retry = part_json(&conn, "prt_v1_16_retry_string");
    assert_eq!(retry["error"], "合成网络错误");

    let file = part_json(&conn, "prt_v1_17_file_no_url");
    assert_eq!(file["filename"], "合成无链接.pdf");
    assert!(file.get("url").is_none(), "无 url 的 file 必须能被识别");
    assert_eq!(file["source"]["type"], "resource");

    let patch = part_json(&conn, "prt_v1_18_patch_empty");
    assert_eq!(patch["files"].as_array().map(Vec::len), Some(0));
}

#[test]
fn compaction_has_three_states() {
    let conn = f1_v1_part_12();

    assert_eq!(part_json(&conn, "prt_v1_19_compaction_manual")["auto"], false);
    assert_eq!(part_json(&conn, "prt_v1_20_compaction_overflow")["overflow"], true);

    let bare = part_json(&conn, "prt_v1_21_compaction_bare");
    assert!(bare.get("auto").is_none());
    assert!(bare.get("overflow").is_none());
}

#[test]
fn tool_flat_shape_and_missing_state_are_representable() {
    let conn = f1_v1_part_12();

    let flat = part_json(&conn, "prt_v1_22_tool_flat");
    assert_eq!(flat["tool_name"], "bash");
    assert_eq!(flat["tool_output"], "ok");
    assert_eq!(flat["status"], "error");
    assert!(flat.get("state").is_none());

    let no_state = part_json(&conn, "prt_v1_26_tool_no_state");
    assert_eq!(no_state["tool"], "grep");
    assert!(
        no_state.get("state").is_none(),
        "缺少 state 时不得默认 completed（由生产映射决定降级）"
    );
}

#[test]
fn unknown_type_and_malformed_json_are_kept_for_passthrough() {
    let conn = f1_v1_part_12();

    let unknown = part_json(&conn, "prt_v1_24_unknown");
    assert_eq!(unknown["type"], "future-part");
    assert_eq!(unknown["payload"]["nested"], true);

    let raw: String = conn
        .query_row("SELECT data FROM part WHERE id = 'prt_v1_25_malformed'", [], |row| row.get(0))
        .expect("坏数据行必须存在");
    assert!(
        serde_json::from_str::<Value>(&raw).is_err(),
        "坏数据夹具必须是非法 JSON，用于验证解析不 panic"
    );

    // 坏数据行不能影响同消息的合法行读取。
    let good: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM part WHERE message_id = 'msg_v1_bad'",
            [],
            |row| row.get(0),
        )
        .expect("计数");
    assert_eq!(good, 2, "msg_v1_bad 必须有一条坏数据 + 一条合法工具行");
}

#[test]
fn empty_text_variant_is_present() {
    let conn = f1_v1_part_12();
    assert_eq!(part_json(&conn, "prt_v1_23_text_empty")["text"], "");
}

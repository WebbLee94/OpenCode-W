use serde_json::Value;

const SNAPSHOT: &str = include_str!("../../../test-data/upstream-schema/2026-12-07.json");

fn table_columns(snapshot: &Value, table: &str) -> Vec<String> {
    snapshot["tables"][table]
        .as_array()
        .unwrap_or_else(|| panic!("快照缺少表: {table}"))
        .iter()
        .map(|v| {
            v.as_str()
                .unwrap_or_else(|| panic!("表 {table} 的列名不是字符串: {v}"))
                .to_string()
        })
        .collect()
}

fn assert_has_columns(snapshot: &Value, table: &str, required: &[&str]) {
    let cols = table_columns(snapshot, table);
    for col in required {
        assert!(
            cols.iter().any(|c| c == col),
            "上游表 {table} 缺少必填列 {col}，当前列: {cols:?}"
        );
    }
}

#[test]
fn upstream_schema_snapshot_contains_required_columns() {
    let snapshot: Value = serde_json::from_str(SNAPSHOT).expect("快照 JSON 解析失败");
    assert_eq!(
        snapshot["version"].as_str(),
        Some("2026-12-07"),
        "快照版本不匹配"
    );

    assert_has_columns(
        &snapshot,
        "session_v2",
        &[
            "id",
            "project_id",
            "parent_id",
            "directory",
            "title",
            "model",
            "cost",
            "tokens_input",
            "tokens_output",
            "tokens_reasoning",
            "tokens_cache_read",
            "tokens_cache_write",
            "time_created",
            "time_updated",
            "time_archived",
            "time_busy",
            "time_idle",
            "idle_outcome",
        ],
    );

    assert_has_columns(
        &snapshot,
        "session_message",
        &["id", "session_id", "type", "seq", "time_created", "data"],
    );

    assert_has_columns(
        &snapshot,
        "session_part",
        &["message_id", "session_id", "ordinal", "type", "data"],
    );

    assert_has_columns(
        &snapshot,
        "event",
        &["aggregate_id", "seq", "type", "data"],
    );
}

//! 12 种 Part 的 **DTO 字段矩阵**：直接复用生产映射模块 `compat/part_shape.rs`。
//!
//! 背景：本 crate 是 bin-only（无 `lib.rs`），集成测试不能 `use opencode_w::...`。
//! 为了让映射层在 CI 里被真实执行，这里用 `#[path]` 把**生产源码**编进测试 crate，
//! 只对 `PartDTOOut` 提供一个测试替身（`support/part_dto.rs`）。替身字段与生产
//! 逐字段一致，生产一旦增删字段，`part_shape.rs` 的赋值会直接编译失败。
//!
//! 覆盖设计 §7.2：
//! - 12 型 × 全字段 DTO（v1 形状）；
//! - v2 内联 3 型（`id`/`name`/`state.content`）；
//! - event 载荷复用同一映射；
//! - 未知类型透传、双形状容错、compaction 消息映射。

mod support;

// 生产 DTO 类型（`models/dto.rs` 自包含，只依赖 serde）。
#[path = "../src/models/dto.rs"]
pub mod dto_real;
mod models {
    pub use crate::dto_real as dto;
}

// `PartDTOOut` 的测试替身（字段与生产一致）。
#[path = "support/part_dto.rs"]
pub mod part_dto;
mod commands {
    pub mod messages {
        pub use crate::part_dto::PartDTOOut;
    }
}

// 生产映射模块，原样编译。
#[path = "../src/compat/part_shape.rs"]
pub mod part_shape_real;
mod compat {
    pub use crate::part_shape_real as part_shape;
}

use serde_json::{json, Value};
use support::fixtures::{f1_v1_part_12, f2_v2_content_3, f4_v2_event_5};

use compat::part_shape::{compaction_message_part, map_part, PartMeta};
use commands::messages::PartDTOOut;

fn meta<'a>(id: &'a str, message_id: &'a str) -> PartMeta<'a> {
    PartMeta {
        id,
        message_id,
        session_id: "ses_fixture",
        data_size: 0,
    }
}

fn v1_part(conn: &rusqlite::Connection, id: &str) -> Value {
    let raw: String = conn
        .query_row("SELECT data FROM part WHERE id = ?1", [id], |row| row.get(0))
        .unwrap_or_else(|e| panic!("v1 part {id} 必须存在：{e}"));
    serde_json::from_str(&raw).unwrap_or_else(|e| panic!("v1 part {id} 必须合法：{e}"))
}

fn map_v1(conn: &rusqlite::Connection, id: &str) -> PartDTOOut {
    map_part(meta(id, "msg_v1_12"), &v1_part(conn, id))
}

// ─── v1：12 型全字段 ────────────────────────────────────────────────────

#[test]
fn text_and_reasoning_map_full_fields() {
    let conn = f1_v1_part_12();

    let text = map_v1(&conn, "prt_v1_01_text");
    assert_eq!(text.part_type, "text");
    assert_eq!(text.text.as_deref(), Some("合成正文一"));
    assert_eq!(text.summary.as_deref(), Some("合成正文一"));
    assert_eq!(text.synthetic, Some(true));
    assert_eq!(text.ignored, None);
    assert_eq!(
        text.metadata
            .as_ref()
            .and_then(|m| m.get("origin"))
            .and_then(Value::as_str),
        Some("fixture")
    );
    assert_eq!(text.time.as_ref().and_then(|t| t.start), Some(support::fixtures::T0 + 10));

    let reasoning = map_v1(&conn, "prt_v1_02_reasoning");
    assert_eq!(reasoning.part_type, "reasoning");
    assert_eq!(reasoning.text.as_deref(), Some("合成推理过程"));
    assert_eq!(reasoning.time.as_ref().and_then(|t| t.end), Some(support::fixtures::T0 + 30));

    // 空文本降级为 None，而不是空字符串。
    let empty = map_v1(&conn, "prt_v1_23_text_empty");
    assert_eq!(empty.text, None);
    assert_eq!(empty.summary, None);
}

#[test]
fn tool_maps_canonical_and_flat_shapes() {
    let conn = f1_v1_part_12();

    let tool = map_v1(&conn, "prt_v1_03_tool");
    assert_eq!(tool.part_type, "tool");
    assert_eq!(tool.tool_name.as_deref(), Some("read"));
    assert_eq!(tool.call_id.as_deref(), Some("call_fixture_1"));
    assert_eq!(tool.status.as_deref(), Some("completed"));
    assert_eq!(tool.tool_state.as_deref(), Some("completed"));
    assert_eq!(tool.output.as_deref(), Some("合成工具输出"));
    assert!(tool.input.as_deref().unwrap_or_default().contains("filePath"));
    assert_eq!(tool.title.as_deref(), Some("读取夹具"));
    assert!(tool.metadata.is_some());
    assert_eq!(tool.error, None);

    let flat = map_v1(&conn, "prt_v1_22_tool_flat");
    assert_eq!(flat.tool_name.as_deref(), Some("bash"));
    assert_eq!(flat.status.as_deref(), Some("error"));
    assert_eq!(flat.tool_state.as_deref(), Some("error"));
    assert_eq!(flat.output.as_deref(), Some("ok"));
    assert!(flat.input.as_deref().unwrap_or_default().contains("echo ok"));

    // 缺 state 不 panic；状态按 v1 默认 completed（与既有行为一致）。
    let no_state = map_v1(&conn, "prt_v1_26_tool_no_state");
    assert_eq!(no_state.tool_name.as_deref(), Some("grep"));
    assert_eq!(no_state.status.as_deref(), Some("completed"));
}

#[test]
fn file_patch_snapshot_agent_map_full_fields() {
    let conn = f1_v1_part_12();

    let file = map_v1(&conn, "prt_v1_04_file");
    assert_eq!(file.file_mime.as_deref(), Some("image/png"));
    assert_eq!(file.file_name.as_deref(), Some("合成图.png"));
    assert_eq!(file.file_url.as_deref(), Some("data:image/png;base64,AAAA"));
    assert_eq!(
        file.file_source
            .as_ref()
            .and_then(|s| s.get("type"))
            .and_then(Value::as_str),
        Some("file")
    );

    // 无 url：字段为 None，但 summary 仍可读（前端必须显示「无法预览」）。
    let no_url = map_v1(&conn, "prt_v1_17_file_no_url");
    assert_eq!(no_url.file_url, None);
    assert_eq!(no_url.file_name.as_deref(), Some("合成无链接.pdf"));
    assert!(no_url.summary.as_deref().unwrap_or_default().contains("合成无链接.pdf"));

    let patch = map_v1(&conn, "prt_v1_05_patch");
    assert_eq!(patch.patch_hash.as_deref().map(str::len), Some(40));
    assert_eq!(patch.patch_files.as_ref().map(Vec::len), Some(3));

    let empty_patch = map_v1(&conn, "prt_v1_18_patch_empty");
    assert_eq!(empty_patch.patch_files, None, "空 files 数组不产出 patchFiles");
    assert_eq!(empty_patch.patch_hash, None, "空 hash 不产出 patchHash");

    let snapshot = map_v1(&conn, "prt_v1_06_snapshot");
    assert_eq!(snapshot.snapshot_data.as_deref(), Some("snap_fixture_0001"));

    let agent = map_v1(&conn, "prt_v1_07_agent");
    assert_eq!(agent.agent_name.as_deref(), Some("ag-fixture"));
    assert_eq!(
        agent
            .agent_source
            .as_ref()
            .and_then(|s| s.get("value"))
            .and_then(Value::as_str),
        Some("@ag-fixture")
    );
}

#[test]
fn step_start_maps_string_object_and_missing_variants() {
    let conn = f1_v1_part_12();

    let object = map_v1(&conn, "prt_v1_08_step_start");
    assert_eq!(object.part_type, "step-start");
    assert_eq!(object.summary.as_deref(), Some("规划"));

    let string = map_v1(&conn, "prt_v1_13_step_start_string");
    assert_eq!(string.step_snapshot.as_deref(), Some("snap_string_abc"));
    assert!(string.summary.as_deref().unwrap_or_default().contains("snap_string_abc"));

    let missing = map_v1(&conn, "prt_v1_14_step_start_missing");
    assert_eq!(missing.step_snapshot, None);
    assert_eq!(missing.summary.as_deref(), Some("Step start"));
}

#[test]
fn step_finish_maps_nested_and_flat_tokens() {
    let conn = f1_v1_part_12();

    let nested = map_v1(&conn, "prt_v1_09_step_finish");
    assert_eq!(nested.reason.as_deref(), Some("stop"));
    assert_eq!(nested.status.as_deref(), Some("stop"));
    assert_eq!(nested.cost, Some(0.0123));
    let tokens = nested.tokens.as_ref().expect("嵌套 tokens");
    assert_eq!((tokens.input, tokens.output, tokens.reasoning), (100, 20, 5));
    assert_eq!((tokens.cache_read, tokens.cache_write), (7, 3));
    assert_eq!(tokens.total, None, "v1 的 total 保持 None（IPC 逐字段不变）");

    let flat = map_v1(&conn, "prt_v1_15_step_finish_flat");
    assert_eq!(flat.reason.as_deref(), Some("tool-calls"), "result 是 reason 的旧别名");
    let flat_tokens = flat.tokens.as_ref().expect("平铺 tokens");
    assert_eq!((flat_tokens.cache_read, flat_tokens.cache_write), (3, 4));
}

#[test]
fn subtask_retry_and_compaction_map_full_fields() {
    let conn = f1_v1_part_12();

    let subtask = map_v1(&conn, "prt_v1_10_subtask");
    assert_eq!(subtask.subtask_prompt.as_deref(), Some("合成子任务提示"));
    assert_eq!(subtask.subtask_description.as_deref(), Some("合成子任务"));
    assert_eq!(subtask.subtask_agent.as_deref(), Some("ag-sub"));
    assert_eq!(subtask.subtask_command.as_deref(), Some("task"));
    let model = subtask.subtask_model.as_ref().expect("model 对象");
    assert!(model.is_object(), "model 不能被字符串化");
    assert_eq!(model.get("modelID").and_then(Value::as_str), Some("claude-sonnet-4-6"));

    let retry = map_v1(&conn, "prt_v1_11_retry");
    assert_eq!(retry.retry_attempt, Some(2));
    assert_eq!(retry.retry_error.as_deref(), Some("合成限流"));
    assert_eq!(retry.retry_status_code, Some(429));
    assert_eq!(retry.retry_retryable, Some(true));

    let retry_string = map_v1(&conn, "prt_v1_16_retry_string");
    assert_eq!(retry_string.retry_error.as_deref(), Some("合成网络错误"));
    assert_eq!(retry_string.retry_status_code, None);

    assert_eq!(map_v1(&conn, "prt_v1_12_compaction").compaction_auto, Some(true));
    let manual = map_v1(&conn, "prt_v1_19_compaction_manual");
    assert_eq!(manual.compaction_auto, Some(false));
    assert_eq!(manual.summary.as_deref(), Some("手动压缩"));
    let overflow = map_v1(&conn, "prt_v1_20_compaction_overflow");
    assert_eq!(overflow.compaction_overflow, Some(true));
    assert_eq!(overflow.summary.as_deref(), Some("压缩（溢出）"));
    let bare = map_v1(&conn, "prt_v1_21_compaction_bare");
    assert_eq!(bare.compaction_auto, None);
    assert_eq!(bare.summary.as_deref(), Some("自动压缩"));
}

#[test]
fn unknown_type_is_passed_through_with_metadata() {
    let conn = f1_v1_part_12();
    let unknown = map_v1(&conn, "prt_v1_24_unknown");

    assert_eq!(unknown.part_type, "future-part");
    assert_eq!(unknown.summary.as_deref(), Some("[future-part]"));
    assert_eq!(
        unknown
            .metadata
            .as_ref()
            .and_then(|m| m.get("payload"))
            .and_then(|p| p.get("nested"))
            .and_then(Value::as_bool),
        Some(true)
    );
}

#[test]
fn all_twelve_types_map_with_stable_identity() {
    let conn = f1_v1_part_12();
    let mut stmt = conn
        .prepare("SELECT id, json_extract(data, '$.type') FROM part WHERE message_id = 'msg_v1_12' ORDER BY id")
        .expect("查询准备");
    let rows: Vec<(String, String)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .expect("查询执行")
        .collect::<Result<_, _>>()
        .expect("行读取");

    assert_eq!(rows.len(), 12);
    let mut seen = Vec::new();
    for (id, part_type) in rows {
        let dto = map_part(meta(&id, "msg_v1_12"), &v1_part(&conn, &id));
        assert_eq!(dto.id, id, "DTO id 必须保留来源行 id");
        assert_eq!(dto.message_id, "msg_v1_12");
        assert_eq!(dto.session_id, "ses_fixture");
        assert_eq!(dto.part_type, part_type, "未知字段不得改类型");
        assert!(
            dto.summary.is_some(),
            "{part_type} 必须有可展示摘要，避免空卡片"
        );
        seen.push(part_type);
    }
    assert_eq!(seen.len(), 12);
}

// ─── v2 内联与 event 载荷 ──────────────────────────────────────────────

#[test]
fn v2_inline_blocks_use_the_same_mapping() {
    let conn = f2_v2_content_3();
    let raw: String = conn
        .query_row(
            "SELECT data FROM session_message WHERE id = 'msg_inline_mixed'",
            [],
            |row| row.get(0),
        )
        .expect("内联消息");
    let data: Value = serde_json::from_str(&raw).expect("data JSON");
    let blocks = data["content"].as_array().expect("content 数组");

    let text = map_part(meta("msg_inline_mixed:000001", "msg_inline_mixed"), &blocks[0]);
    assert_eq!(text.part_type, "text");
    assert_eq!(text.text.as_deref(), Some("内联正文"));

    let reasoning = map_part(meta("msg_inline_mixed:000002", "msg_inline_mixed"), &blocks[1]);
    assert_eq!(reasoning.part_type, "reasoning");
    assert_eq!(
        reasoning.time.as_ref().and_then(|t| t.start),
        Some(support::fixtures::T0 + 10),
        "v2 的 created/completed 映射到 start/end"
    );

    let tool = map_part(meta("msg_inline_mixed:000003", "msg_inline_mixed"), &blocks[2]);
    assert_eq!(tool.tool_name.as_deref(), Some("read"));
    assert_eq!(tool.call_id.as_deref(), Some("call_inline_1"));
    assert_eq!(tool.output.as_deref(), Some("内联工具输出"));

    let unknown = map_part(meta("msg_inline_mixed:000004", "msg_inline_mixed"), &blocks[3]);
    assert_eq!(unknown.part_type, "future-block");
    assert!(unknown.metadata.is_some());
}

#[test]
fn event_payloads_reuse_the_same_mapping() {
    let conn = f4_v2_event_5();
    let mut stmt = conn
        .prepare(
            r#"SELECT json_extract(data, '$.part'), seq
               FROM event
               WHERE aggregate_id = 'ses_ev'
                 AND type = 'message.part.updated.1'
                 AND json_extract(data, '$.part.type') IN
                     ('step-start','step-finish','file','agent','compaction')
               ORDER BY seq"#,
        )
        .expect("event 查询准备");
    let parts: Vec<(Value, i64)> = stmt
        .query_map([], |row| {
            let raw: String = row.get(0)?;
            Ok((serde_json::from_str(&raw).unwrap_or(Value::Null), row.get(1)?))
        })
        .expect("查询执行")
        .collect::<Result<_, _>>()
        .expect("行读取");

    let final_of = |part_id: &str| -> Value {
        parts
            .iter()
            .filter(|(part, _)| part["id"].as_str() == Some(part_id))
            .max_by_key(|(_, seq)| *seq)
            .map(|(part, _)| part.clone())
            .unwrap_or_else(|| panic!("event part {part_id} 必须存在"))
    };

    let step = map_part(meta("prt_ev_s1", "msg_ev_inline"), &final_of("prt_ev_s1"));
    assert_eq!(step.part_type, "step-start");
    assert_eq!(step.step_snapshot.as_deref(), Some("snap_step_1"));

    let file = map_part(meta("prt_ev_file", "msg_ev_inline"), &final_of("prt_ev_file"));
    assert_eq!(file.file_name.as_deref(), Some("event最终图.png"));
    assert_eq!(file.file_url.as_deref(), Some("data:image/png;base64,DDDD"));

    let agent = map_part(meta("prt_ev_agent", "msg_ev_user"), &final_of("prt_ev_agent"));
    assert_eq!(agent.agent_name.as_deref(), Some("ag-event"));

    let finish = map_part(meta("prt_ev_fin", "msg_ev_inline"), &final_of("prt_ev_fin"));
    assert_eq!(finish.reason.as_deref(), Some("stop"));
    assert_eq!(
        finish.tokens.as_ref().map(|t| t.input),
        Some(10),
        "event step-finish 的最终 tokens"
    );

    let compaction = map_part(meta("prt_ev_comp", "msg_ev_user"), &final_of("prt_ev_comp"));
    assert_eq!(compaction.compaction_auto, Some(true));
}

#[test]
fn compaction_message_maps_reason_auto_and_summary() {
    let auto = compaction_message_part(
        meta("msg_comp:compaction", "msg_comp"),
        &json!({
            "reason": "auto",
            "status": "completed",
            "summary": "合成压缩摘要",
            "cost": 0.5,
            "tokens": {"input": 10, "output": 2},
            "time": {"created": 100}
        }),
    );
    assert_eq!(auto.part_type, "compaction");
    assert_eq!(auto.compaction_auto, Some(true));
    assert_eq!(auto.status.as_deref(), Some("completed"));
    assert_eq!(auto.summary.as_deref(), Some("合成压缩摘要"));
    assert_eq!(auto.cost, Some(0.5));
    assert_eq!(auto.tokens.as_ref().map(|t| t.input), Some(10));

    let manual = compaction_message_part(
        meta("msg_comp2:compaction", "msg_comp2"),
        &json!({"reason": "manual"}),
    );
    assert_eq!(manual.compaction_auto, Some(false));
    assert_eq!(manual.summary.as_deref(), Some("手动压缩"));

    let unknown = compaction_message_part(meta("msg_comp3:compaction", "msg_comp3"), &json!({}));
    assert_eq!(unknown.compaction_auto, None, "原因未记录时保持三态的 None");
    assert_eq!(unknown.summary.as_deref(), Some("自动压缩"));
}

//! F1–F5 合成夹具：12 种 Part 的 v1/v2 形状、排序、去重与回退场景。
//!
//! 仅使用合成的 schema 与合成文本，不读取真实用户库，也不写入仓库数据。
//! 由 `src-tauri/tests/*.rs` 通过 `mod support;` 共享。
//!
//! 约定：
//! - 所有 id / 文本 / 路径都是 `fixture` / `合成` 前缀，便于断言与审查；
//! - 时间戳固定（`T0`），不依赖当前时钟，保证可重复；
//! - F1 的 `time_created` 故意与 id 顺序相反，用来证明 v1 排序只看 `id`。

use rusqlite::Connection;
use serde_json::{json, Value};

use super::schema::{EVENT_DDL, SESSION_PART_DDL, V1_DDL, V2_DDL};

/// 固定基准时间（2026-06-01T00:00:00Z，毫秒）。
pub const T0: i64 = 1_780_272_000_000;

// ─── 连接与基础插入 ───────────────────────────────────────────────────────

pub fn conn_v1() -> Connection {
    let conn = Connection::open_in_memory().expect("内存 v1 库可打开");
    conn.execute_batch(V1_DDL).expect("v1 DDL 应用");
    conn
}

pub fn conn_v2() -> Connection {
    let conn = Connection::open_in_memory().expect("内存 v2 库可打开");
    conn.execute_batch(V2_DDL).expect("v2 DDL 应用");
    conn
}

pub fn conn_v2_with_parts() -> Connection {
    let conn = conn_v2();
    conn.execute_batch(SESSION_PART_DDL).expect("session_part DDL 应用");
    conn
}

pub fn conn_v2_with_event() -> Connection {
    let conn = conn_v2_with_parts();
    conn.execute_batch(EVENT_DDL).expect("event DDL 应用");
    conn
}

pub fn insert_legacy_session(conn: &Connection, id: &str, parent_id: Option<&str>) {
    conn.execute(
        "INSERT INTO session (id, project_id, parent_id, slug, directory, title, version, time_created, time_updated)
         VALUES (?1, 'proj_fixture', ?2, ?3, '/tmp/fixture-project', ?4, '1.3.5', ?5, ?5)",
        rusqlite::params![id, parent_id, format!("slug-{id}"), format!("title-{id}"), T0],
    )
    .expect("legacy session 插入");
}

pub fn insert_legacy_message(conn: &Connection, id: &str, session_id: &str, time_created: i64, role: &str) {
    conn.execute(
        "INSERT INTO message (id, session_id, time_created, time_updated, data)
         VALUES (?1, ?2, ?3, ?3, ?4)",
        rusqlite::params![id, session_id, time_created, json!({ "role": role }).to_string()],
    )
    .expect("legacy message 插入");
}

pub fn insert_legacy_part(
    conn: &Connection,
    id: &str,
    message_id: &str,
    session_id: &str,
    time_created: i64,
    data: &Value,
) {
    insert_legacy_part_raw(conn, id, message_id, session_id, time_created, &data.to_string());
}

/// 插入原始 JSON 文本（用于 malformed / 非法 JSON 夹具）。
pub fn insert_legacy_part_raw(
    conn: &Connection,
    id: &str,
    message_id: &str,
    session_id: &str,
    time_created: i64,
    data: &str,
) {
    conn.execute(
        "INSERT INTO part (id, message_id, session_id, time_created, time_updated, data)
         VALUES (?1, ?2, ?3, ?4, ?4, ?5)",
        rusqlite::params![id, message_id, session_id, time_created, data],
    )
    .expect("legacy part 插入");
}

pub fn insert_v2_session(conn: &Connection, id: &str, parent_id: Option<&str>, title: Option<&str>) {
    conn.execute(
        "INSERT INTO session_v2 (id, project_id, parent_id, slug, directory, title, version, time_created, time_updated)
         VALUES (?1, 'proj_fixture', ?2, ?3, '/tmp/fixture-project', ?4, '2.1.2', ?5, ?5)",
        rusqlite::params![id, parent_id, format!("slug-{id}"), title, T0],
    )
    .expect("v2 session 插入");
}

pub fn insert_v2_message(
    conn: &Connection,
    id: &str,
    session_id: &str,
    kind: &str,
    seq: i64,
    time_created: i64,
    data: &Value,
) {
    conn.execute(
        "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6)",
        rusqlite::params![id, session_id, kind, seq, time_created, data.to_string()],
    )
    .expect("v2 message 插入");
}

pub fn insert_session_part(
    conn: &Connection,
    message_id: &str,
    session_id: &str,
    ordinal: i64,
    part_type: &str,
    call_id: Option<&str>,
    data: &Value,
) {
    conn.execute(
        "INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7)",
        rusqlite::params![message_id, session_id, ordinal, part_type, call_id, T0, data.to_string()],
    )
    .expect("session_part 插入");
}

pub fn insert_event_sequence(conn: &Connection, aggregate_id: &str, seq: i64) {
    conn.execute(
        "INSERT INTO event_sequence (aggregate_id, seq) VALUES (?1, ?2)",
        rusqlite::params![aggregate_id, seq],
    )
    .expect("event_sequence 插入");
}

pub fn insert_event(
    conn: &Connection,
    id: &str,
    aggregate_id: &str,
    seq: i64,
    event_type: &str,
    data: &Value,
) {
    conn.execute(
        "INSERT INTO event (id, aggregate_id, seq, type, data, created)
         VALUES (?1, ?2, ?3, ?4, ?5, 0)",
        rusqlite::params![id, aggregate_id, seq, event_type, data.to_string()],
    )
    .expect("event 插入");
}

// ─── F1：v1 `part` 12 型 + 形状变体 + 坏数据 ─────────────────────────────

/// F1 `v1-part-12.db` 等价夹具。
///
/// - `msg_v1_12`：12 种类型各一行，`id` 升序即预期展示顺序；
///   `time_created` 反向赋值，证明 v1 排序用 `ORDER BY id` 而非时间。
/// - `msg_v1_shapes`：双形状与缺失字段变体。
/// - `msg_v1_bad`：非法 JSON / 未知类型，生产解析必须不 panic。
pub fn f1_v1_part_12() -> Connection {
    let conn = conn_v1();
    insert_legacy_session(&conn, "ses_v1_parts", None);
    insert_legacy_message(&conn, "msg_v1_12", "ses_v1_parts", T0, "assistant");
    insert_legacy_message(&conn, "msg_v1_shapes", "ses_v1_parts", T0 + 1, "user");
    insert_legacy_message(&conn, "msg_v1_bad", "ses_v1_parts", T0 + 2, "assistant");

    // 12 型：故意乱序插入 + 反向时间，断言只看 id。
    let twelve: Vec<(&str, i64, Value)> = vec![
        ("prt_v1_01_text", 1200, json!({
            "type": "text",
            "text": "合成正文一",
            "synthetic": true,
            "time": {"start": T0 + 10, "end": T0 + 20},
            "metadata": {"origin": "fixture"}
        })),
        ("prt_v1_02_reasoning", 1100, json!({
            "type": "reasoning",
            "text": "合成推理过程",
            "time": {"start": T0 + 20, "end": T0 + 30}
        })),
        ("prt_v1_03_tool", 1000, json!({
            "type": "tool",
            "callID": "call_fixture_1",
            "tool": "read",
            "state": {
                "status": "completed",
                "input": {"filePath": "/tmp/fixture.rs"},
                "output": "合成工具输出",
                "title": "读取夹具",
                "time": {"start": T0 + 30, "end": T0 + 40},
                "metadata": {"bytes": 42}
            }
        })),
        ("prt_v1_04_file", 900, json!({
            "type": "file",
            "mime": "image/png",
            "filename": "合成图.png",
            "url": "data:image/png;base64,AAAA",
            "source": {"type": "file", "path": "/tmp/fixture.png"}
        })),
        ("prt_v1_05_patch", 800, json!({
            "type": "patch",
            "hash": "0123456789abcdef0123456789abcdef01234567",
            "files": ["/tmp/a.rs", "/tmp/b.rs", "/tmp/c.rs"]
        })),
        ("prt_v1_06_snapshot", 700, json!({
            "type": "snapshot",
            "snapshot": "snap_fixture_0001"
        })),
        ("prt_v1_07_agent", 600, json!({
            "type": "agent",
            "name": "ag-fixture",
            "source": {"value": "@ag-fixture", "start": 0, "end": 11}
        })),
        ("prt_v1_08_step_start", 500, json!({
            "type": "step-start",
            "snapshot": {"step_name": "规划", "step_id": 7}
        })),
        ("prt_v1_09_step_finish", 400, json!({
            "type": "step-finish",
            "reason": "stop",
            "cost": 0.0123,
            "tokens": {"input": 100, "output": 20, "reasoning": 5, "cache": {"read": 7, "write": 3}}
        })),
        ("prt_v1_10_subtask", 300, json!({
            "type": "subtask",
            "prompt": "合成子任务提示",
            "description": "合成子任务",
            "agent": "ag-sub",
            "model": {"providerID": "anthropic", "modelID": "claude-sonnet-4-6"},
            "command": "task"
        })),
        ("prt_v1_11_retry", 200, json!({
            "type": "retry",
            "attempt": 2,
            "error": {"message": "合成限流", "statusCode": 429, "isRetryable": true},
            "time": {"created": T0 + 50}
        })),
        ("prt_v1_12_compaction", 100, json!({
            "type": "compaction",
            "auto": true,
            "tail_start_id": "msg_v1_00"
        })),
    ];

    // 逆序插入，任何依赖插入顺序的实现都会暴露问题。
    for (id, time_created, data) in twelve.iter().rev() {
        insert_legacy_part(&conn, id, "msg_v1_12", "ses_v1_parts", *time_created, data);
    }

    // 形状变体：step-start 字符串 / 缺失、step-finish 平铺 tokens、
    // retry 字符串 error、file 无 url、patch 空数组、compaction 三态。
    let shapes: Vec<(&str, Value)> = vec![
        ("prt_v1_13_step_start_string", json!({"type": "step-start", "snapshot": "snap_string_abc"})),
        ("prt_v1_14_step_start_missing", json!({"type": "step-start"})),
        ("prt_v1_15_step_finish_flat", json!({
            "type": "step-finish",
            "result": "tool-calls",
            "tokens": {"input": 1, "output": 2, "cache_read": 3, "cache_write": 4}
        })),
        ("prt_v1_16_retry_string", json!({"type": "retry", "attempt": 1, "error": "合成网络错误"})),
        ("prt_v1_17_file_no_url", json!({
            "type": "file",
            "mime": "application/pdf",
            "filename": "合成无链接.pdf",
            "source": {"type": "resource", "clientName": "fixture", "uri": "file:///tmp/x.pdf"}
        })),
        ("prt_v1_18_patch_empty", json!({"type": "patch", "hash": "", "files": []})),
        ("prt_v1_19_compaction_manual", json!({"type": "compaction", "auto": false})),
        ("prt_v1_20_compaction_overflow", json!({"type": "compaction", "overflow": true})),
        ("prt_v1_21_compaction_bare", json!({"type": "compaction"})),
        ("prt_v1_22_tool_flat", json!({
            "type": "tool",
            "tool_name": "bash",
            "tool_input": {"command": "echo ok"},
            "tool_output": "ok",
            "status": "error"
        })),
        ("prt_v1_23_text_empty", json!({"type": "text", "text": ""})),
        ("prt_v1_24_unknown", json!({"type": "future-part", "payload": {"nested": true}})),
    ];
    for (id, data) in &shapes {
        insert_legacy_part(&conn, id, "msg_v1_shapes", "ses_v1_parts", T0, data);
    }

    // 坏数据：非法 JSON 必须被跳过而不是让整条消息失败。
    insert_legacy_part_raw(
        &conn,
        "prt_v1_25_malformed",
        "msg_v1_bad",
        "ses_v1_parts",
        T0,
        r#"{"type":"text","text": 合成未闭合"#,
    );
    // 工具无 state：不得 panic，也不得默认 completed（形状契约）。
    insert_legacy_part(
        &conn,
        "prt_v1_26_tool_no_state",
        "msg_v1_bad",
        "ses_v1_parts",
        T0,
        &json!({"type": "tool", "callID": "call_ev_missing_state", "tool": "grep"}),
    );

    conn
}

// ─── F2：v2 内联 3 型 + 未知类型 + 空数组 + data.text ─────────────────────

/// F2 `v2-content-3.db` 等价夹具（无 `session_part`）。
pub fn f2_v2_content_3() -> Connection {
    let conn = conn_v2();
    insert_v2_session(&conn, "ses_v2_inline", None, Some("内联内容夹具"));

    insert_v2_message(
        &conn,
        "msg_inline_mixed",
        "ses_v2_inline",
        "assistant",
        0,
        T0,
        &json!({
            "content": [
                {"type": "text", "text": "内联正文"},
                {"type": "reasoning", "text": "内联推理", "time": {"created": T0 + 10, "completed": T0 + 20}},
                {
                    "type": "tool",
                    "id": "call_inline_1",
                    "name": "read",
                    "state": {
                        "status": "completed",
                        "input": {"filePath": "/tmp/inline.rs"},
                        "content": [{"type": "text", "text": "内联工具输出"}]
                    }
                },
                {"type": "future-block", "payload": {"nested": true}, "extra": [1, 2, 3]}
            ],
            "finish": "stop"
        }),
    );

    insert_v2_message(
        &conn,
        "msg_inline_empty",
        "ses_v2_inline",
        "assistant",
        1,
        T0 + 1,
        &json!({"content": [], "time": {"created": T0 + 1}}),
    );

    insert_v2_message(
        &conn,
        "msg_inline_text_only",
        "ses_v2_inline",
        "user",
        2,
        T0 + 2,
        &json!({"text": "用户内联文本", "time": {"created": T0 + 2}}),
    );

    insert_v2_message(
        &conn,
        "msg_inline_compaction",
        "ses_v2_inline",
        "compaction",
        3,
        T0 + 3,
        &json!({"text": "合成压缩摘要", "time": {"created": T0 + 3}}),
    );

    conn
}

// ─── F3：session_part ordinal 乱序/空洞 + 与内联并存 + 空表回退 ───────────

/// F3 `v2-session-part-3.db` 等价夹具（含 `session_part`）。
pub fn f3_v2_session_part_3() -> Connection {
    let conn = conn_v2_with_parts();
    insert_v2_session(&conn, "ses_v2_parts", None, Some("session_part 夹具"));

    // 乱序 + 空洞：插入顺序 5/1/3，ordinal 1/3/5。
    insert_v2_message(
        &conn,
        "msg_ord",
        "ses_v2_parts",
        "assistant",
        0,
        T0,
        &json!({"content": [
            {"type": "text", "text": "旧内联正文"},
            {"type": "reasoning", "text": "旧内联推理"}
        ]}),
    );
    insert_session_part(&conn, "msg_ord", "ses_v2_parts", 5, "tool", Some("call_ord_1"),
        &json!({"type": "tool", "name": "read", "state": {"status": "completed"}}));
    insert_session_part(&conn, "msg_ord", "ses_v2_parts", 1, "text", None,
        &json!({"type": "text", "text": "part 第一块"}));
    insert_session_part(&conn, "msg_ord", "ses_v2_parts", 3, "reasoning", None,
        &json!({"type": "reasoning", "text": "part 第三块"}));

    // 空洞：只有 ordinal 10 / 20，显示顺序仍按 ordinal。
    insert_v2_message(
        &conn,
        "msg_gap",
        "ses_v2_parts",
        "assistant",
        1,
        T0 + 1,
        &json!({"content": []}),
    );
    insert_session_part(&conn, "msg_gap", "ses_v2_parts", 20, "reasoning", None,
        &json!({"type": "reasoning", "text": "空洞后块"}));
    insert_session_part(&conn, "msg_gap", "ses_v2_parts", 10, "text", None,
        &json!({"type": "text", "text": "空洞前块"}));

    // 空表回退：无 part 行、有内联 content。
    insert_v2_message(
        &conn,
        "msg_parts_empty_fallback",
        "ses_v2_parts",
        "assistant",
        2,
        T0 + 2,
        &json!({"content": [{"type": "text", "text": "空表回退正文"}]}),
    );

    // 仅 part、无内联。
    insert_v2_message(
        &conn,
        "msg_parts_only",
        "ses_v2_parts",
        "assistant",
        3,
        T0 + 3,
        &json!({}),
    );
    insert_session_part(&conn, "msg_parts_only", "ses_v2_parts", 1, "text", None,
        &json!({"type": "text", "text": "仅 part 正文"}));

    conn
}

/// 旧 v2 库：没有 `session_part` / `event` 两表。
pub fn f3_old_v2_without_tables() -> Connection {
    let conn = conn_v2();
    insert_v2_session(&conn, "ses_old_v2", None, Some("旧 v2 夹具"));
    insert_v2_message(
        &conn,
        "msg_old_v2",
        "ses_old_v2",
        "assistant",
        0,
        T0,
        &json!({"content": [{"type": "text", "text": "旧 v2 内联正文"}]}),
    );
    conn
}

// ─── F4：event + event_sequence + 双索引 + 5 种补充类型 ────────────────────

/// F4 `v2-event-5.db` 等价夹具。
///
/// 覆盖：
/// - 同一 `part.id` 多次更新（streaming）：tool 3 版、step-finish 2 版，
///   最终态取 `max(seq)`、位置取 `min(seq)`；
/// - 5 种补充类型：step-start / step-finish / file / agent / compaction；
/// - 干扰事件：`message.part.updated.0`、`session.updated`、其它 aggregate；
/// - 已删除消息：event 有行但 `session_message` 无该 id；
/// - 与内联对齐（3 个非补丁块 ↔ 3 条 event 非补丁行）与不对齐（1 ↔ 2）；
/// - 合成 step-finish 去重：`msg_ev_nofinish` 无 event step-finish。
pub fn f4_v2_event_5() -> Connection {
    let conn = conn_v2_with_event();
    insert_v2_session(&conn, "ses_ev", None, Some("event 夹具"));
    insert_event_sequence(&conn, "ses_ev", 100);
    insert_event_sequence(&conn, "ses_other", 10);

    // 消息：user + 3 条 assistant（内联对齐 / part 不对齐 / 无 event step-finish）。
    insert_v2_message(&conn, "msg_ev_user", "ses_ev", "user", 0, T0,
        &json!({"text": "合成提问", "time": {"created": T0}}));

    insert_v2_message(&conn, "msg_ev_inline", "ses_ev", "assistant", 1, T0 + 1,
        &json!({"content": [
            {"type": "text", "text": "内联正文一"},
            {"type": "reasoning", "text": "内联推理一"},
            {"type": "tool", "id": "call_ev_inline", "name": "read",
             "state": {"status": "completed", "input": {"filePath": "/tmp/ev.rs"},
                       "content": [{"type": "text", "text": "内联工具输出"}]}}
        ], "finish": "stop", "cost": 0.01,
        "tokens": {"input": 10, "output": 2, "reasoning": 1, "cache": {"read": 0, "write": 0}}}));

    insert_v2_message(&conn, "msg_ev_parts", "ses_ev", "assistant", 2, T0 + 2,
        &json!({"content": [], "finish": "stop"}));
    insert_session_part(&conn, "msg_ev_parts", "ses_ev", 1, "text", None,
        &json!({"type": "text", "text": "part 正文甲"}));
    insert_session_part(&conn, "msg_ev_parts", "ses_ev", 2, "reasoning", None,
        &json!({"type": "reasoning", "text": "part 推理乙"}));

    insert_v2_message(&conn, "msg_ev_nofinish", "ses_ev", "assistant", 3, T0 + 3,
        &json!({"content": [], "finish": "stop", "cost": 0.002,
                "tokens": {"input": 5, "output": 1}}));
    insert_session_part(&conn, "msg_ev_nofinish", "ses_ev", 1, "text", None,
        &json!({"type": "text", "text": "无 event 收尾正文"}));

    let ev = |part: Value, time: i64| json!({"sessionID": "ses_ev", "part": part, "time": time});
    let t = |offset: i64| T0 + offset;

    // 1. step-start（对齐块之一，位置 = min(seq)=1）。
    insert_event(&conn, "ev_001", "ses_ev", 1, "message.part.updated.1", &ev(
        json!({"id": "prt_ev_s1", "messageID": "msg_ev_inline", "type": "step-start", "snapshot": "snap_step_1"}),
        t(1),
    ));
    // 2-4. 与内联 content 对齐的 3 条非补丁行（生产不读其载荷，只用于位置对齐）。
    insert_event(&conn, "ev_002", "ses_ev", 2, "message.part.updated.1", &ev(
        json!({"id": "prt_ev_align_text", "messageID": "msg_ev_inline", "type": "text", "text": "event 文本不应进入"}),
        t(2),
    ));
    insert_event(&conn, "ev_003", "ses_ev", 3, "message.part.updated.1", &ev(
        json!({"id": "prt_ev_align_reasoning", "messageID": "msg_ev_inline", "type": "reasoning", "text": "event 推理不应进入"}),
        t(3),
    ));
    // 4. tool（与内联对齐的非补丁行；生产不读其载荷）。
    insert_event(&conn, "ev_004", "ses_ev", 4, "message.part.updated.1", &ev(
        json!({"id": "prt_ev_tool", "messageID": "msg_ev_inline", "type": "tool", "name": "read",
               "state": {"status": "completed", "input": {"filePath": "/tmp/ev.rs"},
                         "content": [{"type": "text", "text": "对齐工具输出"}]}}),
        t(4),
    ));
    // 5-6. file 首版（url 稍后会被更高 seq 覆盖）。
    insert_event(&conn, "ev_005", "ses_ev", 5, "message.part.updated.1", &ev(
        json!({"id": "prt_ev_file", "messageID": "msg_ev_inline", "type": "file",
               "mime": "image/png", "filename": "event合成图.png", "url": "data:image/png;base64,BBBB"}),
        t(5),
    ));
    // 7. agent（user 消息）。
    insert_event(&conn, "ev_007", "ses_ev", 7, "message.part.updated.1", &ev(
        json!({"id": "prt_ev_agent", "messageID": "msg_ev_user", "type": "agent",
               "name": "ag-event", "source": {"value": "@ag-event", "start": 0, "end": 9}}),
        t(7),
    ));
    // 8. compaction（user 消息）。
    insert_event(&conn, "ev_008", "ses_ev", 8, "message.part.updated.1", &ev(
        json!({"id": "prt_ev_comp", "messageID": "msg_ev_user", "type": "compaction", "auto": true}),
        t(8),
    ));
    // 9-10. step-finish 2 版：最终态取 seq=10 的 tokens。
    insert_event(&conn, "ev_009", "ses_ev", 9, "message.part.updated.1", &ev(
        json!({"id": "prt_ev_fin", "messageID": "msg_ev_inline", "type": "step-finish", "reason": "stop"}),
        t(9),
    ));
    insert_event(&conn, "ev_010", "ses_ev", 10, "message.part.updated.1", &ev(
        json!({"id": "prt_ev_fin", "messageID": "msg_ev_inline", "type": "step-finish", "reason": "stop",
               "cost": 0.01, "tokens": {"input": 10, "output": 2, "reasoning": 1,
                                         "cache": {"read": 0, "write": 0}}}),
        t(10),
    ));
    // 11-12. 不对齐消息：2 个内容块，但只有 1 条 event 非补丁行 + 1 个 step-start。
    insert_event(&conn, "ev_011", "ses_ev", 11, "message.part.updated.1", &ev(
        json!({"id": "prt_ev_parts_step", "messageID": "msg_ev_parts", "type": "step-start"}),
        t(11),
    ));
    insert_event(&conn, "ev_012", "ses_ev", 12, "message.part.updated.1", &ev(
        json!({"id": "prt_ev_parts_text", "messageID": "msg_ev_parts", "type": "text", "text": "event 对齐占位"}),
        t(12),
    ));
    // 13. 无 event step-finish 的消息：1 个内容块 ↔ 1 条非补丁行（对齐）。
    insert_event(&conn, "ev_013", "ses_ev", 13, "message.part.updated.1", &ev(
        json!({"id": "prt_ev_nf_text", "messageID": "msg_ev_nofinish", "type": "text", "text": "event 占位"}),
        t(13),
    ));
    // 14. 干扰：旧版事件类型。
    insert_event(&conn, "ev_014", "ses_ev", 14, "message.part.updated.0", &ev(
        json!({"id": "prt_ev_wrong_version", "messageID": "msg_ev_inline", "type": "step-start"}),
        t(14),
    ));
    // 15. 干扰：非 part 事件。
    insert_event(&conn, "ev_015", "ses_ev", 15, "session.updated", &json!({"sessionID": "ses_ev", "time": t(15)}));
    // 16. 已删除消息：session_message 无 msg_ev_deleted。
    insert_event(&conn, "ev_016", "ses_ev", 16, "message.part.updated.1", &ev(
        json!({"id": "prt_ev_deleted", "messageID": "msg_ev_deleted", "type": "step-start"}),
        t(16),
    ));
    // 17. 其它 aggregate：不得进入 ses_ev 的结果。
    insert_event(&conn, "ev_017", "ses_other", 1, "message.part.updated.1",
        &json!({"sessionID": "ses_other", "part": {"id": "prt_other", "messageID": "msg_other", "type": "step-start"}, "time": t(17)}));
    // 18-19. file 第 2、3 版（streaming）：最终内容取 max(seq)=19。
    insert_event(&conn, "ev_018", "ses_ev", 18, "message.part.updated.1", &ev(
        json!({"id": "prt_ev_file", "messageID": "msg_ev_inline", "type": "file",
               "mime": "image/png", "filename": "event中间图.png", "url": "data:image/png;base64,CCCC"}),
        t(18),
    ));
    insert_event(&conn, "ev_019", "ses_ev", 19, "message.part.updated.1", &ev(
        json!({"id": "prt_ev_file", "messageID": "msg_ev_inline", "type": "file",
               "mime": "image/png", "filename": "event最终图.png", "url": "data:image/png;base64,DDDD"}),
        t(19),
    ));

    conn
}

// ─── F5：边界库 ─────────────────────────────────────────────────────────

/// F5-a：`event` / `session_part` 两表存在但为空。
pub fn f5_empty_event_and_parts() -> Connection {
    let conn = conn_v2_with_event();
    insert_v2_session(&conn, "ses_edge_empty", None, Some("空 event/parts"));
    insert_v2_message(&conn, "msg_edge_empty", "ses_edge_empty", "assistant", 0, T0,
        &json!({"content": [{"type": "text", "text": "边界回退正文"}]}));
    conn
}

/// F5-b：`session_part` 空表、`event` 有无关行（其它 aggregate）。
pub fn f5_empty_parts_with_noise_event() -> Connection {
    let conn = conn_v2_with_event();
    insert_v2_session(&conn, "ses_edge_noise", None, Some("空 parts + 噪音 event"));
    insert_v2_message(&conn, "msg_edge_noise", "ses_edge_noise", "assistant", 0, T0,
        &json!({"content": [{"type": "text", "text": "噪音回退正文"}]}));
    insert_event_sequence(&conn, "ses_unrelated", 1);
    insert_event(&conn, "ev_noise", "ses_unrelated", 1, "message.part.updated.1",
        &json!({"sessionID": "ses_unrelated", "part": {"id": "prt_noise", "messageID": "msg_noise", "type": "step-start"}, "time": T0}));
    conn
}

/// F5-c：旧 v2（无 `session_part` / `event` 两表）。
pub fn f5_old_v2() -> Connection {
    f3_old_v2_without_tables()
}

/// F5-d：混合父子会话（v2 父 + v2 子 + legacy-only 子）。
pub fn f5_mixed_parent_child() -> Connection {
    let conn = conn_v2_with_event();
    conn.execute_batch(V1_DDL).expect("混合库 v1 DDL 应用");

    insert_v2_session(&conn, "ses_parent", None, Some("父会话"));
    insert_v2_session(&conn, "ses_child_v2", Some("ses_parent"), Some("v2 子会话"));
    insert_legacy_session(&conn, "ses_child_legacy", Some("ses_parent"));

    insert_v2_message(&conn, "msg_parent", "ses_parent", "user", 0, T0,
        &json!({"text": "父会话提问"}));
    insert_v2_message(&conn, "msg_child_v2", "ses_child_v2", "assistant", 0, T0 + 1,
        &json!({"content": [{"type": "text", "text": "v2 子会话回答"}]}));
    insert_legacy_message(&conn, "msg_child_legacy", "ses_child_legacy", T0 + 2, "assistant");
    insert_legacy_part(&conn, "prt_child_legacy", "msg_child_legacy", "ses_child_legacy", T0 + 2,
        &json!({"type": "text", "text": "legacy 子会话回答"}));

    conn
}

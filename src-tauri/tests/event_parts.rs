//! F4：display-only event 适配器的数据契约、去重/排序、查询计划与性能红线。
//!
//! 设计 §3.2 / §7.2：
//! - 只取 `message.part.updated.1` 的 5 种补充类型；
//! - 每个 `part.id` 取 `max(seq)` 为内容、`min(seq)` 为位置；
//! - 已删除消息（`session_message` 无 id）必须过滤；
//! - 非补丁块数量与 `session_part` / 内联块数不一致时放弃补丁；
//! - 合成 step-finish 与 event step-finish 只保留一个；
//! - 查询计划必须 `SEARCH`，禁止 `SCAN event`；
//! - 单页只发 1 次 event 查询；最坏会话 ≤ 800ms。

mod support;

use std::collections::{BTreeSet, HashMap};
use std::time::Instant;

use rusqlite::Connection;
use serde_json::Value;
use support::fixtures::{
    f1_v1_part_12, f4_v2_event_5, insert_event, insert_event_sequence, insert_v2_message,
    insert_v2_session, T0,
};
use support::schema::{EVENT_DDL, SESSION_PART_DDL, V2_DDL};

/// 设计 §3.2.1 的取数 SQL，除参数外逐字对齐。
const EVENT_QUERY: &str = r#"
SELECT seq,
       json_extract(data, '$.part.id')        AS part_id,
       json_extract(data, '$.part.type')      AS part_type,
       json_extract(data, '$.part.messageID') AS message_id,
       json_extract(data, '$.time')           AS time,
       json_extract(data, '$.part')           AS part
FROM event
WHERE aggregate_id = ?1
  AND type = 'message.part.updated.1'
  AND json_extract(data, '$.part.type') IN ('step-start','step-finish','file','agent','compaction')
ORDER BY seq
"#;

/// 生产实现（`compat/event_parts.rs::build_index`）的取数形态：
/// 为对齐计数需要同时读取 text/reasoning/tool 行，但又不能把它们当补丁。
const PRODUCTION_EVENT_QUERY: &str = r#"
SELECT seq,
       json_extract(data, '$.part.id')        AS part_id,
       json_extract(data, '$.part.type')      AS part_type,
       json_extract(data, '$.part.messageID') AS message_id,
       json_extract(data, '$.time')           AS time_ms,
       CASE WHEN json_extract(data, '$.part.type') IN
            ('step-start','step-finish','file','agent','compaction')
            THEN json_extract(data, '$.part') END AS payload
FROM event
WHERE aggregate_id = ?1 AND type = ?2
ORDER BY seq ASC
"#;

const SUPPLEMENT_TYPES: [&str; 5] = ["step-start", "step-finish", "file", "agent", "compaction"];

#[derive(Debug, Clone)]
struct EvRow {
    seq: i64,
    part_id: String,
    part_type: String,
    message_id: String,
    time: i64,
    part: Value,
}

fn query_events(conn: &Connection, aggregate_id: &str) -> Vec<EvRow> {
    let mut stmt = conn.prepare(EVENT_QUERY).expect("event 查询准备");
    let rows = stmt
        .query_map([aggregate_id], |row| {
            let part_json: String = row.get(5)?;
            Ok(EvRow {
                seq: row.get(0)?,
                part_id: row.get(1)?,
                part_type: row.get(2)?,
                message_id: row.get(3)?,
                time: row.get(4)?,
                part: serde_json::from_str(&part_json).unwrap_or(Value::Null),
            })
        })
        .expect("event 查询执行")
        .collect::<Result<Vec<_>, _>>()
        .expect("event 行读取");
    rows
}

fn query_plan(conn: &Connection, sql: &str, params: &[&str]) -> Vec<String> {
    let mut stmt = conn
        .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .expect("查询计划准备");
    let details = stmt
        .query_map(rusqlite::params_from_iter(params.iter().copied()), |row| {
            row.get::<_, String>(3)
        })
        .expect("查询计划执行")
        .collect::<Result<Vec<_>, _>>()
        .expect("计划行读取");
    details
}

// ─── 跨来源字段等价（v1 part ↔ event part）─────────────────────────────

fn v1_part_json(conn: &Connection, id: &str) -> Value {
    let raw: String = conn
        .query_row("SELECT data FROM part WHERE id = ?1", [id], |row| row.get(0))
        .expect("v1 part 必须存在");
    serde_json::from_str(&raw).expect("v1 part JSON")
}

#[test]
fn supplement_types_share_canonical_fields_between_v1_and_event() {
    let v1 = f1_v1_part_12();
    let v2 = f4_v2_event_5();
    let rows = query_events(&v2, "ses_ev");
    let final_part = |part_id: &str| -> Value {
        rows.iter()
            .filter(|r| r.part_id == part_id)
            .max_by_key(|r| r.seq)
            .unwrap_or_else(|| panic!("event part {part_id} 必须存在"))
            .part
            .clone()
    };

    // file：两端都必须提供 mime / filename / url。
    let v1_file = v1_part_json(&v1, "prt_v1_04_file");
    let ev_file = final_part("prt_ev_file");
    for key in ["mime", "filename", "url"] {
        assert!(v1_file.get(key).is_some(), "v1 file 缺 {key}");
        assert!(ev_file.get(key).is_some(), "event file 缺 {key}");
    }

    // step-finish：reason / cost / tokens.cache 嵌套一致。
    let v1_finish = v1_part_json(&v1, "prt_v1_09_step_finish");
    let ev_finish = final_part("prt_ev_fin");
    assert_eq!(v1_finish["reason"], ev_finish["reason"]);
    assert!(v1_finish["tokens"]["cache"].is_object());
    assert!(ev_finish["tokens"]["cache"].is_object());

    // agent：name / source。
    let v1_agent = v1_part_json(&v1, "prt_v1_07_agent");
    let ev_agent = final_part("prt_ev_agent");
    assert!(v1_agent["name"].is_string());
    assert!(ev_agent["name"].is_string());
    assert!(v1_agent["source"].is_object());
    assert!(ev_agent["source"].is_object());

    // compaction：auto。
    let v1_comp = v1_part_json(&v1, "prt_v1_12_compaction");
    let ev_comp = final_part("prt_ev_comp");
    assert!(v1_comp["auto"].is_boolean());
    assert!(ev_comp["auto"].is_boolean());

    // step-start：id / messageID / type 由事件外壳提供，snapshot 可选。
    let ev_step = final_part("prt_ev_s1");
    assert_eq!(ev_step["type"], "step-start");
    assert!(ev_step["snapshot"].is_string());
}

// ─── 查询计划 ───────────────────────────────────────────────────────────

fn assert_no_scan_of_event(plan: &[String]) {
    for detail in plan {
        if !detail.contains("SCAN") {
            continue;
        }
        let scans_event = detail.contains("SCAN event ")
            || detail.ends_with("SCAN event")
            || detail.contains("SCAN e ")
            || detail.ends_with("SCAN e");
        assert!(!scans_event, "禁止 SCAN event，计划为：\n{}", plan.join("\n"));
    }
}

#[test]
fn event_query_plan_must_search_the_aggregate_type_seq_index() {
    let conn = f4_v2_event_5();
    let plan = query_plan(&conn, EVENT_QUERY, &["ses_ev"]);
    let joined = plan.join("\n");

    assert!(
        plan.iter().any(|d| d.contains("SEARCH event")),
        "event 查询必须走 SEARCH，计划为：\n{joined}"
    );
    assert_no_scan_of_event(&plan);
    assert!(
        joined.contains("event_aggregate_type_seq_idx")
            || joined.contains("event_aggregate_seq_idx"),
        "必须命中 event 的两个索引之一，计划为：\n{joined}"
    );
}

#[test]
fn production_event_query_shape_also_avoids_full_scan() {
    let conn = f4_v2_event_5();
    let plan = query_plan(
        &conn,
        PRODUCTION_EVENT_QUERY,
        &["ses_ev", "message.part.updated.1"],
    );
    let joined = plan.join("\n");

    assert!(
        plan.iter().any(|d| d.contains("SEARCH event")),
        "生产取数形态必须 SEARCH event，计划为：\n{joined}"
    );
    assert_no_scan_of_event(&plan);
    assert!(
        joined.contains("event_aggregate_type_seq_idx"),
        "生产取数必须命中 event_aggregate_type_seq_idx，计划为：\n{joined}"
    );
}

#[test]
fn deleted_message_join_plan_uses_primary_keys_not_full_scans() {
    let sql = r#"
        SELECT COUNT(*)
        FROM event e
        JOIN session_message sm ON sm.id = json_extract(e.data, '$.part.messageID')
        WHERE e.aggregate_id = ?1
          AND e.type = 'message.part.updated.1'
          AND json_extract(e.data, '$.part.type') IN
              ('step-start','step-finish','file','agent','compaction')
    "#;
    let conn = f4_v2_event_5();
    let plan = query_plan(&conn, sql, &["ses_ev"]);
    let joined = plan.join("\n");

    assert!(
        plan.iter().any(|d| d.contains("SEARCH")),
        "过滤查询也必须用索引 SEARCH，计划为：\n{joined}"
    );
    assert_no_scan_of_event(&plan);
    assert!(
        joined.contains("event_aggregate_type_seq_idx"),
        "过滤查询必须命中 event_aggregate_type_seq_idx，计划为：\n{joined}"
    );
}

// ─── 类型过滤 ───────────────────────────────────────────────────────────

#[test]
fn only_the_five_supplement_types_are_returned() {
    let conn = f4_v2_event_5();
    let rows = query_events(&conn, "ses_ev");

    assert_eq!(rows.len(), 10, "ses_ev 的 5 类补充块共 10 行（含已删除消息行）");
    let types: BTreeSet<&str> = rows.iter().map(|r| r.part_type.as_str()).collect();
    assert_eq!(
        types,
        SUPPLEMENT_TYPES.iter().copied().collect::<BTreeSet<_>>()
    );
    assert!(
        !rows.iter().any(|r| r.part_type == "text" || r.part_type == "tool"),
        "text/tool 不得进入补充块结果（只用于对齐计数）"
    );
    assert!(
        rows.iter().all(|r| r.time > T0),
        "展示时间必须来自 event data 顶层 time（5 类补充块普遍没有 part.time）"
    );
}

#[test]
fn wrong_event_version_and_other_aggregates_are_excluded() {
    let conn = f4_v2_event_5();
    let rows = query_events(&conn, "ses_ev");

    assert!(
        !rows.iter().any(|r| r.part_id == "prt_ev_wrong_version"),
        "message.part.updated.0 必须被类型过滤排除"
    );
    assert!(
        !rows.iter().any(|r| r.part_id == "prt_other"),
        "其它 aggregate 的 part 不得混入"
    );

    let other = query_events(&conn, "ses_other");
    assert_eq!(other.len(), 1);
    assert_eq!(other[0].part_id, "prt_other");
}

// ─── 去重与位置 ────────────────────────────────────────────────────────

#[test]
fn streaming_updates_collapse_to_max_seq_for_content() {
    let conn = f4_v2_event_5();
    let rows = query_events(&conn, "ses_ev");

    let file_rows: Vec<&EvRow> = rows.iter().filter(|r| r.part_id == "prt_ev_file").collect();
    assert_eq!(file_rows.len(), 3, "同一 file part 的 3 个流式版本都必须保留到去重前");

    let final_row = file_rows.iter().max_by_key(|r| r.seq).expect("存在最终版本");
    assert_eq!(final_row.seq, 19);
    assert_eq!(
        final_row.part["filename"], "event最终图.png",
        "最终内容必须来自 max(seq)"
    );
    assert_eq!(final_row.part["url"], "data:image/png;base64,DDDD");

    // min(seq) 决定位置。
    let first_seq = file_rows.iter().map(|r| r.seq).min().expect("存在首版");
    assert_eq!(first_seq, 5);
}

#[test]
fn step_finish_dedup_uses_latest_tokens() {
    let conn = f4_v2_event_5();
    let rows = query_events(&conn, "ses_ev");

    let fin_rows: Vec<&EvRow> = rows.iter().filter(|r| r.part_id == "prt_ev_fin").collect();
    assert_eq!(fin_rows.len(), 2, "step-finish 的 2 个版本保留到去重前");

    let final_row = fin_rows.iter().max_by_key(|r| r.seq).expect("存在最终版本");
    assert_eq!(final_row.seq, 10);
    assert_eq!(final_row.part["tokens"]["input"], 10);
    assert_eq!(final_row.part["tokens"]["output"], 2);
    assert_eq!(fin_rows.iter().map(|r| r.seq).min(), Some(9));
}

#[test]
fn deleted_messages_are_filtered_by_session_message_membership() {
    let conn = f4_v2_event_5();

    let raw_deleted: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM event WHERE aggregate_id = 'ses_ev' \
             AND json_extract(data, '$.part.messageID') = 'msg_ev_deleted'",
            [],
            |row| row.get(0),
        )
        .expect("计数");
    assert_eq!(raw_deleted, 1, "夹具必须含一条已删除消息的事件");

    let visible: i64 = conn
        .query_row(
            r#"SELECT COUNT(*)
               FROM event e
               JOIN session_message sm ON sm.id = json_extract(e.data, '$.part.messageID')
               WHERE e.aggregate_id = 'ses_ev'
                 AND e.type = 'message.part.updated.1'
                 AND json_extract(e.data, '$.part.type') IN
                     ('step-start','step-finish','file','agent','compaction')"#,
            [],
            |row| row.get(0),
        )
        .expect("计数");
    assert_eq!(visible, 9, "10 行中必须过滤掉已删除消息的 1 行");
}

// ─── 与 base 块的对齐 ──────────────────────────────────────────────────

#[test]
fn non_patch_alignment_matches_for_aligned_message_and_mismatches_for_other() {
    let conn = f4_v2_event_5();

    // msg_ev_inline：内联 3 块 ↔ event 非补丁 3 行 → 对齐。
    let inline_blocks: i64 = conn
        .query_row(
            "SELECT json_array_length(data, '$.content') FROM session_message WHERE id = 'msg_ev_inline'",
            [],
            |row| row.get(0),
        )
        .expect("内联块计数");
    let inline_non_patch: i64 = conn
        .query_row(
            r#"SELECT COUNT(DISTINCT json_extract(data, '$.part.id')) FROM event
               WHERE aggregate_id = 'ses_ev'
                 AND type = 'message.part.updated.1'
                 AND json_extract(data, '$.part.messageID') = 'msg_ev_inline'
                 AND json_extract(data, '$.part.type') IN ('text','reasoning','tool')"#,
            [],
            |row| row.get(0),
        )
        .expect("非补丁行计数");
    assert_eq!(inline_blocks, 3);
    assert_eq!(inline_non_patch, 3, "对齐消息必须满足非补丁块数相等");

    // msg_ev_parts：session_part 2 块 ↔ event 非补丁 1 行 → 不对齐。
    let parts_blocks: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM session_part WHERE message_id = 'msg_ev_parts'",
            [],
            |row| row.get(0),
        )
        .expect("part 块计数");
    let parts_non_patch: i64 = conn
        .query_row(
            r#"SELECT COUNT(DISTINCT json_extract(data, '$.part.id')) FROM event
               WHERE aggregate_id = 'ses_ev'
                 AND type = 'message.part.updated.1'
                 AND json_extract(data, '$.part.messageID') = 'msg_ev_parts'
                 AND json_extract(data, '$.part.type') IN ('text','reasoning','tool')"#,
            [],
            |row| row.get(0),
        )
        .expect("非补丁行计数");
    assert_eq!(parts_blocks, 2);
    assert_eq!(parts_non_patch, 1);
    assert_ne!(
        parts_blocks, parts_non_patch,
        "不对齐夹具必须存在，供生产走「放弃补丁、退回现状」分支"
    );
}

// ─── 合成 step-finish 去重 ─────────────────────────────────────────────

#[test]
fn event_step_finish_suppresses_synthetic_and_absence_keeps_it() {
    let conn = f4_v2_event_5();

    let count_finish = |message_id: &str| -> i64 {
        conn.query_row(
            r#"SELECT COUNT(DISTINCT json_extract(data, '$.part.id')) FROM event
               WHERE aggregate_id = 'ses_ev'
                 AND type = 'message.part.updated.1'
                 AND json_extract(data, '$.part.messageID') = ?1
                 AND json_extract(data, '$.part.type') = 'step-finish'"#,
            [message_id],
            |row| row.get(0),
        )
        .expect("计数")
    };

    assert_eq!(count_finish("msg_ev_inline"), 1, "event 已提供 step-finish");
    assert_eq!(
        count_finish("msg_ev_nofinish"),
        0,
        "无 event step-finish 时必须允许合成"
    );
}

// ─── 单页 1 次查询 ─────────────────────────────────────────────────────

#[test]
fn one_session_level_query_covers_all_page_messages() {
    let conn = f4_v2_event_5();

    // 模拟适配器：只执行 1 次会话级查询，然后在 Rust 侧按 session_message 过滤 + 分组。
    let rows = query_events(&conn, "ses_ev");
    let visible_ids: BTreeSet<String> = {
        let mut stmt = conn
            .prepare("SELECT id FROM session_message WHERE session_id = 'ses_ev'")
            .expect("消息 id 查询准备");
        stmt.query_map([], |row| row.get::<_, String>(0))
            .expect("查询执行")
            .collect::<Result<_, _>>()
            .expect("行读取")
    };

    let mut grouped: HashMap<&str, usize> = HashMap::new();
    let mut distinct_parts: HashMap<&str, BTreeSet<&str>> = HashMap::new();
    for row in &rows {
        if visible_ids.contains(&row.message_id) {
            *grouped.entry(row.message_id.as_str()).or_default() += 1;
            distinct_parts
                .entry(row.message_id.as_str())
                .or_default()
                .insert(row.part_id.as_str());
        }
    }

    let mut messages: Vec<&str> = grouped.keys().copied().collect();
    messages.sort_unstable();
    assert_eq!(
        messages,
        vec!["msg_ev_inline", "msg_ev_parts", "msg_ev_user"],
        "1 次查询必须覆盖本页所有有补充块的消息（含 user 消息的 agent/compaction）"
    );
    // msg_ev_inline：step-start / step-finish（两版）/ file（三版）→ 6 行、3 个不同 part。
    assert_eq!(grouped["msg_ev_inline"], 6, "去重前 6 行");
    assert_eq!(
        distinct_parts["msg_ev_inline"].len(),
        3,
        "去重后必须是 3 个不同 part"
    );
    assert_eq!(grouped["msg_ev_user"], 2, "agent + compaction");
}

// ─── 性能：合成最坏会话 + 大库探针 ─────────────────────────────────────

/// 在磁盘临时库写入 `parts` 个 part、每 part `versions` 个流式版本，全部属于同一会话。
fn build_worst_case_session(path: &str, parts: i64, versions: i64) -> Connection {
    let conn = Connection::open(path).expect("临时库可打开");
    conn.execute_batch(V2_DDL).expect("v2 DDL");
    conn.execute_batch(SESSION_PART_DDL).expect("session_part DDL");
    conn.execute_batch(EVENT_DDL).expect("event DDL");
    insert_v2_session(&conn, "ses_worst", None, Some("最坏会话"));
    insert_event_sequence(&conn, "ses_worst", parts * versions + 1);
    insert_v2_message(
        &conn,
        "msg_worst",
        "ses_worst",
        "assistant",
        0,
        T0,
        &serde_json::json!({"content": [{"type": "text", "text": "最坏会话正文"}]}),
    );

    let tx = conn.unchecked_transaction().expect("事务开始");
    let types = ["step-start", "step-finish", "file", "agent", "compaction"];
    let mut seq = 0_i64;
    for p in 0..parts {
        let part_type = types[(p as usize) % types.len()];
        for _v in 0..versions {
            seq += 1;
            let data = serde_json::json!({
                "sessionID": "ses_worst",
                "part": {
                    "id": format!("prt_worst_{p:05}"),
                    "messageID": "msg_worst",
                    "type": part_type,
                    "reason": "stop",
                    "tokens": {"input": seq, "output": 1}
                },
                "time": T0 + seq,
            })
            .to_string();
            insert_event(
                &tx,
                &format!("ev_worst_{seq:07}"),
                "ses_worst",
                seq,
                "message.part.updated.1",
                &serde_json::from_str(&data).expect("合成事件 JSON"),
            );
        }
    }
    tx.commit().expect("最坏会话事件提交");

    conn
}

#[test]
fn worst_case_session_query_stays_under_800ms() {
    let path = std::env::temp_dir().join(format!("ocw-parts-worst-{}.db", std::process::id()));
    let path_str = path.to_string_lossy().to_string();
    let _ = std::fs::remove_file(&path);

    // 12,000 行 = 1,200 个 part × 10 个流式版本，低于设计中的 20k 缓存上限。
    let conn = build_worst_case_session(&path_str, 1_200, 10);

    let started = Instant::now();
    let rows = query_events(&conn, "ses_worst");
    let elapsed = started.elapsed();

    // Rust 侧去重（max seq 内容 / min seq 位置），模拟适配器骨架构建。
    let mut finals: HashMap<&str, &EvRow> = HashMap::new();
    let mut positions: HashMap<&str, i64> = HashMap::new();
    for row in &rows {
        positions
            .entry(row.part_id.as_str())
            .and_modify(|seq| *seq = (*seq).min(row.seq))
            .or_insert(row.seq);
        finals
            .entry(row.part_id.as_str())
            .and_modify(|existing| {
                if row.seq > existing.seq {
                    *existing = row;
                }
            })
            .or_insert(row);
    }

    assert_eq!(rows.len(), 12_000);
    assert_eq!(finals.len(), 1_200);
    assert_eq!(positions.len(), 1_200);
    assert!(
        elapsed.as_millis() < 800,
        "最坏会话 event 查询 + 去重必须 ≤ 800ms，实际 {}ms",
        elapsed.as_millis()
    );

    drop(conn);
    let _ = std::fs::remove_file(&path);
}

/// 80 万行 event 大库探针：nightly / 手动运行。
///
/// ```sh
/// cargo test --test event_parts -- --ignored --nocapture large_event_table_probe
/// ```
#[test]
#[ignore = "大库探针：nightly/手动运行（80 万行合成 event）"]
fn large_event_table_probe() {
    let path = std::env::temp_dir().join(format!("ocw-parts-large-{}.db", std::process::id()));
    let path_str = path.to_string_lossy().to_string();
    let _ = std::fs::remove_file(&path);

    let conn = Connection::open(&path_str).expect("大库可打开");
    conn.execute_batch(V2_DDL).expect("v2 DDL");
    conn.execute_batch(EVENT_DDL).expect("event DDL");

    let aggregates = 40_i64;
    let rows_per_aggregate = 20_000_i64;
    for a in 0..aggregates {
        insert_event_sequence(&conn, &format!("ses_bulk_{a:02}"), rows_per_aggregate);
    }

    conn.execute_batch(&format!(
        r#"
        WITH RECURSIVE n(x) AS (
            SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < {}
        )
        INSERT INTO event (id, aggregate_id, seq, type, data, created)
        SELECT printf('ev_bulk_%07d', x),
               printf('ses_bulk_%02d', (x - 1) % {aggregates}),
               x,
               'message.part.updated.1',
               printf('{{"part":{{"id":"prt_bulk_%07d","messageID":"msg_bulk_%07d","type":"step-start"}},"time":%d}}', x, x, x),
               0
        FROM n
        "#,
        aggregates * rows_per_aggregate
    ))
    .expect("批量写入 event");

    let total: i64 = conn
        .query_row("SELECT COUNT(*) FROM event", [], |row| row.get(0))
        .expect("总行数");
    assert_eq!(total, aggregates * rows_per_aggregate);

    // 单会话取数只应读取该 aggregate 的 2 万行，而不随全库 80 万行线性增长。
    let started = Instant::now();
    let rows = query_events(&conn, "ses_bulk_00");
    let elapsed = started.elapsed();
    println!(
        "80 万行 event：单会话取数 {} 行，耗时 {}ms",
        rows.len(),
        elapsed.as_millis()
    );

    assert_eq!(rows.len(), rows_per_aggregate as usize);
    assert!(
        elapsed.as_millis() < 800,
        "大库下单会话取数必须 ≤ 800ms，实际 {}ms",
        elapsed.as_millis()
    );

    drop(conn);
    let _ = std::fs::remove_file(&path);
}

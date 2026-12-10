//! ROI 只读扫描与聚合（v1.7）。
//!
//! 约束（实施计划 Global Constraints）：
//! - 只执行 SELECT；不建表、不改表、不建索引、不写 `kv`、不读 `event` 表；
//! - 表名只来自编译期常量，所有外部输入走参数绑定；
//! - 时间窗按**消息** `session_message.time_created` 落入，会话只要窗口内有
//!   assistant 消息就进入统计；
//! - 沿用 `fork_stats` 的隐藏集（隐藏会话 / 消息 / part）。
//!
//! 本模块不依赖 Tauri：命令层（`commands/roi.rs`）负责取连接、解析范围与缓存。
//! 消息只扫一遍：结果（B1）、错误 / 重试（B2）、延迟（B3）、成本（B5）、
//! 模型与 variant（B4）都在同一次遍历里累加，每行 `data` 只解析一次。

use std::collections::{BTreeMap, BTreeSet};
use std::time::Instant;

use chrono::{Local, TimeZone};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::Value;

use crate::commands::fork_stats::DedupSet;
use crate::models::roi::{
    CostBlock, CostSlice, Coverage, ErrorDayRow, ErrorTypeRow, ErrorsBlock, LatencyBlock,
    Measurement, ModelLatencyRow, ModelRow, OutcomeCounts, OutcomesBlock, ParentRow, Percentiles,
    Reconciliation, RetriesBlock, RoiSessionPage, RoiSessionRow, RoiSnapshot, RoiWindow, Scope,
    ScopeInfo, SubagentCostLine, SubagentsBlock, ToolDayRow, ToolModelRow, ToolRow, ToolSources,
    ToolsBlock, Unavailable, VariantRow,
};
use crate::schema;

/// 分组样本低于该值时不给出结论性文案。
const INSUFFICIENT_SAMPLE: i64 = 20;
/// 分位数样本上限；超过后改用估算（v1.7 暂仍排序，只标注 `estimated`）。
const ESTIMATE_THRESHOLD: usize = 200_000;

type ModelKey = (String, String);
type VariantKey = (String, String, String);

/// 一次 ROI 扫描的参数；`None` 的一端不设限（`0` / `i64::MAX`）。
#[derive(Debug, Clone, Copy)]
pub struct ScanParams {
    pub start_ms: Option<i64>,
    pub end_ms: Option<i64>,
    pub scope: Scope,
}

/// `session_v2` 的元信息（缺列时对应字段为 `None` / 0）。
struct SessionMeta {
    parent_id: Option<String>,
    idle_outcome: Option<String>,
    resume_attempts: i64,
    cost: f64,
    /// 会话级模型（`session_v2.model`），供工具阶段按模型汇总。
    model_key: ModelKey,
    model_variant: Option<String>,
    title: Option<String>,
}

/// 单个会话在窗口内的累加器；按 `seq` 记录最后一条 assistant 消息。
#[derive(Default)]
struct SessionAcc {
    last_seq: Option<i64>,
    last_finish: Option<String>,
    last_error: Option<String>,
    messages: i64,
    cost: f64,
}

/// 单个错误分类的聚合。
#[derive(Default)]
struct ErrorAgg {
    count: i64,
    sessions: BTreeSet<String>,
    last_seen_ms: i64,
}

/// 按 variant 聚合的消息统计。
#[derive(Default)]
struct VariantAgg {
    sessions: BTreeSet<String>,
    messages: i64,
    finish_messages: i64,
    succeeded_messages: i64,
    ttft: Vec<f64>,
    output: f64,
    cost: f64,
}

/// 按模型聚合的消息统计（不拆 variant）。
#[derive(Default)]
struct ModelAgg {
    sessions: BTreeSet<String>,
    messages: i64,
    cost: f64,
    ttft: Vec<f64>,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn has_column(columns: &[String], name: &str) -> bool {
    columns.iter().any(|column| column == name)
}

/// 列引用：存在则取列，缺失则为 `NULL`（可放进 `WHERE` / `ON`）。
fn column_ref(columns: &[String], name: &str) -> String {
    if has_column(columns, name) {
        format!("v.\"{name}\"")
    } else {
        "NULL".to_string()
    }
}

/// 列投影：存在则取列，缺失则 `NULL AS <col>`。
///
/// 参考 `schema::build_session_view_sql` 的做法：缺列不能让整条 SQL 报错
/// （旧版 OpenCode 库没有 `idle_outcome` / `resume_attempts` 等列）。
fn column_projection(columns: &[String], name: &str) -> String {
    if has_column(columns, name) {
        column_ref(columns, name)
    } else {
        format!("NULL AS \"{name}\"")
    }
}

fn scope_mode(scope: Scope) -> &'static str {
    match scope {
        Scope::Root => "root",
        Scope::All => "all",
    }
}

/// `session_v2` 的可用列与投影表达式（缺列以 `NULL AS` 投影）。
struct SessionColumns {
    parent: String,
    /// 可放进 `WHERE` / `ON` 的 parent 引用（缺列时为 `NULL`）。
    parent_ref: String,
    idle: String,
    resume: String,
    cost: String,
    model: String,
    title: String,
    has_parent: bool,
    has_idle: bool,
    has_resume: bool,
    has_cost: bool,
}

impl SessionColumns {
    fn detect(conn: &Connection) -> Result<Self, String> {
        let columns = schema::table_columns(conn, "session_v2").map_err(|e| e.to_string())?;
        Ok(Self {
            parent: column_projection(&columns, "parent_id"),
            parent_ref: column_ref(&columns, "parent_id"),
            idle: column_projection(&columns, "idle_outcome"),
            resume: column_projection(&columns, "resume_attempts"),
            cost: column_projection(&columns, "cost"),
            model: column_projection(&columns, "model"),
            title: column_projection(&columns, "title"),
            has_parent: has_column(&columns, "parent_id"),
            has_idle: has_column(&columns, "idle_outcome"),
            has_resume: has_column(&columns, "resume_attempts"),
            has_cost: has_column(&columns, "cost"),
        })
    }
}

/// 读取可见会话的元信息（隐藏会话剔除，缺列投影为 NULL）。
fn load_session_meta(
    conn: &Connection,
    columns: &SessionColumns,
    hidden_sessions: &str,
) -> Result<BTreeMap<String, SessionMeta>, String> {
    let mut meta = BTreeMap::new();
    let mut stmt = conn
        .prepare(&format!(
            "SELECT v.id, {}, {}, {}, {}, {}, {} \
             FROM session_v2 v \
             WHERE v.id NOT IN (SELECT value FROM json_each(?1))",
            columns.parent,
            columns.idle,
            columns.resume,
            columns.cost,
            columns.model,
            columns.title
        ))
        .map_err(|error| error.to_string())?;
    let mut rows = stmt
        .query([hidden_sessions])
        .map_err(|error| error.to_string())?;
    while let Some(row) = rows.next().map_err(|error| error.to_string())? {
        let id: String = row.get(0).map_err(|error| error.to_string())?;
        let parent_id: Option<String> = row.get(1).map_err(|error| error.to_string())?;
        let idle_outcome: Option<String> = row.get(2).map_err(|error| error.to_string())?;
        let resume_attempts: Option<i64> = row.get(3).map_err(|error| error.to_string())?;
        let cost: Option<f64> = row.get(4).map_err(|error| error.to_string())?;
        let model_raw: Option<String> = row.get(5).map_err(|error| error.to_string())?;
        let title: Option<String> = row.get(6).map_err(|error| error.to_string())?;
        let model_value = model_raw
            .as_deref()
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok());
        let model_key = (
            model_value
                .as_ref()
                .and_then(|value| value.get("id"))
                .and_then(Value::as_str)
                .unwrap_or("unknown")
                .to_string(),
            model_value
                .as_ref()
                .and_then(|value| value.get("providerID"))
                .and_then(Value::as_str)
                .unwrap_or("unknown")
                .to_string(),
        );
        let model_variant = model_value
            .as_ref()
            .and_then(|value| value.get("variant"))
            .and_then(Value::as_str)
            .map(str::to_string);
        meta.insert(
            id,
            SessionMeta {
                parent_id,
                idle_outcome,
                resume_attempts: resume_attempts.unwrap_or(0),
                cost: cost.unwrap_or(0.0),
                model_key,
                model_variant,
                title,
            },
        );
    }
    Ok(meta)
}

fn range_label(params: &ScanParams) -> String {
    if params.start_ms.is_none() && params.end_ms.is_none() {
        "all".to_string()
    } else {
        "custom".to_string()
    }
}

/// JSON 数字 → `i64`（整数与可表示的小数都接受）。
fn json_i64(value: Option<&Value>) -> Option<i64> {
    value.and_then(|value| {
        value
            .as_i64()
            .or_else(|| value.as_f64().map(|number| number as i64))
    })
}

/// JSON 数字 → `f64`；缺失或非数字按 0。
fn json_f64(value: Option<&Value>) -> f64 {
    value.and_then(Value::as_f64).unwrap_or(0.0)
}

/// 最近秩分位数：`ceil(p * n) - 1`。
fn percentiles(values: &mut [f64]) -> Percentiles {
    if values.is_empty() {
        return Percentiles::default();
    }
    let sample = values.len() as i64;
    // 超过阈值时理论上应改用 P² 估算；v1.7 先保留排序实现，只如实标注。
    let estimated = values.len() > ESTIMATE_THRESHOLD;
    values.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let nearest = |p: f64| {
        let n = values.len();
        let rank = ((p * n as f64).ceil() as usize).clamp(1, n) - 1;
        values[rank]
    };
    Percentiles {
        p50: nearest(0.5),
        p90: nearest(0.9),
        p95: nearest(0.95),
        sample,
        estimated,
    }
}

/// 原始 `error.type` → 用户语言分类（设计 §5.3）。
fn classify_error(raw: &str) -> &'static str {
    match raw {
        "provider.error" | "provider.internal" | "unknown" => "server",
        "provider.rate-limit" | "provider.quota" | "provider.free-limit" => "quota",
        "provider.transport" => "transport",
        "provider.invalid-output" | "provider.invalid-request" => "invalid",
        "aborted" => "aborted",
        _ => "other",
    }
}

/// 最后一条 assistant 消息 → 推断结果。
///
/// - `error.type == aborted` → interrupted（优先于通用失败）；
/// - 有 error 或 `finish == error` → failed；
/// - `finish ∈ {stop, tool-calls, length}` 且无 error → succeeded；
/// - 其余 → unfinished。
fn infer_outcome(finish: Option<&str>, error: Option<&str>) -> &'static str {
    if error == Some("aborted") {
        return "interrupted";
    }
    if error.is_some() || finish == Some("error") {
        return "failed";
    }
    match finish {
        Some("stop" | "tool-calls" | "length") => "succeeded",
        _ => "unfinished",
    }
}

/// 记录值优先、推断值兜底（未知记录值同样回退）。
fn effective_outcome(recorded: Option<&str>, inferred: &'static str) -> &'static str {
    match recorded {
        Some("succeeded") => "succeeded",
        Some("failed") => "failed",
        Some("interrupted") => "interrupted",
        _ => inferred,
    }
}

/// 成本分片下标：0 成功、1 失败、2 中断、3 未结束。四片互斥且可加总。
fn cost_bucket(outcome: &str) -> usize {
    match outcome {
        "succeeded" => 0,
        "failed" => 1,
        "interrupted" => 2,
        _ => 3,
    }
}

fn bump(counts: &mut OutcomeCounts, outcome: &str) {
    match outcome {
        "succeeded" => counts.succeeded += 1,
        "failed" => counts.failed += 1,
        "interrupted" => counts.interrupted += 1,
        _ => counts.unfinished += 1,
    }
}

/// 本地日期（YYYY-MM-DD）；时间戳非法时记为 `unknown`。
fn local_date(ms: i64) -> String {
    Local
        .timestamp_millis_opt(ms)
        .single()
        .map(|dt| dt.format("%Y-%m-%d").to_string())
        .unwrap_or_else(|| "unknown".to_string())
}

/// 以窗口右端（或今天）为锚的连续 14 天趋势，缺失日期补 0。
fn error_day_series(error_days: &BTreeMap<String, i64>, end_ms: Option<i64>) -> Vec<ErrorDayRow> {
    let anchor = end_ms
        .and_then(|ms| Local.timestamp_millis_opt(ms).single())
        .unwrap_or_else(Local::now)
        .date_naive();
    (0..14)
        .rev()
        .map(|offset| {
            let date = (anchor - chrono::Duration::days(offset))
                .format("%Y-%m-%d")
                .to_string();
            ErrorDayRow {
                count: error_days.get(&date).copied().unwrap_or(0),
                date,
            }
        })
        .collect()
}

/// 当前计入会话的**全会话** assistant 消息成本（忽略时间窗），用于对账。
///
/// `session_v2.cost` 是会话全生命周期成本，只有用同样的全量消息成本比较才
/// 不会在跨窗口会话上产生假差异。只读、参数化；会话 id 来自本次扫描。
fn all_time_message_costs(
    conn: &Connection,
    session_ids: &[String],
) -> Result<BTreeMap<String, f64>, String> {
    let mut costs = BTreeMap::new();
    if session_ids.is_empty() {
        return Ok(costs);
    }
    let session_json = serde_json::to_string(session_ids).map_err(|error| error.to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT session_id, COALESCE(SUM(COALESCE(json_extract(data, '$.cost'), 0)), 0) \
             FROM session_message \
             WHERE type = 'assistant' \
               AND session_id IN (SELECT value FROM json_each(?1)) \
             GROUP BY session_id",
        )
        .map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map([&session_json], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, f64>(1)?))
        })
        .map_err(|error| error.to_string())?;
    for row in rows {
        let (session_id, cost) = row.map_err(|error| error.to_string())?;
        costs.insert(session_id, cost);
    }
    Ok(costs)
}

/// 窗口内有 `session_part` 行的会话集合。
///
/// `session_part` 没有 part id：同时用 `message_id` 排除隐藏消息与
/// `hidden_parts`（v2 下后者通常为空，但 v1 口径的隐藏 part 也必须尊重）。
fn session_part_sessions(
    conn: &Connection,
    start: i64,
    end: i64,
    hidden_messages: &str,
    hidden_parts: &str,
) -> Result<BTreeSet<String>, String> {
    let mut sessions = BTreeSet::new();
    if !crate::compat::table_exists(conn, "session_part").map_err(|error| error.to_string())? {
        return Ok(sessions);
    }
    let mut stmt = conn
        .prepare(
            "SELECT DISTINCT session_id FROM session_part \
             WHERE time_created BETWEEN ?1 AND ?2 \
               AND message_id NOT IN (SELECT value FROM json_each(?3)) \
               AND message_id NOT IN (SELECT value FROM json_each(?4))",
        )
        .map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map(
            rusqlite::params![start, end, hidden_messages, hidden_parts],
            |row| row.get::<_, String>(0),
        )
        .map_err(|error| error.to_string())?;
    for row in rows {
        sessions.insert(row.map_err(|error| error.to_string())?);
    }
    Ok(sessions)
}

/// 遍历消息内联 `content[]` 中的 tool 块：`(name, status)`。
fn for_each_inline_tool(data: &Value, mut visit: impl FnMut(&str, Option<&str>)) {
    let Some(content) = data.get("content").and_then(Value::as_array) else {
        return;
    };
    for block in content {
        if block.get("type").and_then(Value::as_str) != Some("tool") {
            continue;
        }
        let name = block
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("unknown");
        let status = block
            .get("state")
            .and_then(|state| state.get("status"))
            .and_then(Value::as_str);
        visit(name, status);
    }
}

/// 单个工具 / 模型的计数。
#[derive(Default)]
struct ToolAgg {
    calls: i64,
    errors: i64,
    completed: i64,
}

impl ToolAgg {
    fn rate(&self) -> f64 {
        rate(self.errors, self.completed)
    }
}

/// 工具可靠性累加器（B6）。
#[derive(Default)]
struct ToolTotals {
    calls: i64,
    completed: i64,
    errors: i64,
    running: i64,
    by_name: BTreeMap<String, ToolAgg>,
    by_model: BTreeMap<ModelKey, ToolAgg>,
    /// 本地日期 -> (calls, errors)
    by_day: BTreeMap<String, (i64, i64)>,
    new_table: i64,
    inline: i64,
}

impl ToolTotals {
    fn record(&mut self, name: &str, status: Option<&str>, model: &ModelKey, time_created: i64) {
        self.calls += 1;
        let errored = status == Some("error");
        let completed = status == Some("completed");
        match status {
            Some("completed") => self.completed += 1,
            Some("error") => self.errors += 1,
            // running 单列，不进错误率分母；缺失状态视为仍在运行。
            _ => self.running += 1,
        }
        let name_entry = self.by_name.entry(name.to_string()).or_default();
        name_entry.calls += 1;
        if errored {
            name_entry.errors += 1;
        }
        if completed {
            name_entry.completed += 1;
        }
        let model_entry = self.by_model.entry(model.clone()).or_default();
        model_entry.calls += 1;
        if errored {
            model_entry.errors += 1;
        }
        if completed {
            model_entry.completed += 1;
        }
        let day_entry = self.by_day.entry(local_date(time_created)).or_default();
        day_entry.0 += 1;
        if errored {
            day_entry.1 += 1;
        }
    }
}

fn rate(errors: i64, completed: i64) -> f64 {
    if errors + completed > 0 {
        errors as f64 / (errors + completed) as f64
    } else {
        0.0
    }
}

/// 以窗口右端（或今天）为锚的连续 14 天工具趋势。
fn tool_day_series(days: &BTreeMap<String, (i64, i64)>, end_ms: Option<i64>) -> Vec<ToolDayRow> {
    let anchor = end_ms
        .and_then(|ms| Local.timestamp_millis_opt(ms).single())
        .unwrap_or_else(Local::now)
        .date_naive();
    (0..14)
        .rev()
        .map(|offset| {
            let date = (anchor - chrono::Duration::days(offset))
                .format("%Y-%m-%d")
                .to_string();
            let (calls, errors) = days.get(&date).copied().unwrap_or((0, 0));
            ToolDayRow {
                date,
                calls,
                errors,
            }
        })
        .collect()
}

/// `parent_id` 链深度，最多 10 层（防环、防超深）。
fn session_depth(session_meta: &BTreeMap<String, SessionMeta>, id: &str) -> i64 {
    let mut depth = 0;
    let mut current = id.to_string();
    while depth < 10 {
        match session_meta
            .get(&current)
            .and_then(|meta| meta.parent_id.clone())
        {
            Some(parent) => {
                depth += 1;
                current = parent;
            }
            None => break,
        }
    }
    depth
}

/// 子代理成本聚合（只取 `cost`，不解析整行 JSON）。
///
/// `Scope::Root` 的主查询已在 SQL 里过滤掉子代理消息，这里按会话 id 列表补一次
/// 只读聚合（走 `session_id + time_created` 索引；实测比 JOIN 版本快）。
/// `Scope::All` 直接在主消息扫描里累计，无需此查询。
fn subagent_costs(
    conn: &Connection,
    start: i64,
    end: i64,
    subagent_ids: &[String],
    hidden_messages: &str,
    hidden_sessions: &str,
) -> Result<BTreeMap<String, f64>, String> {
    let mut costs = BTreeMap::new();
    if subagent_ids.is_empty() {
        return Ok(costs);
    }
    let ids_json = serde_json::to_string(subagent_ids).map_err(|error| error.to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT m.session_id, COALESCE(SUM(COALESCE(json_extract(m.data, '$.cost'), 0)), 0) \
             FROM session_message m \
             WHERE m.type = 'assistant' \
               AND m.time_created BETWEEN ?1 AND ?2 \
               AND m.session_id IN (SELECT value FROM json_each(?3)) \
               AND m.id NOT IN (SELECT value FROM json_each(?4)) \
               AND m.session_id NOT IN (SELECT value FROM json_each(?5)) \
             GROUP BY m.session_id",
        )
        .map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map(
            rusqlite::params![start, end, ids_json, hidden_messages, hidden_sessions],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, f64>(1)?)),
        )
        .map_err(|error| error.to_string())?;
    for row in rows {
        let (session_id, cost) = row.map_err(|error| error.to_string())?;
        costs.insert(session_id, cost);
    }
    Ok(costs)
}

/// 由子代理会话成本汇总 B7 区块（纯内存，不再访问数据库）。
fn finish_subagents(
    session_meta: &BTreeMap<String, SessionMeta>,
    per_session: BTreeMap<String, f64>,
    window_cost: f64,
    scope: Scope,
) -> (SubagentCostLine, SubagentsBlock) {
    let cost: f64 = per_session.values().sum();
    // root 成本单独还原：scope=root 时总成本即根会话成本；scope=all 时减去子代理。
    let root_cost = match scope {
        Scope::Root => window_cost,
        Scope::All => (window_cost - cost).max(0.0),
    };
    let denominator = root_cost + cost;
    let share = if denominator > 0.0 {
        cost / denominator
    } else {
        0.0
    };

    let mut parents: BTreeMap<String, (f64, i64)> = BTreeMap::new();
    for (session_id, session_cost) in &per_session {
        if let Some(parent) = session_meta
            .get(session_id)
            .and_then(|meta| meta.parent_id.clone())
        {
            let entry = parents.entry(parent).or_default();
            entry.0 += session_cost;
            entry.1 += 1;
        }
    }
    let mut top_parents: Vec<ParentRow> = parents
        .into_iter()
        .map(|(parent_id, (cost, sessions))| ParentRow {
            parent_id,
            cost,
            sessions,
        })
        .collect();
    top_parents.sort_by(|a, b| {
        b.cost
            .partial_cmp(&a.cost)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.parent_id.cmp(&b.parent_id))
    });
    top_parents.truncate(5);

    let max_depth = session_meta
        .keys()
        .map(|id| session_depth(session_meta, id))
        .max()
        .unwrap_or(0);

    (
        SubagentCostLine {
            amount: cost,
            share_of_all: share,
            in_scope: matches!(scope, Scope::All),
        },
        SubagentsBlock {
            sessions: per_session.len() as i64,
            cost,
            cost_share: share,
            max_depth,
            top_parents,
        },
    )
}

/// 主消息扫描只取需要的字段；其余字段（尤其是巨大的工具输出）由 serde 跳过，
/// 不构造完整的 `Value` 树。这是 all 口径性能的关键。
#[derive(Deserialize, Default)]
struct MessageData {
    #[serde(default)]
    time: MessageTime,
    #[serde(default)]
    finish: Option<String>,
    #[serde(default)]
    error: Option<MessageError>,
    #[serde(default)]
    cost: Option<f64>,
    #[serde(default)]
    tokens: MessageTokens,
    #[serde(default)]
    model: MessageModel,
    #[serde(default)]
    retry: Option<serde::de::IgnoredAny>,
    #[serde(default)]
    content: Vec<ContentBlock>,
}

#[derive(Deserialize, Default)]
struct MessageTime {
    #[serde(default)]
    created: Option<f64>,
    #[serde(default, rename = "firstToken")]
    first_token: Option<f64>,
    #[serde(default)]
    completed: Option<f64>,
}

#[derive(Deserialize, Default)]
struct MessageError {
    #[serde(default, rename = "type")]
    kind: Option<String>,
}

#[derive(Deserialize, Default)]
struct CacheTokens {
    #[serde(default)]
    read: Option<f64>,
    #[serde(default)]
    write: Option<f64>,
}

#[derive(Deserialize, Default)]
struct MessageTokens {
    #[serde(default)]
    input: Option<f64>,
    #[serde(default)]
    output: Option<f64>,
    #[serde(default)]
    reasoning: Option<f64>,
    #[serde(default)]
    cache: Option<CacheTokens>,
}

#[derive(Deserialize, Default)]
struct MessageModel {
    #[serde(default)]
    id: Option<String>,
    #[serde(default, rename = "providerID")]
    provider_id: Option<String>,
    #[serde(default)]
    variant: Option<String>,
}

#[derive(Deserialize)]
struct ContentBlock {
    #[serde(default, rename = "type")]
    kind: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    state: Option<ToolState>,
}

#[derive(Deserialize)]
struct ToolState {
    #[serde(default)]
    status: Option<String>,
}

/// 阶段计时（`OPENCODE_W_ROI_TIMING=1` 时输出到 stderr）。
struct Phases {
    enabled: bool,
    last: Instant,
}

impl Phases {
    fn new() -> Self {
        Self {
            enabled: std::env::var("OPENCODE_W_ROI_TIMING")
                .map(|value| value == "1")
                .unwrap_or(false),
            last: Instant::now(),
        }
    }

    fn mark(&mut self, name: &str) {
        if self.enabled {
            eprintln!("[roi-timing] {name}: {:?}", self.last.elapsed());
        }
        self.last = Instant::now();
    }
}

/// 未执行任何聚合的空快照（整页不可用或没有数据时使用）。
fn empty_snapshot(
    params: &ScanParams,
    unavailable: Vec<Unavailable>,
    started: Instant,
) -> RoiSnapshot {
    RoiSnapshot {
        generated_at_ms: now_ms(),
        elapsed_ms: started.elapsed().as_millis() as i64,
        measurement: Measurement::Ready,
        window: RoiWindow {
            range: range_label(params),
            start_ms: params.start_ms,
            end_ms: params.end_ms,
        },
        scope: ScopeInfo {
            mode: scope_mode(params.scope).to_string(),
            root_sessions: 0,
            subagent_sessions: 0,
            counted_sessions: 0,
            messages: 0,
        },
        outcomes: OutcomesBlock::default(),
        errors: ErrorsBlock::default(),
        latency: LatencyBlock::default(),
        cost: CostBlock::default(),
        variants: Vec::<VariantRow>::new(),
        models: Vec::<ModelRow>::new(),
        tools: ToolsBlock::default(),
        subagents: SubagentsBlock::default(),
        unavailable,
    }
}

/// 慢路径占位快照：空区块 + `computing`，保留窗口与范围标签。
///
/// 前端轮询到 `ready` 后整体替换，不在同一屏混用不同完成度的数字。
pub fn pending_snapshot(params: &ScanParams, range: &str) -> RoiSnapshot {
    let mut snapshot = empty_snapshot(params, Vec::new(), Instant::now());
    snapshot.window.range = range.to_string();
    snapshot.measurement = Measurement::Computing;
    snapshot
}

/// 扫描一次并产出 ROI 快照。
///
/// 数据来源固定为 `session_v2` 与 `session_message`：
/// 1. 会话元信息一次读取（`parent_id` / `idle_outcome` / `resume_attempts` /
///    `cost` / `model`），缺列投影为 NULL；
/// 2. 窗口内 assistant 消息扫描一次，同时累加结果、错误、延迟、成本与分组；
/// 3. 汇总覆盖率、成本分片、对账与范围行。
pub fn scan(
    conn: &Connection,
    params: &ScanParams,
    hidden: &DedupSet,
) -> Result<RoiSnapshot, String> {
    let started = Instant::now();
    let mut phases = Phases::new();

    let has_messages =
        crate::compat::table_exists(conn, "session_message").map_err(|error| error.to_string())?;
    let has_sessions =
        crate::compat::table_exists(conn, "session_v2").map_err(|error| error.to_string())?;
    if !has_messages || !has_sessions {
        // 纯 v1 库：整页不可用，但仍然返回结构化原因（不报错、不显示 0）。
        return Ok(empty_snapshot(
            params,
            vec![Unavailable {
                metric: "page".to_string(),
                reason: "ROI 指标依赖 OpenCode v2 数据（结果、首 token、variant、错误分类）；当前库为旧版格式"
                    .to_string(),
            }],
            started,
        ));
    }

    let columns = SessionColumns::detect(conn)?;
    let mut unavailable = Vec::new();
    if !columns.has_parent {
        unavailable.push(Unavailable {
            metric: "scope".to_string(),
            reason: "该 OpenCode 版本不记录会话父子关系，无法区分主会话与子代理".to_string(),
        });
    }
    if !columns.has_idle {
        unavailable.push(Unavailable {
            metric: "outcomes.recorded".to_string(),
            reason: "该 OpenCode 版本不记录会话结果".to_string(),
        });
    }
    if !columns.has_resume {
        unavailable.push(Unavailable {
            metric: "errors.retries".to_string(),
            reason: "该 OpenCode 版本不记录会话恢复次数".to_string(),
        });
    }
    if !columns.has_cost {
        unavailable.push(Unavailable {
            metric: "cost.reconciliation".to_string(),
            reason: "该 OpenCode 版本不记录会话成本".to_string(),
        });
    }

    let hidden_sessions = hidden.session_ids_json();
    let hidden_messages = hidden.message_ids_json();
    let hidden_parts = hidden.part_ids_json();

    // ── 1. 会话元信息（一次 session_v2 读取；隐藏会话剔除）──────────────
    let session_meta = load_session_meta(conn, &columns, &hidden_sessions)?;
    let root_sessions = session_meta
        .values()
        .filter(|meta| meta.parent_id.is_none())
        .count() as i64;
    let subagent_sessions = session_meta.len() as i64 - root_sessions;
    phases.mark("session_meta");

    let start = params.start_ms.unwrap_or(0);
    let end = params.end_ms.unwrap_or(i64::MAX);

    // 窗口内有 session_part 行的会话：这些会话的工具调用只取新表，
    // 不再解析内联正文，避免同一会话双计。
    let part_sessions = session_part_sessions(conn, start, end, &hidden_messages, &hidden_parts)?;

    // ── 2. 消息扫描（只此一次，所有维度同时累加）────────────────────────
    let mut per_session: BTreeMap<String, SessionAcc> = BTreeMap::new();
    let mut error_by_kind: BTreeMap<&'static str, ErrorAgg> = BTreeMap::new();
    let mut error_sessions: BTreeSet<String> = BTreeSet::new();
    let mut error_days: BTreeMap<String, i64> = BTreeMap::new();
    let mut error_total = 0i64;
    let mut finish_measured = 0i64;
    let mut finish_total = 0i64;
    let mut auto_retries = 0i64;

    let mut ttft_values: Vec<f64> = Vec::new();
    let mut total_values: Vec<f64> = Vec::new();
    let mut output_speed_values: Vec<f64> = Vec::new();
    let mut ttft_measured = 0i64;
    let mut data_since_ms: Option<i64> = None;
    let mut latency_by_model: BTreeMap<VariantKey, Vec<f64>> = BTreeMap::new();

    let mut variant_aggs: BTreeMap<VariantKey, VariantAgg> = BTreeMap::new();
    let mut model_aggs: BTreeMap<ModelKey, ModelAgg> = BTreeMap::new();
    let mut fallback_sessions: BTreeSet<String> = BTreeSet::new();
    let mut subagent_by_session: BTreeMap<String, f64> = BTreeMap::new();

    let mut message_cost_total = 0.0f64;
    let mut error_message_cost = 0.0f64;
    let mut free_messages = 0i64;
    let mut unused_messages = 0i64;
    let mut tools = ToolTotals::default();
    let mut inline_tool_elapsed = std::time::Duration::ZERO;
    let mut parse_elapsed = std::time::Duration::ZERO;

    {
        // Scope::Root 时在 SQL 里直接过滤主会话（先走 time_created 索引，再按主键
        // JOIN），避免解析后又丢弃全部子代理消息；子代理成本另用只取 cost 的聚合补齐。
        let scope_join = match params.scope {
            Scope::Root => format!(
                "JOIN session_v2 v ON v.id = m.session_id AND {} IS NULL ",
                columns.parent_ref
            ),
            Scope::All => String::new(),
        };
        // 参数：?1 起始、?2 结束、?3 隐藏消息、?4 隐藏会话。
        let mut stmt = conn
            .prepare(&format!(
                "SELECT m.session_id, m.time_created, m.seq, m.data \
                 FROM session_message m \
                 {scope_join}\
                 WHERE m.type = 'assistant' \
                   AND m.time_created BETWEEN ?1 AND ?2 \
                   AND m.id NOT IN (SELECT value FROM json_each(?3)) \
                   AND m.session_id NOT IN (SELECT value FROM json_each(?4))",
            ))
            .map_err(|error| error.to_string())?;
        let mut rows = stmt
            .query(rusqlite::params![
                start,
                end,
                &hidden_messages,
                &hidden_sessions
            ])
            .map_err(|error| error.to_string())?;
        while let Some(row) = rows.next().map_err(|error| error.to_string())? {
            let session_id: String = row.get(0).map_err(|error| error.to_string())?;
            let time_created: i64 = row.get(1).map_err(|error| error.to_string())?;
            let seq: i64 = row.get(2).map_err(|error| error.to_string())?;
            let raw: String = row.get(3).map_err(|error| error.to_string())?;

            let in_scope = match params.scope {
                Scope::Root => session_meta
                    .get(&session_id)
                    .map(|meta| meta.parent_id.is_none())
                    .unwrap_or(false),
                Scope::All => session_meta.contains_key(&session_id),
            };
            if !in_scope {
                continue;
            }

            // 每行只解析一次，并且只取需要的字段；巨大的工具输出由 serde 跳过。
            let parse_started = phases.enabled.then(Instant::now);
            let data: MessageData = serde_json::from_str(&raw).unwrap_or_default();
            if let Some(parse_started) = parse_started {
                parse_elapsed += parse_started.elapsed();
            }
            let finish = data.finish;
            let error_type = data.error.and_then(|error| error.kind);
            let created = data.time.created.map(|value| value as i64);
            let first_token = data.time.first_token.map(|value| value as i64);
            let completed = data.time.completed.map(|value| value as i64);
            let input_tokens = data.tokens.input.unwrap_or(0.0);
            let output_tokens = data.tokens.output.unwrap_or(0.0);
            let reasoning_tokens = data.tokens.reasoning.unwrap_or(0.0);
            let cost = data.cost.unwrap_or(0.0);
            let model_id = data.model.id.unwrap_or_else(|| "unknown".to_string());
            let provider = data
                .model
                .provider_id
                .unwrap_or_else(|| "unknown".to_string());
            let message_variant = data.model.variant;

            // variant 粒度是消息级；缺失时回退到会话级并记录回退会话数。
            let (variant, fell_back) = match message_variant {
                Some(value) => (value, false),
                None => match session_meta
                    .get(&session_id)
                    .and_then(|meta| meta.model_variant.clone())
                {
                    Some(value) => (value, true),
                    None => ("unknown".to_string(), false),
                },
            };
            if fell_back {
                fallback_sessions.insert(session_id.clone());
            }

            // ── 工具来源优先级：有 session_part 的会话只取新表，否则解析内联正文 ──
            let inline_started = phases.enabled.then(Instant::now);
            if !part_sessions.contains(&session_id) {
                let mut inline_calls = 0i64;
                for block in &data.content {
                    if block.kind.as_deref() != Some("tool") {
                        continue;
                    }
                    let name = block.name.as_deref().unwrap_or("unknown");
                    let status = block
                        .state
                        .as_ref()
                        .and_then(|state| state.status.as_deref());
                    tools.record(
                        name,
                        status,
                        &(model_id.clone(), provider.clone()),
                        time_created,
                    );
                    inline_calls += 1;
                }
                tools.inline += inline_calls;
            }
            if let Some(inline_started) = inline_started {
                inline_tool_elapsed += inline_started.elapsed();
            }

            // ── 结果 / 错误 / 重试 ──
            finish_total += 1;
            if finish.is_some() {
                finish_measured += 1;
            }
            if data.retry.is_some() {
                auto_retries += 1;
            }
            if let Some(raw_type) = &error_type {
                error_total += 1;
                error_sessions.insert(session_id.clone());
                let kind = classify_error(raw_type);
                let agg = error_by_kind.entry(kind).or_default();
                agg.count += 1;
                agg.sessions.insert(session_id.clone());
                agg.last_seen_ms = agg.last_seen_ms.max(time_created);
                *error_days.entry(local_date(time_created)).or_insert(0) += 1;
            }

            // ── 成本 ──
            message_cost_total += cost;
            if finish.as_deref() == Some("error") {
                error_message_cost += cost;
            }
            let cache_tokens = data
                .tokens
                .cache
                .as_ref()
                .map(|cache| cache.read.unwrap_or(0.0) + cache.write.unwrap_or(0.0))
                .unwrap_or(0.0);
            if cost == 0.0 {
                if input_tokens + output_tokens + reasoning_tokens + cache_tokens > 0.0 {
                    free_messages += 1;
                } else {
                    unused_messages += 1;
                }
            }

            // ── 按 variant / 模型聚合 ──
            let variant_agg = variant_aggs
                .entry((model_id.clone(), provider.clone(), variant.clone()))
                .or_default();
            variant_agg.sessions.insert(session_id.clone());
            variant_agg.messages += 1;
            if let Some(finish_value) = &finish {
                variant_agg.finish_messages += 1;
                if matches!(finish_value.as_str(), "stop" | "tool-calls" | "length")
                    && error_type.is_none()
                {
                    variant_agg.succeeded_messages += 1;
                }
            }
            variant_agg.output += output_tokens;
            variant_agg.cost += cost;

            let model_agg = model_aggs
                .entry((model_id.clone(), provider.clone()))
                .or_default();
            model_agg.sessions.insert(session_id.clone());
            model_agg.messages += 1;
            model_agg.cost += cost;

            // ── 延迟：三个时间戳齐全且差值 > 0 才计入 ──
            if let Some(created) = created {
                if first_token.is_some() {
                    data_since_ms =
                        Some(data_since_ms.map_or(created, |current| current.min(created)));
                }
            }
            if let (Some(created), Some(first_token), Some(completed)) =
                (created, first_token, completed)
            {
                if first_token > created && completed > created && completed > first_token {
                    let ttft = (first_token - created) as f64;
                    ttft_values.push(ttft);
                    total_values.push((completed - created) as f64);
                    ttft_measured += 1;
                    if output_tokens > 0.0 {
                        output_speed_values
                            .push(output_tokens / ((completed - first_token) as f64 / 1000.0));
                    }
                    variant_agg.ttft.push(ttft);
                    model_agg.ttft.push(ttft);
                    latency_by_model
                        .entry((model_id, provider, variant))
                        .or_default()
                        .push(ttft);
                }
            }

            let acc = per_session.entry(session_id.clone()).or_default();
            acc.messages += 1;
            acc.cost += cost;
            // 不依赖 SQL 排序：按 seq 保留窗口内最后一条 assistant 消息。
            if acc.last_seq.map_or(true, |last| seq >= last) {
                acc.last_seq = Some(seq);
                acc.last_finish = finish;
                acc.last_error = error_type;
            }

            if session_meta
                .get(&session_id)
                .map(|meta| meta.parent_id.is_some())
                .unwrap_or(false)
            {
                *subagent_by_session.entry(session_id).or_insert(0.0) += cost;
            }
        }
    }

    if phases.enabled {
        eprintln!("[roi-timing] inline_tools: {inline_tool_elapsed:?}");
        eprintln!("[roi-timing] json_parse: {parse_elapsed:?}");
    }
    phases.mark("messages");

    // ── 2b. session_part 工具调用（只算选择了新表的会话）────────────────
    if !part_sessions.is_empty() {
        let targets: Vec<String> = per_session
            .keys()
            .filter(|session_id| part_sessions.contains(*session_id))
            .cloned()
            .collect();
        if !targets.is_empty() {
            let targets_json =
                serde_json::to_string(&targets).map_err(|error| error.to_string())?;
            let mut stmt = conn
                .prepare(
                    "SELECT sp.session_id, sp.data, sp.time_created \
                     FROM session_part sp \
                     WHERE sp.type = 'tool' \
                       AND sp.time_created BETWEEN ?1 AND ?2 \
                       AND sp.session_id IN (SELECT value FROM json_each(?3)) \
                       AND sp.message_id NOT IN (SELECT value FROM json_each(?4)) \
                       AND sp.message_id NOT IN (SELECT value FROM json_each(?5))",
                )
                .map_err(|error| error.to_string())?;
            let mut rows = stmt
                .query(rusqlite::params![
                    start,
                    end,
                    targets_json,
                    hidden_messages,
                    hidden_parts
                ])
                .map_err(|error| error.to_string())?;
            while let Some(row) = rows.next().map_err(|error| error.to_string())? {
                let session_id: String = row.get(0).map_err(|error| error.to_string())?;
                let raw: String = row.get(1).map_err(|error| error.to_string())?;
                let time_created: i64 = row.get(2).map_err(|error| error.to_string())?;
                let data: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
                let name = data
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown");
                let status = data
                    .get("state")
                    .and_then(|state| state.get("status"))
                    .and_then(Value::as_str);
                // 工具阶段不读 session_message.data：模型取会话级元信息。
                let model_key = session_meta
                    .get(&session_id)
                    .map(|meta| meta.model_key.clone())
                    .unwrap_or_else(|| ("unknown".to_string(), "unknown".to_string()));
                tools.record(name, status, &model_key, time_created);
                tools.new_table += 1;
            }
        }
    }

    // 子代理成本：Root 口径已在 SQL 过滤掉子代理消息，用只取 cost 的聚合补齐；
    // All 口径已在主循环累计。
    phases.mark("tools_part");
    if matches!(params.scope, Scope::Root) {
        let subagent_ids: Vec<String> = session_meta
            .iter()
            .filter(|(_, meta)| meta.parent_id.is_some())
            .map(|(id, _)| id.clone())
            .collect();
        subagent_by_session = subagent_costs(
            conn,
            start,
            end,
            &subagent_ids,
            &hidden_messages,
            &hidden_sessions,
        )?;
    }
    phases.mark("subagents");

    // ── 3. 汇总 ──────────────────────────────────────────────────────────
    let counted_sessions = per_session.len() as i64;

    let mut recorded_counts = OutcomeCounts::default();
    let mut inferred_counts = OutcomeCounts::default();
    let mut recorded_measured = 0i64;
    let mut resume_sessions = 0i64;
    let mut resume_attempts = 0i64;
    let mut cost_slices = [0.0f64; 4];
    let mut failed_waste = 0.0f64;

    for (session_id, acc) in &per_session {
        let meta = session_meta.get(session_id);
        let recorded_value = meta.and_then(|meta| meta.idle_outcome.as_deref());
        if let Some(idle) = recorded_value {
            if matches!(idle, "succeeded" | "failed" | "interrupted") {
                recorded_measured += 1;
                bump(&mut recorded_counts, idle);
            }
        }
        let inferred = infer_outcome(acc.last_finish.as_deref(), acc.last_error.as_deref());
        bump(&mut inferred_counts, inferred);
        let outcome = effective_outcome(recorded_value, inferred);
        cost_slices[cost_bucket(outcome)] += acc.cost;
        // 中断单独成片；「失败浪费」只算严格 failed，两者数字不会互相矛盾。
        if outcome == "failed" {
            failed_waste += acc.cost;
        }
        if let Some(meta) = meta {
            if meta.resume_attempts > 0 {
                resume_sessions += 1;
                resume_attempts += meta.resume_attempts;
            }
        }
    }

    let by_outcome: Vec<CostSlice> = ["succeeded", "failed", "interrupted", "unfinished"]
        .iter()
        .enumerate()
        .map(|(index, outcome)| {
            let amount = cost_slices[index];
            CostSlice {
                outcome: (*outcome).to_string(),
                amount,
                share: if message_cost_total > 0.0 {
                    amount / message_cost_total
                } else {
                    0.0
                },
            }
        })
        .collect();

    let (subagent_line, subagents_block) = finish_subagents(
        &session_meta,
        subagent_by_session,
        message_cost_total,
        params.scope,
    );

    let mut by_type: Vec<ErrorTypeRow> = error_by_kind
        .into_iter()
        .map(|(kind, agg)| ErrorTypeRow {
            kind: kind.to_string(),
            count: agg.count,
            sessions: agg.sessions.len() as i64,
            last_seen_ms: agg.last_seen_ms,
        })
        .collect();
    by_type.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.kind.cmp(&b.kind)));

    // 工具可靠性汇总：错误率分母为 completed + errors，running 不进分母。
    let tool_error_rate = rate(tools.errors, tools.completed);
    let tool_day = tool_day_series(&tools.by_day, params.end_ms);
    let mut by_tool: Vec<ToolRow> = tools
        .by_name
        .into_iter()
        .map(|(name, agg)| ToolRow {
            name,
            calls: agg.calls,
            errors: agg.errors,
            error_rate: agg.rate(),
        })
        .collect();
    by_tool.sort_by(|a, b| b.calls.cmp(&a.calls).then_with(|| a.name.cmp(&b.name)));
    let mut tool_by_model: Vec<ToolModelRow> = tools
        .by_model
        .into_iter()
        .map(|((model, provider), agg)| ToolModelRow {
            model,
            provider,
            calls: agg.calls,
            errors: agg.errors,
            error_rate: agg.rate(),
        })
        .collect();
    tool_by_model.sort_by(|a, b| {
        b.calls
            .cmp(&a.calls)
            .then_with(|| a.model.cmp(&b.model))
            .then_with(|| a.provider.cmp(&b.provider))
    });
    let tools_block = ToolsBlock {
        calls: tools.calls,
        completed: tools.completed,
        errors: tools.errors,
        running: tools.running,
        error_rate: tool_error_rate,
        sources: ToolSources {
            new_table: tools.new_table,
            inline: tools.inline,
        },
        by_tool,
        by_model: tool_by_model,
        by_day: tool_day,
    };

    let mut by_model: Vec<ModelLatencyRow> = latency_by_model
        .into_iter()
        .map(|((model, provider, variant), mut values)| {
            let ttft = percentiles(&mut values);
            let sample = ttft.sample;
            ModelLatencyRow {
                model,
                provider,
                variant,
                ttft,
                sample,
                sample_insufficient: sample < INSUFFICIENT_SAMPLE,
            }
        })
        .collect();
    by_model.sort_by(|a, b| {
        b.sample
            .cmp(&a.sample)
            .then_with(|| a.model.cmp(&b.model))
            .then_with(|| a.provider.cmp(&b.provider))
            .then_with(|| a.variant.cmp(&b.variant))
    });

    let mut variants: Vec<VariantRow> = variant_aggs
        .into_iter()
        .map(|((model, provider, variant), agg)| {
            let mut values = agg.ttft;
            let ttft = percentiles(&mut values);
            VariantRow {
                model,
                provider,
                variant,
                sessions: agg.sessions.len() as i64,
                messages: agg.messages,
                outcomes: Coverage {
                    measured: agg.finish_messages,
                    total: agg.messages,
                },
                success_rate: if agg.finish_messages > 0 {
                    agg.succeeded_messages as f64 / agg.finish_messages as f64
                } else {
                    0.0
                },
                ttft_p50: ttft.p50,
                avg_output: if agg.messages > 0 {
                    agg.output / agg.messages as f64
                } else {
                    0.0
                },
                cost: agg.cost,
                sample_insufficient: agg.messages < INSUFFICIENT_SAMPLE,
            }
        })
        .collect();
    variants.sort_by(|a, b| {
        b.messages
            .cmp(&a.messages)
            .then_with(|| a.model.cmp(&b.model))
            .then_with(|| a.provider.cmp(&b.provider))
            .then_with(|| a.variant.cmp(&b.variant))
    });

    let mut models: Vec<ModelRow> = model_aggs
        .into_iter()
        .map(|((model, provider), agg)| {
            let mut values = agg.ttft;
            let ttft = percentiles(&mut values);
            ModelRow {
                model,
                provider,
                sessions: agg.sessions.len() as i64,
                messages: agg.messages,
                cost: agg.cost,
                ttft_p50: ttft.p50,
                sample_insufficient: agg.messages < INSUFFICIENT_SAMPLE,
            }
        })
        .collect();
    models.sort_by(|a, b| {
        b.messages
            .cmp(&a.messages)
            .then_with(|| a.model.cmp(&b.model))
            .then_with(|| a.provider.cmp(&b.provider))
    });

    phases.mark("percentiles");

    Ok(RoiSnapshot {
        generated_at_ms: now_ms(),
        elapsed_ms: started.elapsed().as_millis() as i64,
        measurement: Measurement::Ready,
        window: RoiWindow {
            range: range_label(params),
            start_ms: params.start_ms,
            end_ms: params.end_ms,
        },
        scope: ScopeInfo {
            mode: scope_mode(params.scope).to_string(),
            root_sessions,
            subagent_sessions,
            counted_sessions,
            messages: finish_total,
        },
        outcomes: OutcomesBlock {
            recorded: Coverage {
                measured: recorded_measured,
                total: counted_sessions,
            },
            inferred: Coverage {
                measured: counted_sessions,
                total: counted_sessions,
            },
            recorded_counts,
            inferred_counts,
        },
        errors: ErrorsBlock {
            total: error_total,
            affected_sessions: error_sessions.len() as i64,
            finish_coverage: Coverage {
                measured: finish_measured,
                total: finish_total,
            },
            by_type,
            by_day: error_day_series(&error_days, params.end_ms),
            retries: RetriesBlock {
                auto_retries,
                resume_sessions,
                resume_attempts,
            },
        },
        latency: LatencyBlock {
            ttft: percentiles(&mut ttft_values),
            total: percentiles(&mut total_values),
            output_speed: percentiles(&mut output_speed_values),
            ttft_coverage: Coverage {
                measured: ttft_measured,
                total: finish_total,
            },
            data_since_ms,
            by_model,
            fallback_sessions: fallback_sessions.len() as i64,
        },
        cost: CostBlock {
            total: message_cost_total,
            by_outcome,
            failed_waste,
            interrupted_cost: cost_slices[2],
            error_message_cost,
            free_messages,
            unused_messages,
            // 子代理成本单列，不重复计入父会话。
            subagent: subagent_line,
            // 对账只服务 Doctor（`reconcile`），主面板快照不计算。
            reconciliation: Reconciliation::default(),
        },
        variants,
        models,
        tools: tools_block,
        subagents: subagents_block,
        unavailable,
    })
}

/// 成本对账（Doctor 专用）：`session_v2.cost` 是会话全生命周期成本，
/// 因此与这些会话**全部** assistant 消息成本比较（忽略时间窗）。
///
/// 主面板快照不做对账（`CostBlock.reconciliation` 为默认值）。
pub fn reconcile(
    conn: &Connection,
    params: &ScanParams,
    hidden: &DedupSet,
) -> Result<Reconciliation, String> {
    if !crate::compat::table_exists(conn, "session_message").map_err(|e| e.to_string())?
        || !crate::compat::table_exists(conn, "session_v2").map_err(|e| e.to_string())?
    {
        return Ok(Reconciliation::default());
    }
    let columns = SessionColumns::detect(conn)?;
    let hidden_sessions = hidden.session_ids_json();
    let hidden_messages = hidden.message_ids_json();
    let session_meta = load_session_meta(conn, &columns, &hidden_sessions)?;
    let start = params.start_ms.unwrap_or(0);
    let end = params.end_ms.unwrap_or(i64::MAX);

    // 当前计入的会话集合（scope + 窗口，隐藏集剔除）。
    let mut counted: BTreeSet<String> = BTreeSet::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT DISTINCT session_id FROM session_message \
                 WHERE type = 'assistant' AND time_created BETWEEN ?1 AND ?2 \
                   AND id NOT IN (SELECT value FROM json_each(?3)) \
                   AND session_id NOT IN (SELECT value FROM json_each(?4))",
            )
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map(
                rusqlite::params![start, end, hidden_messages, hidden_sessions],
                |row| row.get::<_, String>(0),
            )
            .map_err(|error| error.to_string())?;
        for row in rows {
            let session_id = row.map_err(|error| error.to_string())?;
            let in_scope = match params.scope {
                Scope::Root => session_meta
                    .get(&session_id)
                    .map(|meta| meta.parent_id.is_none())
                    .unwrap_or(false),
                Scope::All => session_meta.contains_key(&session_id),
            };
            if in_scope {
                counted.insert(session_id);
            }
        }
    }

    let counted_ids: Vec<String> = counted.into_iter().collect();
    let all_time_costs = all_time_message_costs(conn, &counted_ids)?;
    let message_sum: f64 = all_time_costs.values().sum();
    let mut session_sum = 0.0f64;
    let mut mismatched_sessions = 0i64;
    let mut max_session_delta = 0.0f64;
    for session_id in &counted_ids {
        let session_cost = session_meta
            .get(session_id)
            .map(|meta| meta.cost)
            .unwrap_or(0.0);
        let session_message_cost = all_time_costs.get(session_id).copied().unwrap_or(0.0);
        session_sum += session_cost;
        let diff = session_message_cost - session_cost;
        let tolerance = 0.01f64.max(session_cost.abs() * 0.01);
        if diff.abs() > tolerance {
            mismatched_sessions += 1;
        }
        max_session_delta = max_session_delta.max(diff.abs());
    }
    Ok(Reconciliation {
        session_sum,
        message_sum,
        delta: session_sum - message_sum,
        sessions_checked: counted_ids.len() as i64,
        mismatched_sessions,
        max_session_delta,
    })
}

/// 下钻会话列表：按维度过滤、排序并分页。
///
/// `dimension ∈ {outcome, latency, cost, tool, subagent}`；`value` 为空表示
/// 该维度全部：outcome / latency / cost 按结果过滤，tool 按工具名过滤，
/// subagent 按父会话 id 过滤。标题只取 `session_v2.title`，空标题用
/// 「(未命名会话)」。
pub fn scan_sessions(
    conn: &Connection,
    params: &ScanParams,
    hidden: &DedupSet,
    dimension: &str,
    value: Option<&str>,
    limit: i64,
    offset: i64,
) -> Result<RoiSessionPage, String> {
    let has_messages =
        crate::compat::table_exists(conn, "session_message").map_err(|e| e.to_string())?;
    let has_sessions =
        crate::compat::table_exists(conn, "session_v2").map_err(|e| e.to_string())?;
    if !has_messages || !has_sessions {
        return Ok(RoiSessionPage {
            rows: Vec::new(),
            total: 0,
        });
    }

    let columns = SessionColumns::detect(conn)?;
    let hidden_sessions = hidden.session_ids_json();
    let hidden_messages = hidden.message_ids_json();
    let hidden_parts = hidden.part_ids_json();
    let session_meta = load_session_meta(conn, &columns, &hidden_sessions)?;
    let start = params.start_ms.unwrap_or(0);
    let end = params.end_ms.unwrap_or(i64::MAX);
    let part_sessions = session_part_sessions(conn, start, end, &hidden_messages, &hidden_parts)?;

    #[derive(Default)]
    struct DrillAcc {
        last_finish: Option<String>,
        last_error: Option<String>,
        messages: i64,
        errors: i64,
        cost: f64,
        last_active_ms: i64,
        ttft: Vec<f64>,
        total: Vec<f64>,
        tool_calls: i64,
        tool_names: BTreeSet<String>,
    }

    let mut per_session: BTreeMap<String, DrillAcc> = BTreeMap::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT m.session_id, m.time_created, m.data \
                 FROM session_message m \
                 WHERE m.type = 'assistant' \
                   AND m.time_created BETWEEN ?1 AND ?2 \
                   AND m.id NOT IN (SELECT value FROM json_each(?3)) \
                   AND m.session_id NOT IN (SELECT value FROM json_each(?4)) \
                 ORDER BY m.session_id, m.seq, m.id",
            )
            .map_err(|error| error.to_string())?;
        let mut rows = stmt
            .query(rusqlite::params![
                start,
                end,
                &hidden_messages,
                &hidden_sessions
            ])
            .map_err(|error| error.to_string())?;
        while let Some(row) = rows.next().map_err(|error| error.to_string())? {
            let session_id: String = row.get(0).map_err(|error| error.to_string())?;
            let time_created: i64 = row.get(1).map_err(|error| error.to_string())?;
            let raw: String = row.get(2).map_err(|error| error.to_string())?;

            // 子代理维度的下钻始终包含子代理会话，不受页面主会话口径限制。
            let effective_scope = if dimension == "subagent" {
                Scope::All
            } else {
                params.scope
            };
            let in_scope = match effective_scope {
                Scope::Root => session_meta
                    .get(&session_id)
                    .map(|meta| meta.parent_id.is_none())
                    .unwrap_or(false),
                Scope::All => session_meta.contains_key(&session_id),
            };
            if !in_scope {
                continue;
            }
            if dimension == "subagent"
                && session_meta
                    .get(&session_id)
                    .and_then(|meta| meta.parent_id.as_ref())
                    .is_none()
            {
                continue;
            }

            let data: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
            let finish = data
                .get("finish")
                .and_then(Value::as_str)
                .map(str::to_string);
            let error_type = data
                .get("error")
                .and_then(|error| error.get("type"))
                .and_then(Value::as_str)
                .map(str::to_string);
            let time = data.get("time");
            let created = json_i64(time.and_then(|time| time.get("created")));
            let first_token = json_i64(time.and_then(|time| time.get("firstToken")));
            let completed = json_i64(time.and_then(|time| time.get("completed")));
            let cost = json_f64(data.get("cost"));

            let mut inline_tool_names: Vec<String> = Vec::new();
            if !part_sessions.contains(&session_id) {
                for_each_inline_tool(&data, |name, _| inline_tool_names.push(name.to_string()));
            }

            let acc = per_session.entry(session_id).or_default();
            acc.messages += 1;
            acc.cost += cost;
            acc.last_active_ms = acc.last_active_ms.max(time_created);
            if error_type.is_some() {
                acc.errors += 1;
            }
            for name in inline_tool_names {
                acc.tool_calls += 1;
                acc.tool_names.insert(name);
            }
            if let (Some(created), Some(first_token), Some(completed)) =
                (created, first_token, completed)
            {
                if first_token > created && completed > created && completed > first_token {
                    acc.ttft.push((first_token - created) as f64);
                    acc.total.push((completed - created) as f64);
                }
            }
            acc.last_finish = finish;
            acc.last_error = error_type;
        }
    }

    // session_part 来源的工具调用（只算选择了新表的会话）。
    if !part_sessions.is_empty() {
        let targets: Vec<String> = per_session
            .keys()
            .filter(|session_id| part_sessions.contains(*session_id))
            .cloned()
            .collect();
        if !targets.is_empty() {
            let targets_json = serde_json::to_string(&targets).map_err(|e| e.to_string())?;
            let mut stmt = conn
                .prepare(
                    "SELECT session_id, data FROM session_part \
                     WHERE type = 'tool' \
                       AND time_created BETWEEN ?1 AND ?2 \
                       AND session_id IN (SELECT value FROM json_each(?3)) \
                       AND message_id NOT IN (SELECT value FROM json_each(?4)) \
                       AND message_id NOT IN (SELECT value FROM json_each(?5))",
                )
                .map_err(|e| e.to_string())?;
            let mut rows = stmt
                .query(rusqlite::params![
                    start,
                    end,
                    targets_json,
                    hidden_messages,
                    hidden_parts
                ])
                .map_err(|e| e.to_string())?;
            while let Some(row) = rows.next().map_err(|e| e.to_string())? {
                let session_id: String = row.get(0).map_err(|e| e.to_string())?;
                let raw: String = row.get(1).map_err(|e| e.to_string())?;
                let data: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
                let name = data
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown");
                if let Some(acc) = per_session.get_mut(&session_id) {
                    acc.tool_calls += 1;
                    acc.tool_names.insert(name.to_string());
                }
            }
        }
    }

    struct DrillEntry {
        row: RoiSessionRow,
        tool_names: BTreeSet<String>,
        parent_id: Option<String>,
    }

    let mut entries: Vec<DrillEntry> = per_session
        .into_iter()
        .map(|(session_id, acc)| {
            let meta = session_meta.get(&session_id);
            let recorded = meta.and_then(|meta| meta.idle_outcome.as_deref());
            let inferred = infer_outcome(acc.last_finish.as_deref(), acc.last_error.as_deref());
            let (outcome, outcome_source) = match recorded {
                Some(value) if matches!(value, "succeeded" | "failed" | "interrupted") => {
                    (value.to_string(), "recorded")
                }
                _ => (inferred.to_string(), "inferred"),
            };
            let title = meta
                .and_then(|meta| meta.title.clone())
                .map(|title| title.trim().to_string())
                .filter(|title| !title.is_empty())
                .unwrap_or_else(|| "(未命名会话)".to_string());
            let mut ttft = acc.ttft;
            let mut total = acc.total;
            DrillEntry {
                row: RoiSessionRow {
                    session_id,
                    title,
                    last_active_ms: acc.last_active_ms,
                    outcome,
                    outcome_source: outcome_source.to_string(),
                    ttft_ms: percentiles(&mut ttft).p50,
                    total_ms: percentiles(&mut total).p50,
                    cost: acc.cost,
                    messages: acc.messages,
                    errors: acc.errors,
                    tool_calls: acc.tool_calls,
                },
                tool_names: acc.tool_names,
                parent_id: meta.and_then(|meta| meta.parent_id.clone()),
            }
        })
        .collect();

    if let Some(value) = value {
        match dimension {
            "tool" => entries.retain(|entry| entry.tool_names.contains(value)),
            "subagent" => entries.retain(|entry| entry.parent_id.as_deref() == Some(value)),
            _ => entries.retain(|entry| entry.row.outcome == value),
        }
    }

    match dimension {
        "latency" => entries.sort_by(|a, b| {
            b.row
                .ttft_ms
                .partial_cmp(&a.row.ttft_ms)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.row.last_active_ms.cmp(&a.row.last_active_ms))
        }),
        "cost" => entries.sort_by(|a, b| {
            b.row
                .cost
                .partial_cmp(&a.row.cost)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.row.last_active_ms.cmp(&a.row.last_active_ms))
        }),
        "tool" => entries.sort_by(|a, b| {
            b.row
                .errors
                .cmp(&a.row.errors)
                .then_with(|| b.row.tool_calls.cmp(&a.row.tool_calls))
        }),
        "subagent" => entries.sort_by(|a, b| {
            b.row
                .cost
                .partial_cmp(&a.row.cost)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.row.last_active_ms.cmp(&a.row.last_active_ms))
        }),
        _ => entries.sort_by_key(|entry| std::cmp::Reverse(entry.row.last_active_ms)),
    }

    let total = entries.len() as i64;
    let offset = offset.max(0) as usize;
    let limit = limit.clamp(1, 200) as usize;
    let rows = entries
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|entry| entry.row)
        .collect();
    Ok(RoiSessionPage { rows, total })
}

#[cfg(test)]
mod fixture_tests {
    use super::*;
    use crate::commands::fork_stats::DedupSet;
    use crate::compat::test_support;

    fn fixture() -> rusqlite::Connection {
        let conn = test_support::v2_parts();
        // R1 根会话，S1 是 R1 的子代理
        test_support::insert_v2_session(&conn, "R1", Some("root one"));
        test_support::insert_v2_session(&conn, "S1", Some("child one"));
        conn.execute("UPDATE session_v2 SET parent_id='R1' WHERE id='S1'", [])
            .unwrap();
        conn.execute(
            "UPDATE session_v2 SET idle_outcome='succeeded', cost=1.5, model='{\"id\":\"m1\",\"providerID\":\"p1\",\"variant\":\"high\"}' WHERE id='R1'",
            [],
        ).unwrap();
        test_support::insert_v2_message(
            &conn,
            "m1",
            "R1",
            "assistant",
            1,
            1_000,
            r#"{"time":{"created":1000,"firstToken":1500,"completed":3000},"model":{"id":"m1","providerID":"p1","variant":"high"},"finish":"stop","cost":1.5,"tokens":{"input":10,"output":20,"reasoning":0}}"#,
        );
        conn
    }

    fn params(start_ms: Option<i64>, end_ms: Option<i64>, scope: Scope) -> ScanParams {
        ScanParams {
            start_ms,
            end_ms,
            scope,
        }
    }

    // ─── Task 1：窗口 / 范围 / 去重 ──────────────────────────────────────

    #[test]
    fn root_scope_excludes_subagents() {
        let conn = fixture();
        let snap = scan(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        assert_eq!(snap.scope.root_sessions, 1);
        assert_eq!(snap.scope.subagent_sessions, 1);
        assert_eq!(snap.scope.counted_sessions, 1);
    }

    #[test]
    fn window_filters_by_message_time() {
        let conn = fixture();
        let snap = scan(
            &conn,
            &params(Some(2_000), Some(4_000), Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        assert_eq!(
            snap.scope.counted_sessions, 0,
            "消息不在窗口内，会话不应计入"
        );
        assert_eq!(snap.scope.messages, 0);
    }

    #[test]
    fn hidden_sessions_are_excluded() {
        let conn = fixture();
        let mut hidden = DedupSet::default();
        hidden.hidden_sessions.insert("R1".into());
        let snap = scan(&conn, &params(None, None, Scope::Root), &hidden).unwrap();
        assert_eq!(snap.scope.counted_sessions, 0);
    }

    #[test]
    fn all_scope_counts_subagent_messages_too() {
        let conn = fixture();
        test_support::insert_v2_message(
            &conn,
            "sm1",
            "S1",
            "assistant",
            1,
            1_500,
            r#"{"time":{"created":1500,"completed":2000},"finish":"stop"}"#,
        );
        let root = scan(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        assert_eq!(root.scope.counted_sessions, 1);
        assert_eq!(root.scope.messages, 1);
        let all = scan(&conn, &params(None, None, Scope::All), &DedupSet::default()).unwrap();
        assert_eq!(all.scope.counted_sessions, 2);
        assert_eq!(all.scope.messages, 2);
    }

    #[test]
    fn legacy_database_reports_page_unavailable() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(crate::schema::fixtures::v1_schema())
            .unwrap();
        let snap = scan(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        assert!(snap.unavailable.iter().any(|u| u.metric == "page"));
        assert_eq!(snap.scope.counted_sessions, 0);
    }

    #[test]
    fn snapshot_serializes_camel_case_with_stable_block_keys() {
        let conn = fixture();
        let snap = scan(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        let json = serde_json::to_value(&snap).unwrap();
        for key in [
            "generatedAtMs",
            "elapsedMs",
            "measurement",
            "window",
            "scope",
            "outcomes",
            "errors",
            "latency",
            "cost",
            "variants",
            "models",
            "tools",
            "subagents",
            "unavailable",
        ] {
            assert!(json.get(key).is_some(), "缺少字段 {key}");
        }
        assert_eq!(json["measurement"], "ready");
        assert_eq!(json["scope"]["countedSessions"], 1);
        assert_eq!(json["outcomes"]["recorded"]["measured"], 1);
        assert_eq!(json["outcomes"]["recordedCounts"]["succeeded"], 1);
        assert_eq!(json["errors"]["retries"]["autoRetries"], 0);
        assert_eq!(json["latency"]["ttft"]["p50"], 500.0);
        assert_eq!(json["cost"]["total"], 1.5);
        assert_eq!(json["variants"][0]["variant"], "high");
    }

    // ─── Task 2：结果聚合（B1）──────────────────────────────────────────

    #[test]
    fn recorded_outcome_wins_over_inference() {
        let conn = fixture();
        // 会话记录为 failed，但最后一条消息 finish=stop
        conn.execute(
            "UPDATE session_v2 SET idle_outcome='failed' WHERE id='R1'",
            [],
        )
        .unwrap();
        let snap = scan(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        assert_eq!(snap.outcomes.recorded_counts.failed, 1);
        assert_eq!(snap.outcomes.inferred_counts.succeeded, 1);
        assert_eq!(
            snap.outcomes.recorded,
            Coverage {
                measured: 1,
                total: 1
            }
        );
    }

    #[test]
    fn inference_maps_finish_and_error() {
        let conn = test_support::v2_parts();
        for (id, parent, finish, error) in [
            ("A", None::<&str>, Some("stop"), None),
            ("B", None::<&str>, Some("error"), Some("provider.transport")),
            ("C", None::<&str>, None, None),
        ] {
            test_support::insert_v2_session(&conn, id, None);
            if let Some(p) = parent {
                conn.execute(
                    "UPDATE session_v2 SET parent_id=?1 WHERE id=?2",
                    rusqlite::params![p, id],
                )
                .unwrap();
            }
            let data = format!(
                r#"{{"time":{{"created":1000,"completed":2000}},"finish":{},"error":{}}}"#,
                finish.map(|f| format!("\"{f}\"")).unwrap_or("null".into()),
                error
                    .map(|e| format!("{{\"type\":\"{e}\"}}"))
                    .unwrap_or("null".into())
            );
            test_support::insert_v2_message(
                &conn,
                &format!("m{id}"),
                id,
                "assistant",
                1,
                1500,
                &data,
            );
        }
        let snap = scan(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        assert_eq!(snap.outcomes.inferred_counts.succeeded, 1);
        assert_eq!(snap.outcomes.inferred_counts.failed, 1);
        assert_eq!(snap.outcomes.inferred_counts.unfinished, 1);
    }

    #[test]
    fn missing_idle_outcome_degrades_to_unavailable() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, time_created INTEGER, time_updated INTEGER, title TEXT, cost REAL DEFAULT 0);
             CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT);
             INSERT INTO session_v2 (id, time_created) VALUES ('X', 1000);
             INSERT INTO session_message VALUES ('mx','X','assistant',1,1000,'{\"time\":{\"created\":1000,\"completed\":2000},\"finish\":\"stop\"}');",
        ).unwrap();
        let snap = scan(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        assert!(snap
            .unavailable
            .iter()
            .any(|u| u.metric == "outcomes.recorded"));
        assert_eq!(snap.outcomes.recorded.measured, 0, "缺列不得冒充 0 覆盖");
    }

    // ─── Task 3：错误聚合（B2）───────────────────────────────────────────

    #[test]
    fn error_types_map_to_user_language() {
        let conn = test_support::v2_parts();
        test_support::insert_v2_session(&conn, "E1", None);
        for (seq, ty) in [
            (1, "provider.rate-limit"),
            (2, "provider.transport"),
            (3, "aborted"),
            (4, "weird.new"),
        ] {
            let data = format!(
                r#"{{"time":{{"created":1000,"completed":2000}},"finish":"error","error":{{"type":"{ty}","message":"x"}}}}"#
            );
            test_support::insert_v2_message(
                &conn,
                &format!("em{seq}"),
                "E1",
                "assistant",
                seq,
                1000 + seq,
                &data,
            );
        }
        let snap = scan(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        let kinds: Vec<_> = snap
            .errors
            .by_type
            .iter()
            .map(|r| r.kind.as_str())
            .collect();
        assert!(
            kinds.contains(&"quota")
                && kinds.contains(&"transport")
                && kinds.contains(&"aborted")
                && kinds.contains(&"other")
        );
        assert_eq!(snap.errors.total, 4);
        assert_eq!(snap.errors.affected_sessions, 1);
    }

    #[test]
    fn retries_use_retry_field_and_resume_attempts() {
        let conn = test_support::v2_parts();
        test_support::insert_v2_session(&conn, "E2", None);
        conn.execute("UPDATE session_v2 SET resume_attempts=2 WHERE id='E2'", [])
            .unwrap();
        test_support::insert_v2_message(
            &conn,
            "r1",
            "E2",
            "assistant",
            1,
            1000,
            r#"{"time":{"created":1000,"completed":2000},"finish":"error","error":{"type":"provider.transport"},"retry":{"attempt":2,"at":1500}}"#,
        );
        let snap = scan(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        assert_eq!(snap.errors.retries.auto_retries, 1);
        assert_eq!(snap.errors.retries.resume_sessions, 1);
        assert_eq!(snap.errors.retries.resume_attempts, 2);
    }

    // ─── Task 4：延迟（B3）───────────────────────────────────────────────

    #[test]
    fn latency_uses_only_complete_timestamps() {
        let conn = test_support::v2_parts();
        test_support::insert_v2_session(&conn, "L1", None);
        // 三条：完整、缺 completed、firstToken 早于 created（非法）
        test_support::insert_v2_message(
            &conn,
            "l1",
            "L1",
            "assistant",
            1,
            1000,
            r#"{"time":{"created":1000,"firstToken":1500,"completed":3000},"model":{"id":"m","variant":"high"},"finish":"stop","tokens":{"output":30}}"#,
        );
        test_support::insert_v2_message(
            &conn,
            "l2",
            "L1",
            "assistant",
            2,
            4000,
            r#"{"time":{"created":4000,"firstToken":4500},"model":{"id":"m","variant":"high"},"finish":"stop","tokens":{"output":10}}"#,
        );
        test_support::insert_v2_message(
            &conn,
            "l3",
            "L1",
            "assistant",
            3,
            5000,
            r#"{"time":{"created":5000,"firstToken":4900,"completed":6000},"model":{"id":"m","variant":"high"},"finish":"stop","tokens":{"output":5}}"#,
        );
        let snap = scan(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        assert_eq!(snap.latency.ttft.sample, 1);
        assert_eq!(snap.latency.ttft.p50, 500.0);
        assert_eq!(
            snap.latency.ttft_coverage,
            Coverage {
                measured: 1,
                total: 3
            }
        );
        assert_eq!(snap.latency.data_since_ms, Some(1_000));
    }

    #[test]
    fn small_model_groups_are_flagged() {
        let conn = test_support::v2_parts();
        test_support::insert_v2_session(&conn, "L2", None);
        test_support::insert_v2_message(
            &conn,
            "x",
            "L2",
            "assistant",
            1,
            1000,
            r#"{"time":{"created":1000,"firstToken":1200,"completed":2000},"model":{"id":"only","variant":"low"},"finish":"stop","tokens":{"output":8}}"#,
        );
        let snap = scan(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        let row = snap
            .latency
            .by_model
            .iter()
            .find(|r| r.model == "only")
            .unwrap();
        assert!(row.sample_insufficient, "样本 < 20 必须标记");
    }

    // ─── Task 5：成本（B5）───────────────────────────────────────────────

    #[test]
    fn free_and_unused_are_distinct() {
        let conn = test_support::v2_parts();
        test_support::insert_v2_session(&conn, "C1", None);
        // 免费：有 token、cost=0；无用量：都 0
        test_support::insert_v2_message(
            &conn,
            "c1",
            "C1",
            "assistant",
            1,
            1000,
            r#"{"time":{"created":1000,"completed":2000},"finish":"stop","cost":0,"tokens":{"input":5,"output":5}}"#,
        );
        test_support::insert_v2_message(
            &conn,
            "c2",
            "C1",
            "assistant",
            2,
            3000,
            r#"{"time":{"created":3000,"completed":4000},"finish":"stop","cost":0,"tokens":{"input":0,"output":0}}"#,
        );
        let snap = scan(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        assert_eq!(snap.cost.free_messages, 1);
        assert_eq!(snap.cost.unused_messages, 1);
    }

    #[test]
    fn reconciliation_reports_delta() {
        let conn = fixture();
        conn.execute("UPDATE session_v2 SET cost=1.7 WHERE id='R1'", [])
            .unwrap();
        let snap = scan(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        let reconciliation = reconcile(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        assert!((reconciliation.delta - 0.2).abs() < 1e-9);
        assert_eq!(reconciliation.mismatched_sessions, 1);
        assert_eq!(snap.cost.total, 1.5, "计价以消息为准");
    }

    #[test]
    fn window_slices_session_cost() {
        let conn = fixture();
        test_support::insert_v2_message(
            &conn,
            "m2",
            "R1",
            "assistant",
            2,
            9_000,
            r#"{"time":{"created":9000,"completed":9500},"model":{"id":"m1","providerID":"p1","variant":"high"},"finish":"stop","cost":2.5}"#,
        );
        let snap = scan(
            &conn,
            &params(Some(8_000), Some(10_000), Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        assert!((snap.cost.total - 2.5).abs() < 1e-9, "只算窗口内消息成本");
    }

    #[test]
    fn interrupted_cost_is_its_own_slice() {
        let conn = fixture();
        conn.execute(
            "UPDATE session_v2 SET idle_outcome='interrupted' WHERE id='R1'",
            [],
        )
        .unwrap();
        let snap = scan(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        let slice = |name: &str| {
            snap.cost
                .by_outcome
                .iter()
                .find(|slice| slice.outcome == name)
                .expect("slice exists")
                .amount
        };
        let order: Vec<&str> = snap
            .cost
            .by_outcome
            .iter()
            .map(|slice| slice.outcome.as_str())
            .collect();
        assert_eq!(
            order,
            ["succeeded", "failed", "interrupted", "unfinished"],
            "分片顺序固定"
        );
        assert_eq!(slice("interrupted"), 1.5);
        assert_eq!(slice("failed"), 0.0);
        assert_eq!(snap.cost.interrupted_cost, 1.5);
        assert_eq!(snap.cost.failed_waste, 0.0, "中断不计入失败浪费");
        let sum: f64 = snap.cost.by_outcome.iter().map(|slice| slice.amount).sum();
        assert!(
            (sum - snap.cost.total).abs() < 1e-9,
            "四分片之和必须等于总成本"
        );
    }

    #[test]
    fn reconciliation_ignores_window() {
        let conn = test_support::v2_parts();
        test_support::insert_v2_session(&conn, "W1", None);
        conn.execute("UPDATE session_v2 SET cost=2.0 WHERE id='W1'", [])
            .unwrap();
        test_support::insert_v2_message(
            &conn,
            "w1",
            "W1",
            "assistant",
            1,
            1000,
            r#"{"time":{"created":1000,"completed":2000},"finish":"stop","cost":1.0}"#,
        );
        test_support::insert_v2_message(
            &conn,
            "w2",
            "W1",
            "assistant",
            2,
            9000,
            r#"{"time":{"created":9000,"completed":9500},"finish":"stop","cost":1.0}"#,
        );
        let snap = scan(
            &conn,
            &params(Some(8_000), Some(10_000), Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        assert!((snap.cost.total - 1.0).abs() < 1e-9, "total 仍只看窗口");
        let reconciliation = reconcile(
            &conn,
            &params(Some(8_000), Some(10_000), Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        assert!(
            (reconciliation.message_sum - 2.0).abs() < 1e-9,
            "对账用全会话消息成本"
        );
        assert!(reconciliation.delta.abs() < 1e-9);
        assert_eq!(reconciliation.mismatched_sessions, 0);
    }

    // ─── Task 6：模型与 variant（B4）─────────────────────────────────────

    #[test]
    fn variant_is_message_level() {
        let conn = test_support::v2_parts();
        test_support::insert_v2_session(&conn, "V1", None);
        test_support::insert_v2_message(
            &conn,
            "v1",
            "V1",
            "assistant",
            1,
            1000,
            r#"{"time":{"created":1000,"firstToken":1100,"completed":2000},"model":{"id":"m","providerID":"p","variant":"high"},"finish":"stop","cost":1.0,"tokens":{"output":10}}"#,
        );
        test_support::insert_v2_message(
            &conn,
            "v2",
            "V1",
            "assistant",
            2,
            3000,
            r#"{"time":{"created":3000,"firstToken":3100,"completed":4000},"model":{"id":"m","providerID":"p","variant":"low"},"finish":"stop","cost":0.5,"tokens":{"output":10}}"#,
        );
        let snap = scan(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        assert!(snap
            .variants
            .iter()
            .any(|r| r.variant == "high" && (r.cost - 1.0).abs() < 1e-9));
        assert!(snap
            .variants
            .iter()
            .any(|r| r.variant == "low" && (r.cost - 0.5).abs() < 1e-9));
    }

    #[test]
    fn variant_falls_back_to_session_model() {
        let conn = test_support::v2_parts();
        test_support::insert_v2_session(&conn, "V2", None);
        conn.execute(
            "UPDATE session_v2 SET model='{\"id\":\"m\",\"providerID\":\"p\",\"variant\":\"high\"}' WHERE id='V2'",
            [],
        )
        .unwrap();
        test_support::insert_v2_message(
            &conn,
            "v21",
            "V2",
            "assistant",
            1,
            1000,
            r#"{"time":{"created":1000,"firstToken":1100,"completed":2000},"model":{"id":"m","providerID":"p"},"finish":"stop","cost":1.0,"tokens":{"output":10}}"#,
        );
        let snap = scan(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        assert_eq!(snap.latency.fallback_sessions, 1);
        let row = snap
            .variants
            .iter()
            .find(|r| r.variant == "high")
            .expect("回退后的 variant 行");
        assert_eq!(row.messages, 1);
    }

    // ─── Task 7：工具可靠性（B6）─────────────────────────────────────────

    #[test]
    fn tool_source_picks_one_per_session() {
        let conn = test_support::v2_parts();
        test_support::insert_v2_session(&conn, "T1", None);
        test_support::insert_v2_session(&conn, "T2", None);
        // T1 有 session_part（1 个 completed），内联里也有 1 个 error —— 只应计 session_part
        test_support::insert_v2_message(
            &conn,
            "tmsg1",
            "T1",
            "assistant",
            1,
            1000,
            r#"{"time":{"created":1000,"completed":2000},"finish":"stop","content":[{"type":"tool","name":"bash","state":{"status":"error"}}]}"#,
        );
        test_support::insert_session_part(
            &conn,
            "tmsg1",
            "T1",
            0,
            "tool",
            r#"{"type":"tool","name":"bash","state":{"status":"completed"}}"#,
        );
        // T2 无 session_part，走内联（1 个 error）
        test_support::insert_v2_message(
            &conn,
            "tmsg2",
            "T2",
            "assistant",
            1,
            1000,
            r#"{"time":{"created":1000,"completed":2000},"finish":"stop","content":[{"type":"tool","name":"read","state":{"status":"error"}}]}"#,
        );
        let snap = scan(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        assert_eq!(snap.tools.calls, 2);
        assert_eq!(snap.tools.errors, 1);
        assert_eq!(snap.tools.sources.new_table, 1);
        assert_eq!(snap.tools.sources.inline, 1);
    }

    #[test]
    fn running_excluded_from_denominator() {
        let conn = test_support::v2_parts();
        test_support::insert_v2_session(&conn, "T3", None);
        test_support::insert_v2_message(
            &conn,
            "tmsg3",
            "T3",
            "assistant",
            1,
            1000,
            r#"{"time":{"created":1000,"completed":2000},"finish":"stop","content":[{"type":"tool","name":"bash","state":{"status":"completed"}},{"type":"tool","name":"bash","state":{"status":"error"}},{"type":"tool","name":"bash","state":{"status":"running"}}]}"#,
        );
        let snap = scan(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        assert_eq!(snap.tools.calls, 3);
        assert_eq!(snap.tools.running, 1);
        assert!(
            (snap.tools.error_rate - 0.5).abs() < 1e-9,
            "running 不进错误率分母"
        );
    }

    // ─── Task 8：子代理（B7）─────────────────────────────────────────────

    #[test]
    fn subagent_cost_not_double_counted() {
        let conn = fixture();
        // 给子代理 S1 加一条成本 0.5 的消息
        test_support::insert_v2_message(
            &conn,
            "sm1",
            "S1",
            "assistant",
            1,
            1000,
            r#"{"time":{"created":1000,"completed":2000},"finish":"stop","cost":0.5,"tokens":{"output":1}}"#,
        );
        let root = scan(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
        )
        .unwrap();
        assert!((root.cost.total - 1.5).abs() < 1e-9, "根口径不含子代理成本");
        assert!((root.cost.subagent.amount - 0.5).abs() < 1e-9);
        assert!(!root.cost.subagent.in_scope);
        assert_eq!(root.subagents.sessions, 1);
        assert_eq!(root.subagents.max_depth, 1);
        assert_eq!(root.subagents.top_parents[0].parent_id, "R1");
        assert!((root.subagents.top_parents[0].cost - 0.5).abs() < 1e-9);
        let all = scan(&conn, &params(None, None, Scope::All), &DedupSet::default()).unwrap();
        assert!((all.cost.total - 2.0).abs() < 1e-9);
        assert!(all.cost.subagent.in_scope);
    }

    // ─── Task 9：下钻会话（roi_sessions）─────────────────────────────────

    #[test]
    fn drill_filters_by_dimension_and_pages() {
        let conn = fixture();
        let page = scan_sessions(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
            "outcome",
            Some("failed"),
            10,
            0,
        )
        .unwrap();
        assert_eq!(page.total, 0, "R1 记录值为 succeeded");
        let page = scan_sessions(
            &conn,
            &params(None, None, Scope::Root),
            &DedupSet::default(),
            "outcome",
            Some("succeeded"),
            10,
            0,
        )
        .unwrap();
        assert_eq!(page.total, 1);
        assert_eq!(page.rows[0].session_id, "R1");
        assert_eq!(page.rows[0].outcome_source, "recorded");
    }

    #[test]
    fn hidden_message_parts_are_excluded() {
        let conn = test_support::v2_parts();
        test_support::insert_v2_session(&conn, "T1", None);
        // 可见消息让会话进入统计（本身没有工具调用）。
        test_support::insert_v2_message(
            &conn,
            "visible",
            "T1",
            "assistant",
            1,
            1000,
            r#"{"time":{"created":1000,"completed":2000},"finish":"stop"}"#,
        );
        // 被 fork 隐藏的消息，以及它对应的 session_part 工具块。
        test_support::insert_v2_message(
            &conn,
            "hidden-msg",
            "T1",
            "assistant",
            2,
            2000,
            r#"{"time":{"created":2000,"completed":3000},"finish":"stop"}"#,
        );
        test_support::insert_session_part(
            &conn,
            "hidden-msg",
            "T1",
            0,
            "tool",
            r#"{"type":"tool","name":"bash","state":{"status":"completed"}}"#,
        );
        let mut hidden = DedupSet::default();
        hidden.hidden_messages.insert("hidden-msg".into());
        let snap = scan(&conn, &params(None, None, Scope::Root), &hidden).unwrap();
        assert_eq!(snap.scope.counted_sessions, 1);
        assert_eq!(snap.tools.calls, 0, "被隐藏消息的 session_part 不得计入");
    }
}

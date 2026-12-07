//! 12 种 Part 的统一形状解析（v1 `part.data` / v2 内联块 / event 载荷共用）。
//!
//! 为什么单独成模块：v1 的 `parse_part_data`、v2 的 `compat::parts::map_block`
//! 与 display-only event 适配器都要把「同一种 Part 在不同历史版本里的形状」
//! 翻译成同一个 `PartDTOOut`。三套逻辑各写一遍必然漂移（例如 v1 只认
//! `state.output`、v2 只认 `state.content`），因此这里收敛为唯一实现：
//!
//! - canonical 字段优先：`tool` / `callID` / `state.output` / `reason`；
//! - 旧形状兜底：`name` / `id` / `state.content` / `result` / `tokens.cache` 嵌套；
//! - 缺字段不 panic、不猜值：能展示多少展示多少，未知类型原样透传到 `metadata`。
//!
//! 本模块只读 `serde_json::Value`：不访问数据库、不写库、不拼接 SQL。

use serde_json::Value;

use crate::commands::messages::PartDTOOut;
use crate::models::dto::{PartAttachment, PartTimeRange, PartTokens};

/// 摘要长度上限，与 v1 `parse_part_data` 保持一致。
pub(crate) const SUMMARY_LIMIT: usize = 200;

/// 前端 `toolState` 白名单（未知状态只保留在 `status` 里）。
const KNOWN_TOOL_STATES: [&str; 4] = ["pending", "running", "completed", "error"];

/// 一条 Part 的身份信息。
///
/// v1 用真实行 id，v2 用合成 id，event 用 `part.id`；映射函数不关心来源，
/// 只把 id / 归属 / 体积原样带进 DTO。
pub(crate) struct PartMeta<'a> {
    pub id: &'a str,
    pub message_id: &'a str,
    pub session_id: &'a str,
    pub data_size: i64,
}

/// 字段缺失时的默认值来源。
///
/// 同一份映射代码服务三种历史数据，但「缺失时怎么兜底」必须按来源区分，
/// 否则会把旧行为改掉（v1 缺 `type` 一直按 `text` 处理）或把新语义带回旧数据：
/// - v1：缺 `type` → `text`，tool 缺 status → `completed`（1.4.x 行为不变）；
/// - v2 / event：缺 `type` → `unknown`，tool 缺 status → `unknown`
///   （前端按「状态未知」展示，不再默认成功）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PartSource {
    V1,
    V2,
}

impl PartSource {
    fn missing_type(self) -> &'static str {
        match self {
            PartSource::V1 => "text",
            PartSource::V2 => "unknown",
        }
    }

    fn default_tool_status(self) -> &'static str {
        match self {
            PartSource::V1 => "completed",
            PartSource::V2 => "unknown",
        }
    }
}

/// 把任意来源的 Part JSON 映射为 `PartDTOOut`（v1 缺省语义）。
///
/// `block` 是 Part 本体（v1 `part.data`、v2 `content[]` 元素、event `$.part`）。
/// 未知类型不会失败：`type` 保留原始字符串、原始 JSON 透传到 `metadata`。
pub(crate) fn map_part(meta: PartMeta<'_>, block: &Value) -> PartDTOOut {
    map_part_from(meta, block, PartSource::V1)
}

/// v2 / event 载荷的映射入口（缺省语义按新数据：unknown）。
pub(crate) fn map_part_v2(meta: PartMeta<'_>, block: &Value) -> PartDTOOut {
    map_part_from(meta, block, PartSource::V2)
}

fn map_part_from(meta: PartMeta<'_>, block: &Value, source: PartSource) -> PartDTOOut {
    let block_type = block
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_else(|| source.missing_type());
    let mut part = PartDTOOut::new(
        meta.id,
        meta.message_id,
        meta.session_id,
        block_type.to_string(),
        meta.data_size,
    );

    // 通用 metadata：v1 在顶层；部分 tool 形状挂在 state 下（apply_tool 兜底）。
    if let Some(metadata) = block.get("metadata").filter(|value| value.is_object()) {
        part.metadata = Some(metadata.clone());
    }

    match block_type {
        "text" => apply_text(&mut part, block),
        "reasoning" => apply_reasoning(&mut part, block),
        "tool" => apply_tool(&mut part, block, source.default_tool_status()),
        "file" => apply_file(&mut part, block),
        "patch" => apply_patch(&mut part, block),
        "snapshot" => apply_snapshot(&mut part, block),
        "agent" => apply_agent(&mut part, block),
        "step-start" => apply_step_start(&mut part, block),
        "step-finish" => apply_step_finish(&mut part, block),
        "subtask" => apply_subtask(&mut part, block),
        "retry" => apply_retry(&mut part, block),
        "compaction" => apply_compaction(&mut part, block),
        other => {
            // 未知类型（含 v2 未来新增）：保留类型名 + 原始 JSON，绝不 panic。
            part.summary = Some(format!("[{other}]"));
            if part.metadata.is_none() {
                part.metadata = Some(block.clone());
            }
        }
    }

    part
}

/// `session_message.type='compaction'` 的消息级压缩记录 → 合成 `CompactionPart`。
///
/// 真库形状（只读采样）：
/// `{time:{created}, status:"completed", reason:"auto", summary:"…", cost:0,
///   tokens:{input,output,reasoning,cache:{read,write}}}`
///
/// `auto` 的判定按设计固定为 `reason == "auto"`；若数据里显式带 `auto` 则以
/// 显式值为准（三态：true / false / 缺失）。
pub(crate) fn compaction_message_part(meta: PartMeta<'_>, data: &Value) -> PartDTOOut {
    let mut part = PartDTOOut::new(
        meta.id,
        meta.message_id,
        meta.session_id,
        String::from("compaction"),
        meta.data_size,
    );

    let auto = data
        .get("auto")
        .and_then(Value::as_bool)
        .or_else(|| {
            data.get("reason")
                .and_then(Value::as_str)
                .map(|reason| reason == "auto")
        });
    part.compaction_auto = auto;
    part.compaction_overflow = data.get("overflow").and_then(Value::as_bool);
    part.compaction_tail_start_id = pick_non_empty_str(data, &["tail_start_id"]);
    part.status = pick_non_empty_str(data, &["status"]);
    part.cost = pick_f64(data, &["cost"]);
    part.tokens = parse_tokens(data.get("tokens"));
    part.time = time_range(data.get("time"));
    part.error = compaction_error(data.get("error"));

    // 消息级 `summary` 是压缩后的“工作摘要”（可能很长，真库有 10KB 级）：
    // - `text` 保存全文，供解析 Tab 展开阅读；
    // - `summary` 仍截断到 200 字，供行内边界线使用；
    // - 失败/取消的压缩没有 summary，用 status 给出可读兜底。
    let summary = data
        .get("summary")
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty());
    part.text = summary.map(str::to_string);
    part.summary = summary
        .and_then(|text| truncate_with_ellipsis(text, SUMMARY_LIMIT))
        .or_else(|| Some(compaction_summary(auto, part.compaction_overflow, part.status.as_deref())));

    part
}

/// compaction 的 `error` 可能是字符串，也可能是真库里的对象
/// `{type, message, status, response}`。DTO 只保留一个可读字符串：
/// 优先 `message`，其次整体 JSON，避免前端解析嵌套结构。
fn compaction_error(error: Option<&Value>) -> Option<String> {
    match error? {
        Value::String(message) => {
            let message = message.trim();
            if message.is_empty() {
                None
            } else {
                Some(message.to_string())
            }
        }
        Value::Object(object) => object
            .get("message")
            .and_then(Value::as_str)
            .filter(|message| !message.is_empty())
            .map(str::to_string)
            .or_else(|| json_to_string(&Value::Object(object.clone()))),
        other => json_to_string(other),
    }
}

// ─── 各类型映射 ───────────────────────────────────────────────────────────

fn apply_text(part: &mut PartDTOOut, block: &Value) {
    let text = pick_string(block, &["text", "content"]).unwrap_or_default();
    part.text = if text.is_empty() { None } else { Some(text.clone()) };
    part.summary = truncate_with_ellipsis(&text, SUMMARY_LIMIT);
    part.synthetic = bool_field(block, "synthetic");
    part.ignored = bool_field(block, "ignored");
    part.time = time_range(block.get("time"));
}

fn apply_reasoning(part: &mut PartDTOOut, block: &Value) {
    let text = pick_string(block, &["text", "content"]).unwrap_or_default();
    part.text = if text.is_empty() { None } else { Some(text.clone()) };
    part.summary = truncate_with_ellipsis(&text, SUMMARY_LIMIT);
    part.time = time_range(block.get("time"));
}

fn apply_tool(part: &mut PartDTOOut, block: &Value, default_status: &'static str) {
    // canonical `tool` → 旧 `tool_name` → v2 `name`。
    part.tool_name = Some(
        pick_non_empty_str(block, &["tool", "tool_name", "name"]).unwrap_or_default(),
    );
    // canonical `callID` → v2 `id`。
    part.call_id = pick_non_empty_str(block, &["callID", "id"]);
    part.summary = Some(
        part.tool_name
            .clone()
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| String::from("[tool]")),
    );

    let state = block.get("state").filter(|state| state.is_object());

    // v1 缺 status 默认 completed（旧行为）；v2 / event 默认 unknown，
    // 前端据此显示「状态未知」而不是假装成功。
    let status = pick_non_empty_str(block, &["state.status", "status"])
        .unwrap_or_else(|| String::from(default_status));
    part.status = Some(status.clone());
    if KNOWN_TOOL_STATES.contains(&status.as_str()) {
        part.tool_state = Some(status);
    }

    part.input = pick_first(block, &["state.input", "tool_input", "input"])
        .and_then(json_to_string);
    // canonical `state.output` / 旧 flat 字段 / v2 的 `state.content` 文本块。
    part.output = tool_output(block, state);
    part.error = pick_first(block, &["state.error", "error"]).and_then(json_to_string);
    part.title = pick_non_empty_str(block, &["state.title", "title"]);
    part.attachments = tool_attachments(state);

    if part.metadata.is_none() {
        if let Some(metadata) = state
            .and_then(|state| state.get("metadata"))
            .filter(|metadata| metadata.is_object())
        {
            part.metadata = Some(metadata.clone());
        }
    }

    part.time = pick_first(block, &["state.time", "time"]).and_then(time_range_inner);
}

fn apply_file(part: &mut PartDTOOut, block: &Value) {
    part.file_mime = pick_non_empty_str(block, &["mime"]);
    part.file_name = pick_non_empty_str(block, &["filename", "name"]);
    part.file_url = pick_non_empty_str(block, &["url"]);
    part.file_source = object_field(block, "source");

    let mime = part.file_mime.clone().unwrap_or_default();
    // data URI 可能长达数 MB：摘要绝不能把它拼进去，只给一个可读占位。
    // 真库 `file.url` 绝大多数就是内联图片（base64）。
    let inline = part
        .file_url
        .as_deref()
        .map(|url| url.starts_with("data:"))
        .unwrap_or(false);
    part.summary = Some(if inline {
        format!("[file] {mime} 内联附件").trim().to_string()
    } else {
        let filename = part
            .file_name
            .clone()
            .or_else(|| part.file_url.clone())
            .unwrap_or_else(|| String::from("file"));
        format!("[file] {mime} {filename}").trim().to_string()
    });
}

fn apply_patch(part: &mut PartDTOOut, block: &Value) {
    part.patch_hash = pick_non_empty_str(block, &["hash"]);
    if let Some(files) = block.get("files").and_then(Value::as_array) {
        let names: Vec<String> = files
            .iter()
            .filter_map(|file| file.as_str().map(str::to_string))
            .collect();
        if !names.is_empty() {
            part.patch_files = Some(names);
        }
    }
    part.summary = Some(format!(
        "[patch] {} 个文件",
        part.patch_files.as_ref().map(Vec::len).unwrap_or(0)
    ));
}

fn apply_snapshot(part: &mut PartDTOOut, block: &Value) {
    let snapshot = pick_string(block, &["snapshot"]).unwrap_or_default();
    part.snapshot_data = if snapshot.is_empty() {
        None
    } else {
        Some(snapshot.clone())
    };
    part.summary = Some(if snapshot.is_empty() {
        String::from("[snapshot]")
    } else if snapshot.chars().count() > 30 {
        format!("[snapshot] {}...", truncate_chars(&snapshot, 30))
    } else {
        format!("[snapshot] {snapshot}")
    });
}

fn apply_agent(part: &mut PartDTOOut, block: &Value) {
    part.agent_name = pick_non_empty_str(block, &["name"]);
    part.agent_source = object_field(block, "source");
    part.summary = Some(
        part.agent_name
            .clone()
            .map(|name| format!("agent: {name}"))
            .unwrap_or_else(|| String::from("[agent]")),
    );
}

/// `step-start` 的 `snapshot` 有三种历史形状：字符串 / 对象 / 缺失。
///
/// 真库（v1 事件）里该字段在当前版本普遍缺失，因此三种情况都必须给出
/// 可读摘要，而不是渲染空行。
fn apply_step_start(part: &mut PartDTOOut, block: &Value) {
    match block.get("snapshot") {
        Some(Value::String(snapshot)) => {
            part.step_snapshot = Some(snapshot.clone());
            part.summary = Some(format!("[step] {}", truncate_chars(snapshot, 30)));
        }
        Some(snapshot) if snapshot.is_object() => {
            let step_name = snapshot
                .get("step_name")
                .and_then(Value::as_str)
                .map(str::to_string);
            let step_id = snapshot
                .get("step_id")
                .map(|value| match value {
                    Value::String(text) => text.clone(),
                    other => other.to_string(),
                })
                .unwrap_or_default();
            part.summary = Some(match step_name {
                Some(name) => name,
                None => format!("Step {step_id}"),
            });
        }
        _ => part.summary = Some(String::from("Step start")),
    }
}

fn apply_step_finish(part: &mut PartDTOOut, block: &Value) {
    // canonical `reason` → 旧 flat `result`。
    let reason = pick_non_empty_str(block, &["reason", "result"])
        .unwrap_or_else(|| String::from("completed"));
    part.reason = Some(reason.clone());
    part.status = Some(reason.clone());
    part.cost = pick_f64(block, &["cost"]);

    match parse_tokens(block.get("tokens")) {
        Some(tokens) => {
            let mut summary = Vec::new();
            if tokens.input != 0 {
                summary.push(format!("in {}", tokens.input));
            }
            if tokens.output != 0 {
                summary.push(format!("out {}", tokens.output));
            }
            part.summary = Some(format!("Step finished: {reason} ({})", summary.join("/")));
            part.tokens = Some(tokens);
        }
        None => part.summary = Some(format!("Step finished: {reason}")),
    }
}

fn apply_subtask(part: &mut PartDTOOut, block: &Value) {
    part.subtask_prompt = pick_non_empty_str(block, &["prompt"]);
    part.subtask_description = pick_non_empty_str(block, &["description"]);
    part.subtask_agent = pick_non_empty_str(block, &["agent"]);
    // canonical `model` 是对象：保留结构，不能字符串化（前端要读 providerID/modelID）。
    part.subtask_model = pick_first(block, &["model"]).cloned();
    part.subtask_command = pick_non_empty_str(block, &["command"]);
    part.summary = Some(
        part.subtask_description
            .clone()
            .or_else(|| {
                part.subtask_prompt
                    .as_deref()
                    .map(|prompt| truncate_chars(prompt, 40))
            })
            .unwrap_or_else(|| String::from("[subtask]")),
    );
}

/// `retry` 的 `error` 有对象（canonical APIError）与字符串两种形状。
///
/// `retryError` 保持字符串（向后兼容旧前端）；对象里的 `statusCode` /
/// `isRetryable` 另开可选字段，避免前端解析 JSON 字符串。
fn apply_retry(part: &mut PartDTOOut, block: &Value) {
    part.retry_attempt = pick_i64(block, &["attempt"]);
    part.retry_time = pick_i64(block, &["time.created"]);

    match block.get("error") {
        Some(Value::Object(error)) => {
            part.retry_error = error
                .get("message")
                .and_then(Value::as_str)
                .filter(|message| !message.is_empty())
                .map(str::to_string)
                .or_else(|| json_to_string(&Value::Object(error.clone())));
            part.retry_status_code = error.get("statusCode").and_then(Value::as_i64);
            part.retry_retryable = error.get("isRetryable").and_then(Value::as_bool);
        }
        Some(other) => part.retry_error = json_to_string(other),
        None => {}
    }

    let attempt = part
        .retry_attempt
        .map(|attempt| attempt.to_string())
        .unwrap_or_else(|| String::from("?"));
    let error = part
        .retry_error
        .as_deref()
        .map(|error| truncate_chars(error, 50))
        .unwrap_or_else(|| String::from("unknown error"));
    part.summary = Some(format!("Retry attempt {attempt}: {error}"));
}

fn apply_compaction(part: &mut PartDTOOut, block: &Value) {
    part.compaction_auto = block.get("auto").and_then(Value::as_bool);
    part.compaction_overflow = block.get("overflow").and_then(Value::as_bool);
    part.compaction_tail_start_id = pick_non_empty_str(block, &["tail_start_id"]);
    part.status = pick_non_empty_str(block, &["status"]);
    part.error = compaction_error(block.get("error"));
    part.summary = Some(compaction_summary(
        part.compaction_auto,
        part.compaction_overflow,
        part.status.as_deref(),
    ));
}

// ─── 通用取值 ─────────────────────────────────────────────────────────────

/// `tokens` 对象 → DTO。兼容 canonical 嵌套 `cache.read/write` 与旧 flat
/// `cache_read/cache_write`；`total` 保持 `None`（v1 IPC 输出逐字段不变，
/// 合成 step-finish 的总数由 `parts::step_finish` 单独计算）。
pub(crate) fn parse_tokens(tokens: Option<&Value>) -> Option<PartTokens> {
    let tokens = tokens.filter(|tokens| tokens.is_object())?;
    let cache = tokens.get("cache").filter(|cache| cache.is_object());
    let cache_read = cache
        .and_then(|cache| cache.get("read"))
        .or_else(|| tokens.get("cache_read"))
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let cache_write = cache
        .and_then(|cache| cache.get("write"))
        .or_else(|| tokens.get("cache_write"))
        .and_then(Value::as_i64)
        .unwrap_or(0);

    Some(PartTokens {
        input: tokens.get("input").and_then(Value::as_i64).unwrap_or(0),
        output: tokens.get("output").and_then(Value::as_i64).unwrap_or(0),
        reasoning: tokens.get("reasoning").and_then(Value::as_i64).unwrap_or(0),
        cache_read,
        cache_write,
        total: None,
    })
}

/// v1 时间戳是 `start` / `end`，v2 是 `created` / `completed`。
pub(crate) fn time_range(value: Option<&Value>) -> Option<PartTimeRange> {
    time_range_inner(value?)
}

fn time_range_inner(value: &Value) -> Option<PartTimeRange> {
    if !value.is_object() {
        return None;
    }
    let start = value
        .get("start")
        .or_else(|| value.get("created"))
        .and_then(Value::as_i64);
    let end = value
        .get("end")
        .or_else(|| value.get("completed"))
        .and_then(Value::as_i64);
    if start.is_none() && end.is_none() {
        return None;
    }
    Some(PartTimeRange { start, end })
}

pub(crate) fn truncate_with_ellipsis(text: &str, max: usize) -> Option<String> {
    if text.is_empty() {
        return None;
    }
    if text.chars().count() > max {
        return Some(format!("{}...", truncate_chars(text, max)));
    }
    Some(text.to_string())
}

pub(crate) fn truncate_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

/// 按点分路径取第一个非 null 值（例如 `state.status`）。
fn pick_first<'a>(value: &'a Value, paths: &[&str]) -> Option<&'a Value> {
    for path in paths {
        let pointer = format!("/{}", path.replace('.', "/"));
        if let Some(found) = value.pointer(&pointer) {
            if !found.is_null() {
                return Some(found);
            }
        }
    }
    None
}

fn pick_string(value: &Value, paths: &[&str]) -> Option<String> {
    pick_first(value, paths).and_then(json_to_string)
}

fn pick_non_empty_str(value: &Value, paths: &[&str]) -> Option<String> {
    paths.iter().find_map(|path| {
        let pointer = format!("/{}", path.replace('.', "/"));
        value
            .pointer(&pointer)
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
            .map(str::to_string)
    })
}

fn pick_i64(value: &Value, paths: &[&str]) -> Option<i64> {
    pick_first(value, paths).and_then(Value::as_i64)
}

fn pick_f64(value: &Value, paths: &[&str]) -> Option<f64> {
    pick_first(value, paths).and_then(Value::as_f64)
}

fn bool_field(value: &Value, key: &str) -> Option<bool> {
    value.get(key).and_then(Value::as_bool).filter(|flag| *flag)
}

fn object_field(value: &Value, key: &str) -> Option<Value> {
    value
        .get(key)
        .filter(|found| found.is_object())
        .cloned()
}

/// 字符串原样；其它非 null 值序列化为 JSON（v1 `asString` 语义）。
fn json_to_string(value: &Value) -> Option<String> {
    match value {
        Value::Null => None,
        Value::String(text) => {
            if text.is_empty() {
                None
            } else {
                Some(text.clone())
            }
        }
        other => serde_json::to_string_pretty(other).ok(),
    }
}

/// `state.content` 是内容块数组（通常只有 text），v2 用它承载工具输出。
fn tool_output(block: &Value, state: Option<&Value>) -> Option<String> {
    if let Some(output) = pick_first(block, &["state.output", "tool_output", "output"]) {
        return json_to_string(output);
    }
    let content = state?.get("content")?;
    match content {
        Value::String(text) => json_to_string(&Value::String(text.clone())),
        Value::Array(blocks) => {
            let texts: Vec<&str> = blocks
                .iter()
                .filter_map(|block| block.get("text").and_then(Value::as_str))
                .collect();
            if texts.is_empty() {
                None
            } else {
                Some(texts.join("\n"))
            }
        }
        other => json_to_string(other),
    }
}

fn tool_attachments(state: Option<&Value>) -> Option<Vec<PartAttachment>> {
    let attachments = state?.get("attachments")?.as_array()?;
    Some(
        attachments
            .iter()
            .map(|attachment| PartAttachment {
                mime: attachment
                    .get("mime")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                url: attachment
                    .get("url")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                filename: attachment
                    .get("filename")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            })
            .collect(),
    )
}

fn compaction_summary(
    auto: Option<bool>,
    overflow: Option<bool>,
    status: Option<&str>,
) -> String {
    if status == Some("failed") {
        String::from("压缩失败")
    } else if auto == Some(false) {
        String::from("手动压缩")
    } else if overflow == Some(true) {
        String::from("压缩（溢出）")
    } else {
        String::from("自动压缩")
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::{compaction_message_part, map_part, PartMeta};

    fn meta<'a>(id: &'a str, message_id: &'a str) -> PartMeta<'a> {
        PartMeta {
            id,
            message_id,
            session_id: "ses_test",
            data_size: 0,
        }
    }

    #[test]
    fn tool_accepts_both_call_id_and_name_shapes() {
        let v1 = json!({
            "type": "tool",
            "tool": "read",
            "callID": "call_v1",
            "state": {"status": "completed", "input": {"path": "/a"}, "output": "ok"}
        });
        let v1_part = map_part(meta("p1", "m1"), &v1);
        assert_eq!(v1_part.tool_name.as_deref(), Some("read"));
        assert_eq!(v1_part.call_id.as_deref(), Some("call_v1"));
        assert_eq!(v1_part.output.as_deref(), Some("ok"));

        let v2 = json!({
            "type": "tool",
            "name": "bash",
            "id": "call_v2",
            "state": {
                "status": "running",
                "input": {"command": "ls"},
                "content": [{"type": "text", "text": "a"}, {"type": "text", "text": "b"}]
            }
        });
        let v2_part = map_part(meta("p2", "m1"), &v2);
        assert_eq!(v2_part.tool_name.as_deref(), Some("bash"));
        assert_eq!(v2_part.call_id.as_deref(), Some("call_v2"));
        assert_eq!(v2_part.tool_state.as_deref(), Some("running"));
        assert_eq!(v2_part.output.as_deref(), Some("a\nb"));
    }

    #[test]
    fn step_start_tolerates_string_object_and_missing_snapshot() {
        let string = map_part(
            meta("p1", "m1"),
            &json!({"type": "step-start", "snapshot": "abcdefghijklmnopqrstuvwxyz0123456789"}),
        );
        assert_eq!(
            string.step_snapshot.as_deref(),
            Some("abcdefghijklmnopqrstuvwxyz0123456789")
        );
        assert_eq!(string.summary.as_deref(), Some("[step] abcdefghijklmnopqrstuvwxyz0123"));

        let object = map_part(
            meta("p2", "m1"),
            &json!({"type": "step-start", "snapshot": {"step_id": 3}}),
        );
        assert!(object.step_snapshot.is_none());
        assert_eq!(object.summary.as_deref(), Some("Step 3"));

        let missing = map_part(meta("p3", "m1"), &json!({"type": "step-start"}));
        assert_eq!(missing.summary.as_deref(), Some("Step start"));
    }

    #[test]
    fn step_finish_accepts_reason_or_result_and_both_token_shapes() {
        let canonical = map_part(
            meta("p1", "m1"),
            &json!({
                "type": "step-finish",
                "reason": "stop",
                "cost": 0.25,
                "tokens": {"input": 10, "output": 3, "cache": {"read": 4, "write": 1}}
            }),
        );
        assert_eq!(canonical.reason.as_deref(), Some("stop"));
        let tokens = canonical.tokens.expect("tokens mapped");
        assert_eq!((tokens.input, tokens.cache_read, tokens.cache_write), (10, 4, 1));
        assert_eq!(canonical.summary.as_deref(), Some("Step finished: stop (in 10/out 3)"));

        let flat = map_part(
            meta("p2", "m1"),
            &json!({
                "type": "step-finish",
                "result": "tool-calls",
                "tokens": {"input": 5, "cache_read": 2}
            }),
        );
        assert_eq!(flat.reason.as_deref(), Some("tool-calls"));
        assert_eq!(flat.tokens.expect("tokens").cache_read, 2);
    }

    #[test]
    fn retry_error_object_is_flattened_with_optional_metadata() {
        let part = map_part(
            meta("p1", "m1"),
            &json!({
                "type": "retry",
                "attempt": 2,
                "error": {"message": "rate limited", "statusCode": 429, "isRetryable": true},
                "time": {"created": 123}
            }),
        );
        assert_eq!(part.retry_attempt, Some(2));
        assert_eq!(part.retry_error.as_deref(), Some("rate limited"));
        assert_eq!(part.retry_status_code, Some(429));
        assert_eq!(part.retry_retryable, Some(true));
        assert_eq!(part.retry_time, Some(123));

        let string = map_part(
            meta("p2", "m1"),
            &json!({"type": "retry", "error": "boom"}),
        );
        assert_eq!(string.retry_error.as_deref(), Some("boom"));
    }

    #[test]
    fn subtask_keeps_model_as_object() {
        let part = map_part(
            meta("p1", "m1"),
            &json!({
                "type": "subtask",
                "prompt": "do it",
                "description": "子任务",
                "agent": "build",
                "model": {"providerID": "openai", "modelID": "gpt"}
            }),
        );
        assert_eq!(part.subtask_agent.as_deref(), Some("build"));
        assert_eq!(
            part.subtask_model
                .as_ref()
                .and_then(|model| model.get("modelID"))
                .and_then(|value| value.as_str()),
            Some("gpt")
        );
    }

    #[test]
    fn file_patch_snapshot_agent_and_compaction_map_core_fields() {
        let file = map_part(
            meta("p1", "m1"),
            &json!({"type": "file", "mime": "image/png", "filename": "a.png", "url": "data:x"}),
        );
        assert_eq!(file.file_mime.as_deref(), Some("image/png"));
        assert_eq!(file.summary.as_deref(), Some("[file] image/png 内联附件"));

        let patch = map_part(
            meta("p2", "m1"),
            &json!({"type": "patch", "hash": "abc", "files": ["a", "b"]}),
        );
        assert_eq!(patch.patch_hash.as_deref(), Some("abc"));
        assert_eq!(patch.patch_files.as_deref(), Some(["a".to_string(), "b".to_string()].as_slice()));
        assert_eq!(patch.summary.as_deref(), Some("[patch] 2 个文件"));

        let snapshot = map_part(
            meta("p3", "m1"),
            &json!({"type": "snapshot", "snapshot": "0123456789abcdef"}),
        );
        assert_eq!(snapshot.snapshot_data.as_deref(), Some("0123456789abcdef"));

        let agent = map_part(
            meta("p4", "m1"),
            &json!({"type": "agent", "name": "lead", "source": {"value": "@lead", "start": 0, "end": 5}}),
        );
        assert_eq!(agent.agent_name.as_deref(), Some("lead"));
        assert!(agent.agent_source.is_some());

        let compaction = map_part(
            meta("p5", "m1"),
            &json!({"type": "compaction", "auto": false, "overflow": true, "tail_start_id": "msg_x"}),
        );
        assert_eq!(compaction.compaction_auto, Some(false));
        assert_eq!(compaction.compaction_overflow, Some(true));
        assert_eq!(compaction.compaction_tail_start_id.as_deref(), Some("msg_x"));
        assert_eq!(compaction.summary.as_deref(), Some("手动压缩"));
    }

    #[test]
    fn unknown_type_is_passed_through_without_panic() {
        let part = map_part(
            meta("p1", "m1"),
            &json!({"type": "future-part", "payload": {"x": 1}}),
        );
        assert_eq!(part.part_type, "future-part");
        assert_eq!(part.summary.as_deref(), Some("[future-part]"));
        assert_eq!(
            part.metadata
                .as_ref()
                .and_then(|metadata| metadata.get("payload"))
                .and_then(|payload| payload.get("x"))
                .and_then(Value::as_i64),
            Some(1)
        );
    }

    #[test]
    fn compaction_message_synthesizes_auto_status_cost_and_tokens() {
        let data = json!({
            "time": {"created": 100},
            "status": "completed",
            "reason": "auto",
            "summary": " 压缩摘要 ",
            "cost": 0.5,
            "tokens": {"input": 9, "output": 1, "reasoning": 0, "cache": {"read": 2, "write": 0}}
        });
        let part = compaction_message_part(meta("m1:compaction", "m1"), &data);
        assert_eq!(part.compaction_auto, Some(true));
        assert_eq!(part.status.as_deref(), Some("completed"));
        assert_eq!(part.cost, Some(0.5));
        assert_eq!(part.summary.as_deref(), Some(" 压缩摘要 "));
        assert_eq!(part.text.as_deref(), Some(" 压缩摘要 "), "全文进 text");
        assert_eq!(part.tokens.expect("tokens").cache_read, 2);
        assert_eq!(part.time.and_then(|time| time.start), Some(100));

        let manual = compaction_message_part(
            meta("m2:compaction", "m2"),
            &json!({"status": "completed", "reason": "manual"}),
        );
        assert_eq!(manual.compaction_auto, Some(false));
        assert_eq!(manual.summary.as_deref(), Some("手动压缩"));
        assert!(manual.text.is_none());
    }

    #[test]
    fn compaction_message_keeps_full_summary_in_text_and_truncates_inline_one() {
        let long_summary = "段".repeat(400);
        let part = compaction_message_part(
            meta("m3:compaction", "m3"),
            &json!({"status": "completed", "reason": "auto", "summary": long_summary}),
        );
        assert_eq!(part.text.as_deref().map(str::chars).map(|c| c.count()), Some(400));
        let inline = part.summary.expect("summary");
        assert_eq!(inline.chars().count(), 203, "200 字 + 省略号");
        assert!(inline.ends_with("..."));
    }

    #[test]
    fn failed_compaction_maps_status_and_error_message() {
        let part = compaction_message_part(
            meta("m4:compaction", "m4"),
            &json!({
                "status": "failed",
                "reason": "auto",
                "error": {"type": "provider.free-limit", "message": "Free usage limit reached", "status": 429}
            }),
        );
        assert_eq!(part.status.as_deref(), Some("failed"));
        assert_eq!(part.error.as_deref(), Some("Free usage limit reached"));
        assert_eq!(part.summary.as_deref(), Some("压缩失败"));
        assert!(part.text.is_none());

        let string_error = compaction_message_part(
            meta("m5:compaction", "m5"),
            &json!({"status": "failed", "error": "Compaction cancelled"}),
        );
        assert_eq!(string_error.error.as_deref(), Some("Compaction cancelled"));
    }

    #[test]
    fn missing_type_defaults_are_source_aware() {
        // v1 缺 type 仍按 text（保持 1.4.x 行为）；v2 缺 type 按 unknown。
        let v1 = map_part(meta("p1", "m1"), &json!({"text": "旧行"}));
        assert_eq!(v1.part_type, "text");
        assert_eq!(v1.text.as_deref(), Some("旧行"));

        let v2 = super::map_part_v2(meta("p2", "m1"), &json!({"text": "新块"}));
        assert_eq!(v2.part_type, "unknown");
        assert_eq!(v2.summary.as_deref(), Some("[unknown]"));
    }

    #[test]
    fn tool_missing_status_defaults_are_source_aware() {
        let v1 = map_part(meta("p1", "m1"), &json!({"type": "tool", "tool": "read"}));
        assert_eq!(v1.status.as_deref(), Some("completed"));
        assert_eq!(v1.tool_state.as_deref(), Some("completed"));

        let v2 = super::map_part_v2(
            meta("p2", "m1"),
            &json!({"type": "tool", "name": "read"}),
        );
        assert_eq!(v2.status.as_deref(), Some("unknown"));
        assert!(
            v2.tool_state.is_none(),
            "unknown 不在前端 toolState 白名单里"
        );
    }
}

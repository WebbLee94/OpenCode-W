//! v2 `content[]` → 前端 `PartDTO` 映射。
//!
//! v2 把 v1 的 `part` 行内联进 `session_message.data.content`，形状见真库：
//!
//! ```json
//! {"type":"tool","id":"call_...","name":"read",
//!  "state":{"status":"completed","input":{...},"content":[{"type":"text","text":"..."}]}}
//! ```
//!
//! 12 种 Part 的字段映射统一由 [`super::part_shape`] 提供（v1 / v2 / event
//! 共用），本模块只负责「消息级」组装：合成 ID、`data.text` 兜底、以及
//! v2 没有独立分片的 `step-finish`。
//!
//! 合成 ID 为 `<message_id>:<6 位序号>`（字典序 = 实际顺序），合成的
//! `step-finish` 用 `<message_id>:step-finish`，因此永远排在内容块之后。
//!
//! `state.content` / `state.metadata` / `state.error` 都可能缺失，全部按
//! `Option` 处理（夹具覆盖了 error 无 `content` 键的情况）。

use serde_json::Value;

use crate::commands::messages::PartDTOOut;
use crate::models::dto::PartTokens;

use super::part_shape::{self, PartMeta, SUMMARY_LIMIT};

/// 消息级组装选项。
///
/// `synthesize_step_finish` 为 false 时不再补 v2 的合成 step-finish：消息详情
/// 接入 event 适配器后，event 已经提供了该消息的 step-finish，保留合成会
/// 出现两个「步骤结束」气泡（ADR 0014）。
#[derive(Debug, Clone, Copy)]
pub struct MapOptions {
    pub synthesize_step_finish: bool,
}

impl Default for MapOptions {
    fn default() -> Self {
        Self {
            synthesize_step_finish: true,
        }
    }
}

/// 把一条 v2 消息翻译成逻辑内容块列表。
///
/// - `content[]` 存在时逐块映射；
/// - 没有 `content[]` 但有 `data.text` 时（v2 的 `user` / `system` / `synthetic`
///   / `compaction` 消息就是这样存的）合成一个 `text` 块，保持与 v1
///   「用户文本在 part 里」一致的内容块口径；
/// - `assistant` 消息额外合成一个 `step-finish` 逻辑块（v2 没有该分片）。
#[allow(dead_code)]
pub fn map_message(
    message_id: &str,
    session_id: &str,
    message_type: &str,
    data: &Value,
) -> Vec<PartDTOOut> {
    map_message_with_blocks(
        message_id,
        session_id,
        message_type,
        data,
        super::content::inline_blocks(data).as_slice(),
    )
}

/// 与 [`map_message`] 相同，但内容块由调用方通过统一取块层
/// （[`super::content::resolve_blocks`]）提供。
///
/// - `blocks` 非空时逐块映射（session_part 或内联 content[]）；
/// - `blocks` 为空时退回 `data.text` 合成一个 text 块（用户消息路径）；
/// - assistant 消息额外合成 `step-finish`（token/cost 挂在 `data` 上）。
///
/// 这是「默认语义」：fork 指纹等既有调用点必须保持与 1.4.x 完全一致。
pub fn map_message_with_blocks(
    message_id: &str,
    session_id: &str,
    message_type: &str,
    data: &Value,
    blocks: &[Value],
) -> Vec<PartDTOOut> {
    map_message_with_blocks_opts(
        message_id,
        session_id,
        message_type,
        data,
        blocks,
        MapOptions::default(),
    )
}

/// [`map_message_with_blocks`] 的可配置版本，仅供消息详情展示使用。
pub fn map_message_with_blocks_opts(
    message_id: &str,
    session_id: &str,
    message_type: &str,
    data: &Value,
    blocks: &[Value],
    options: MapOptions,
) -> Vec<PartDTOOut> {
    let mut parts = Vec::new();

    if !blocks.is_empty() {
        for (index, block) in blocks.iter().enumerate() {
            parts.push(map_block(message_id, session_id, index + 1, block));
        }
    } else if let Some(text) = data.get("text").and_then(Value::as_str) {
        if !text.is_empty() {
            let mut part = PartDTOOut::new(
                &synthetic_id(message_id, 1),
                message_id,
                session_id,
                String::from("text"),
                data_size(None),
            );
            part.text = Some(text.to_string());
            part.summary = part_shape::truncate_with_ellipsis(text, SUMMARY_LIMIT);
            part.time = part_shape::time_range(data.get("time"));
            parts.push(part);
        }
    }

    if message_type == "assistant" && options.synthesize_step_finish {
        parts.push(step_finish(message_id, session_id, data));
    }

    parts
}

/// 消息正文（`MessageDetailDTO.content`）：拼接 `content[]` 的 text 块，
/// 否则退回 `data.text`，最后兜底整段 JSON —— 与原 v1 的「尽量给出可读正文」
/// 语义一致。
#[allow(dead_code)]
pub fn message_text(data: &Value) -> String {
    message_text_from_blocks(data, super::content::inline_blocks(data).as_slice())
}

/// 与 [`message_text`] 相同，但正文块由统一取块层提供。
pub fn message_text_from_blocks(data: &Value, blocks: &[Value]) -> String {
    let texts: Vec<&str> = blocks
        .iter()
        .filter(|block| block.get("type").and_then(Value::as_str) == Some("text"))
        .filter_map(|block| block.get("text").and_then(Value::as_str))
        .collect();
    if !texts.is_empty() {
        return texts.join("\n\n");
    }
    if let Some(text) = data.get("text").and_then(Value::as_str) {
        return text.to_string();
    }
    serde_json::to_string_pretty(data).unwrap_or_default()
}

fn map_block(message_id: &str, session_id: &str, index: usize, block: &Value) -> PartDTOOut {
    part_shape::map_part_v2(
        PartMeta {
            id: &synthetic_id(message_id, index),
            message_id,
            session_id,
            data_size: data_size(Some(block)),
        },
        block,
    )
}

/// 合成的 `step-finish` 逻辑块：v2 把 token/cost 挂在 assistant 消息上，
/// 没有独立分片，这里按 v1 语义补齐 `tokens` / `cost` / `reason`。
///
/// 公开给消息详情：event 补丁**实际**没能插入 step-finish 时（载荷被裁剪 /
/// 回查失败），由详情回退到这一个合成块，避免「索引说有、apply 失败、
/// 结果两边都没有」。
pub(crate) fn synthetic_step_finish(
    message_id: &str,
    session_id: &str,
    data: &Value,
) -> PartDTOOut {
    step_finish(message_id, session_id, data)
}

fn step_finish(message_id: &str, session_id: &str, data: &Value) -> PartDTOOut {
    let mut part = PartDTOOut::new(
        &format!("{message_id}:step-finish"),
        message_id,
        session_id,
        String::from("step-finish"),
        0,
    );

    let reason = data
        .get("finish")
        .and_then(Value::as_str)
        .unwrap_or("completed")
        .to_string();
    part.reason = Some(reason.clone());
    part.status = Some(reason.clone());
    part.cost = data.get("cost").and_then(Value::as_f64);
    part.time = part_shape::time_range(data.get("time"));

    match data.get("tokens").filter(|tokens| tokens.is_object()) {
        Some(tokens) => {
            let cache_nested = tokens.get("cache").filter(|cache| cache.is_object());
            let cache_read = cache_nested
                .and_then(|cache| cache.get("read"))
                .or_else(|| tokens.get("cache_read"))
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let cache_write = cache_nested
                .and_then(|cache| cache.get("write"))
                .or_else(|| tokens.get("cache_write"))
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let input = tokens.get("input").and_then(Value::as_i64).unwrap_or(0);
            let output = tokens.get("output").and_then(Value::as_i64).unwrap_or(0);
            let reasoning = tokens.get("reasoning").and_then(Value::as_i64).unwrap_or(0);
            let total = input + output + reasoning + cache_read + cache_write;

            let mut summary = Vec::new();
            if input != 0 {
                summary.push(format!("in {input}"));
            }
            if output != 0 {
                summary.push(format!("out {output}"));
            }
            part.summary = Some(format!(
                "Step finished: {} ({})",
                reason,
                summary.join("/")
            ));
            part.tokens = Some(PartTokens {
                input,
                output,
                reasoning,
                cache_read,
                cache_write,
                total: Some(total),
            });
        }
        None => {
            part.summary = Some(format!("Step finished: {reason}"));
        }
    }

    part
}

pub fn synthetic_id(message_id: &str, index: usize) -> String {
    format!("{message_id}:{index:06}")
}

fn data_size(block: Option<&Value>) -> i64 {
    block
        .and_then(|block| serde_json::to_string(block).ok())
        .map(|json| json.len() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{map_message, message_text};

    #[test]
    fn text_and_reasoning_blocks_map_directly_with_stable_ids() {
        let data = json!({
            "content": [
                {"type": "reasoning", "text": "先确认入口", "time": {"created": 10, "completed": 20}},
                {"type": "text", "text": "结论：入口在 db.rs"}
            ]
        });

        let parts = map_message("msg_1", "ses_1", "assistant", &data);

        // 两个内容块 + 合成的 step-finish
        assert_eq!(parts.len(), 3);
        assert_eq!(parts[0].id, "msg_1:000001");
        assert_eq!(parts[0].part_type, "reasoning");
        assert_eq!(parts[0].text.as_deref(), Some("先确认入口"));
        assert_eq!(parts[0].time.as_ref().and_then(|t| t.start), Some(10));
        assert_eq!(parts[0].time.as_ref().and_then(|t| t.end), Some(20));

        assert_eq!(parts[1].id, "msg_1:000002");
        assert_eq!(parts[1].part_type, "text");
        assert_eq!(parts[1].text.as_deref(), Some("结论：入口在 db.rs"));
        assert_eq!(parts[1].summary.as_deref(), Some("结论：入口在 db.rs"));

        assert_eq!(parts[2].id, "msg_1:step-finish");
    }

    #[test]
    fn tool_block_maps_call_id_output_and_error_without_content() {
        let data = json!({
            "content": [
                {
                    "type": "tool",
                    "id": "call_ok",
                    "name": "read",
                    "state": {
                        "status": "completed",
                        "input": {"filePath": "/tmp/a.rs"},
                        "content": [{"type": "text", "text": "第一段"}, {"type": "text", "text": "第二段"}],
                        "metadata": {"bytes": 12}
                    }
                },
                {
                    "type": "tool",
                    "id": "call_err",
                    "name": "read",
                    "state": {
                        "status": "error",
                        "input": {"filePath": "/tmp/missing.rs"},
                        "error": {"type": "tool.execution", "message": "File not found"}
                    }
                }
            ]
        });

        let parts = map_message("msg_tool", "ses_1", "assistant", &data);

        let ok = &parts[0];
        assert_eq!(ok.call_id.as_deref(), Some("call_ok"));
        assert_eq!(ok.tool_name.as_deref(), Some("read"));
        assert_eq!(ok.tool_state.as_deref(), Some("completed"));
        assert_eq!(ok.output.as_deref(), Some("第一段\n第二段"));
        assert!(ok.input.as_deref().unwrap_or_default().contains("filePath"));
        assert!(ok.metadata.is_some());

        // error 分支没有 state.content：不得 panic，output 为空，error 有值
        let err = &parts[1];
        assert_eq!(err.tool_state.as_deref(), Some("error"));
        assert!(err.output.is_none());
        assert!(err
            .error
            .as_deref()
            .unwrap_or_default()
            .contains("File not found"));
    }

    #[test]
    fn unknown_block_type_is_passed_through_as_raw_json() {
        let data = json!({
            "content": [{"type": "future-block", "payload": {"nested": true}}]
        });

        let parts = map_message("msg_x", "ses_x", "user", &data);

        assert_eq!(parts.len(), 1, "user 消息不合成 step-finish");
        assert_eq!(parts[0].part_type, "future-block");
        assert_eq!(parts[0].summary.as_deref(), Some("[future-block]"));
        assert_eq!(
            parts[0]
                .metadata
                .as_ref()
                .and_then(|meta| meta.get("payload"))
                .and_then(|payload| payload.get("nested"))
                .and_then(|nested| nested.as_bool()),
            Some(true)
        );
    }

    #[test]
    fn assistant_message_synthesizes_step_finish_with_total_tokens() {
        let data = json!({
            "content": [{"type": "text", "text": "ok"}],
            "finish": "tool-calls",
            "cost": 0.0042,
            "tokens": {"input": 100, "output": 20, "reasoning": 5, "cache": {"read": 7, "write": 3}},
            "time": {"created": 100, "completed": 200}
        });

        let parts = map_message("msg_a", "ses_a", "assistant", &data);
        let finish = parts.last().expect("step-finish is appended");

        assert_eq!(finish.part_type, "step-finish");
        assert_eq!(finish.id, "msg_a:step-finish");
        assert_eq!(finish.reason.as_deref(), Some("tool-calls"));
        assert_eq!(finish.cost, Some(0.0042));
        let tokens = finish.tokens.as_ref().expect("tokens are mapped");
        assert_eq!(tokens.input, 100);
        assert_eq!(tokens.cache_read, 7);
        assert_eq!(tokens.cache_write, 3);
        assert_eq!(tokens.total, Some(135));
        assert_eq!(
            finish.summary.as_deref(),
            Some("Step finished: tool-calls (in 100/out 20)")
        );
    }

    #[test]
    fn assistant_message_without_tokens_still_gets_step_finish() {
        let data = json!({"content": [], "time": {"created": 1}});

        let parts = map_message("msg_plain", "ses_a", "assistant", &data);

        assert_eq!(parts.len(), 1);
        assert_eq!(parts[0].part_type, "step-finish");
        assert!(parts[0].tokens.is_none());
        assert_eq!(parts[0].reason.as_deref(), Some("completed"));
        assert_eq!(parts[0].summary.as_deref(), Some("Step finished: completed"));
    }

    #[test]
    fn message_without_content_array_falls_back_to_text_field() {
        let data = json!({"text": "旧表尾消息（迁移后 v1 客户端追加写入）", "time": {"created": 9}});

        let parts = map_message("msg_user", "ses_u", "user", &data);

        assert_eq!(parts.len(), 1);
        assert_eq!(parts[0].id, "msg_user:000001");
        assert_eq!(parts[0].part_type, "text");
        assert_eq!(
            parts[0].text.as_deref(),
            Some("旧表尾消息（迁移后 v1 客户端追加写入）")
        );
        assert_eq!(message_text(&data), "旧表尾消息（迁移后 v1 客户端追加写入）");
    }

    #[test]
    fn message_text_joins_text_blocks_and_ignores_reasoning() {
        let data = json!({
            "content": [
                {"type": "reasoning", "text": "思考"},
                {"type": "text", "text": "答案一"},
                {"type": "text", "text": "答案二"}
            ]
        });

        assert_eq!(message_text(&data), "答案一\n\n答案二");
    }
}

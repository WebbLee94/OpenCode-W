//! PartDTOOut 的测试替身：字段与生产 `commands/messages.rs` 逐字段一致。
//!
//! 为什么需要它：crate 是 bin-only，集成测试无法 import 生产 DTO。
//! 生产字段一旦增删而这里未同步，`part_shape.rs` 的赋值会直接编译失败，
//! 因此这里是「响亮失败」的漂移哨兵，而不是静默副本。

#![allow(dead_code)]

use serde::Serialize;

use crate::models::dto::{PartAttachment, PartTimeRange, PartTokens};

#[derive(Debug, Clone, Serialize)]
pub struct PartDTOOut {
    pub id: String,
    pub message_id: String,
    pub session_id: String,
    #[serde(rename = "type")]
    pub part_type: String,
    pub data_size: i64,

    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub synthetic: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ignored: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time: Option<PartTimeRange>,

    // ToolPart
    #[serde(skip_serializing_if = "Option::is_none", rename = "toolName")]
    pub tool_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "callID")]
    pub call_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "toolState")]
    pub tool_state: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<PartAttachment>>,

    // FilePart
    #[serde(skip_serializing_if = "Option::is_none", rename = "fileMime")]
    pub file_mime: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "fileName")]
    pub file_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "fileUrl")]
    pub file_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "fileSource")]
    pub file_source: Option<serde_json::Value>,

    // PatchPart
    #[serde(skip_serializing_if = "Option::is_none", rename = "patchHash")]
    pub patch_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "patchFiles")]
    pub patch_files: Option<Vec<String>>,

    // SnapshotPart
    #[serde(skip_serializing_if = "Option::is_none", rename = "snapshotData")]
    pub snapshot_data: Option<String>,

    // AgentPart
    #[serde(skip_serializing_if = "Option::is_none", rename = "agentName")]
    pub agent_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "agentSource")]
    pub agent_source: Option<serde_json::Value>,

    // StepStartPart
    #[serde(skip_serializing_if = "Option::is_none", rename = "stepSnapshot")]
    pub step_snapshot: Option<String>,

    // StepFinishPart
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cost: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tokens: Option<PartTokens>,

    // SubtaskPart
    #[serde(skip_serializing_if = "Option::is_none", rename = "subtaskPrompt")]
    pub subtask_prompt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "subtaskDescription")]
    pub subtask_description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "subtaskAgent")]
    pub subtask_agent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "subtaskModel")]
    pub subtask_model: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "subtaskCommand")]
    pub subtask_command: Option<String>,

    // RetryPart
    #[serde(skip_serializing_if = "Option::is_none", rename = "retryAttempt")]
    pub retry_attempt: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "retryError")]
    pub retry_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "retryTime")]
    pub retry_time: Option<i64>,
    /// canonical `error.statusCode`；`retryError` 保持字符串兼容旧前端。
    #[serde(skip_serializing_if = "Option::is_none", rename = "retryStatusCode")]
    pub retry_status_code: Option<i64>,
    /// canonical `error.isRetryable`；缺失表示上游未记录。
    #[serde(skip_serializing_if = "Option::is_none", rename = "retryRetryable")]
    pub retry_retryable: Option<bool>,

    // CompactionPart
    #[serde(skip_serializing_if = "Option::is_none", rename = "compactionAuto")]
    pub compaction_auto: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "compactionOverflow")]
    pub compaction_overflow: Option<bool>,
    /// 新版本 compaction 可能带 `tail_start_id`（保留对话起点），可选透传。
    #[serde(skip_serializing_if = "Option::is_none", rename = "compactionTailStartId")]
    pub compaction_tail_start_id: Option<String>,
}

impl PartDTOOut {
    pub(crate) fn new(
        id: &str,
        message_id: &str,
        session_id: &str,
        part_type: String,
        data_size: i64,
    ) -> Self {
        Self {
            id: id.to_string(),
            message_id: message_id.to_string(),
            session_id: session_id.to_string(),
            part_type,
            data_size,
            summary: None,
            metadata: None,
            text: None,
            synthetic: None,
            ignored: None,
            time: None,
            tool_name: None,
            call_id: None,
            tool_state: None,
            status: None,
            input: None,
            output: None,
            title: None,
            error: None,
            attachments: None,
            file_mime: None,
            file_name: None,
            file_url: None,
            file_source: None,
            patch_hash: None,
            patch_files: None,
            snapshot_data: None,
            agent_name: None,
            agent_source: None,
            step_snapshot: None,
            reason: None,
            cost: None,
            tokens: None,
            subtask_prompt: None,
            subtask_description: None,
            subtask_agent: None,
            subtask_model: None,
            subtask_command: None,
            retry_attempt: None,
            retry_error: None,
            retry_time: None,
            retry_status_code: None,
            retry_retryable: None,
            compaction_auto: None,
            compaction_overflow: None,
            compaction_tail_start_id: None,
        }
    }
}

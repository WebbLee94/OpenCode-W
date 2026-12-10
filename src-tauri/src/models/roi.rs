//! v1.7 ROI 与质量分析的 DTO。
//!
//! 全部跨 IPC 的结构使用 camelCase 序列化，与 `shared/types.ts` 手写镜像同步。
//! 骨架阶段（Task 1）只定义窗口、范围与各区块的占位结构；后续任务只**增加字段**、
//! 不改名，前端可以先按稳定的键名接骨架。

use serde::{Deserialize, Serialize};

use crate::compat::compat_report::CompatReport;
use crate::models::storage::StorageCapabilities;
use crate::schema::{SchemaInfo, SchemaMode};

/// 会话范围：只统计主会话，或包含全部子代理。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Root,
    All,
}

/// 样本量与分母（覆盖率 = `measured / total`）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Coverage {
    pub measured: i64,
    pub total: i64,
}

/// 当前统计窗口；`startMs` / `endMs` 为空表示该端不设限。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoiWindow {
    pub range: String,
    pub start_ms: Option<i64>,
    pub end_ms: Option<i64>,
}

/// 范围行：主会话 / 子代理总数，以及当前窗口内实际计入的会话与消息数。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScopeInfo {
    pub mode: String,
    pub root_sessions: i64,
    pub subagent_sessions: i64,
    pub counted_sessions: i64,
    pub messages: i64,
}

/// 测量状态：慢路径先返回 `computing`，前端轮询到 `ready` 后整体替换。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Measurement {
    Ready,
    Computing,
}

/// 某项指标不可用（缺表 / 缺列 / 旧版本），UI 显示原因而不是 0。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Unavailable {
    pub metric: String,
    pub reason: String,
}

// ─── 区块占位（后续任务只增字段，不改名） ─────────────────────────────────

/// 结果计数（记录值或推断值各一份）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutcomeCounts {
    pub succeeded: i64,
    pub failed: i64,
    pub interrupted: i64,
    pub unfinished: i64,
}

/// 结果区块（B1）：记录值（`session_v2.idle_outcome`）与推断值（窗口内最后
/// 一条 assistant 消息）分列，互不污染。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutcomesBlock {
    pub recorded: Coverage,
    pub inferred: Coverage,
    pub recorded_counts: OutcomeCounts,
    pub inferred_counts: OutcomeCounts,
}

/// 单个错误分类的聚合（用户语言分类，见设计 §5.3）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorTypeRow {
    pub kind: String,
    pub count: i64,
    pub sessions: i64,
    pub last_seen_ms: i64,
}

/// 错误趋势的一天（本地日期）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorDayRow {
    pub date: String,
    pub count: i64,
}

/// 重试口径：上游自动重试（`data.retry`）与 OpenCode 会话恢复
/// （`session_v2.resume_attempts`）分开统计。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetriesBlock {
    pub auto_retries: i64,
    pub resume_sessions: i64,
    pub resume_attempts: i64,
}

/// 错误与重试区块（B2）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorsBlock {
    pub total: i64,
    pub affected_sessions: i64,
    pub finish_coverage: Coverage,
    pub by_type: Vec<ErrorTypeRow>,
    pub by_day: Vec<ErrorDayRow>,
    pub retries: RetriesBlock,
}

/// 分位数（P50 / P90 / P95）；`estimated` 表示样本过大时使用了估算。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Percentiles {
    pub p50: f64,
    pub p90: f64,
    pub p95: f64,
    pub sample: i64,
    pub estimated: bool,
}

/// 单个模型（含 variant）的首 token 延迟。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelLatencyRow {
    pub model: String,
    pub provider: String,
    pub variant: String,
    pub ttft: Percentiles,
    pub sample: i64,
    pub sample_insufficient: bool,
}

/// 延迟区块（B3）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LatencyBlock {
    pub ttft: Percentiles,
    pub total: Percentiles,
    pub output_speed: Percentiles,
    pub ttft_coverage: Coverage,
    /// 最早记录 `firstToken` 的消息时间（毫秒），用于「数据起始」说明。
    pub data_since_ms: Option<i64>,
    pub by_model: Vec<ModelLatencyRow>,
    /// 消息级 variant 缺失、回退到会话级 `session_v2.model` 的会话数。
    pub fallback_sessions: i64,
}

/// 成本按结果分片；`share` 为占总成本的比例（0–1）。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CostSlice {
    pub outcome: String,
    pub amount: f64,
    pub share: f64,
}

/// 子代理成本独立行：`scope = root` 时不在总成本内，`scope = all` 时是其中一部分。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubagentCostLine {
    pub amount: f64,
    pub share_of_all: f64,
    pub in_scope: bool,
}

/// 会话成本与消息成本的对账。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reconciliation {
    pub session_sum: f64,
    pub message_sum: f64,
    pub delta: f64,
    pub sessions_checked: i64,
    pub mismatched_sessions: i64,
    pub max_session_delta: f64,
}

/// 成本区块（B5）：`$` 一律来自 assistant 消息的 `cost`，会话成本只用于对账。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CostBlock {
    pub total: f64,
    /// 固定四片：`succeeded` / `failed` / `interrupted` / `unfinished`，互斥且可加总。
    pub by_outcome: Vec<CostSlice>,
    /// 仅 `failed` 会话的成本（不含中断）。
    pub failed_waste: f64,
    /// 中断会话的成本，等于 `byOutcome` 中 `interrupted` 分片的金额。
    pub interrupted_cost: f64,
    pub error_message_cost: f64,
    pub free_messages: i64,
    pub unused_messages: i64,
    pub subagent: SubagentCostLine,
    pub reconciliation: Reconciliation,
}

/// variant 对比行（B4）：`success_rate` 为 0–1 比例。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VariantRow {
    pub model: String,
    pub provider: String,
    pub variant: String,
    pub sessions: i64,
    pub messages: i64,
    pub outcomes: Coverage,
    pub success_rate: f64,
    pub ttft_p50: f64,
    pub avg_output: f64,
    pub cost: f64,
    pub sample_insufficient: bool,
}

/// 模型对比行（B4）：按 `model.id + provider` 聚合，不拆 variant。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelRow {
    pub model: String,
    pub provider: String,
    pub sessions: i64,
    pub messages: i64,
    pub cost: f64,
    pub ttft_p50: f64,
    pub sample_insufficient: bool,
}

/// 工具调用来源构成（按调用数）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolSources {
    /// 来自 `session_part` 新表的调用数。
    pub new_table: i64,
    /// 来自消息内联 `content[]` 的调用数。
    pub inline: i64,
}

/// 单个工具的可靠性。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolRow {
    pub name: String,
    pub calls: i64,
    pub errors: i64,
    pub error_rate: f64,
}

/// 按模型拆分的工具可靠性。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolModelRow {
    pub model: String,
    pub provider: String,
    pub calls: i64,
    pub errors: i64,
    pub error_rate: f64,
}

/// 工具调用的每日趋势。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolDayRow {
    pub date: String,
    pub calls: i64,
    pub errors: i64,
}

/// 工具可靠性区块（B6）。
///
/// 来源优先级按会话：有 `session_part` 行的会话只用新表，否则只解析内联
/// `content[]`；同一会话不双计。不读 `event` 表。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolsBlock {
    pub calls: i64,
    pub completed: i64,
    pub errors: i64,
    pub running: i64,
    /// `errors / (completed + errors)`；running 不进分母。
    pub error_rate: f64,
    pub sources: ToolSources,
    pub by_tool: Vec<ToolRow>,
    pub by_model: Vec<ToolModelRow>,
    pub by_day: Vec<ToolDayRow>,
}

/// 子代理的父会话汇总。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParentRow {
    pub parent_id: String,
    pub cost: f64,
    pub sessions: i64,
}

/// 子代理区块（B7）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubagentsBlock {
    pub sessions: i64,
    pub cost: f64,
    pub cost_share: f64,
    pub max_depth: i64,
    pub top_parents: Vec<ParentRow>,
}

/// 下钻会话行。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoiSessionRow {
    pub session_id: String,
    pub title: String,
    pub last_active_ms: i64,
    pub outcome: String,
    /// `recorded` / `inferred`。
    pub outcome_source: String,
    pub ttft_ms: f64,
    pub total_ms: f64,
    pub cost: f64,
    pub messages: i64,
    pub errors: i64,
    pub tool_calls: i64,
}

/// 下钻会话分页。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoiSessionPage {
    pub rows: Vec<RoiSessionRow>,
    pub total: i64,
}

/// OpenCode 版本分布（Doctor 的 `opencodeVersions`）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpencodeVersionRow {
    pub version: String,
    pub sessions: i64,
}

/// Doctor 指标覆盖摘要。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DoctorCoverage {
    pub outcomes: Coverage,
    pub ttft: Coverage,
    pub variant_fallback_sessions: i64,
    pub tool_sources: ToolSources,
}

/// Doctor 原始计数。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DoctorRaw {
    pub unknown_part_types: i64,
    pub unknown_message_types: i64,
    pub scan_ms: i64,
    pub cache_hit: bool,
    pub last_computed_ms: i64,
}

/// Doctor 诊断报告（C2）。
///
/// `json` 是脱敏后的诊断 JSON（白名单投影，可直接粘贴到 Issue）：
/// 只含 `schemaId/mode/opencodeVersions/capabilities/coverage/reconciliation/raw`，
/// 不含路径、标题、会话 id 或错误原文。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DoctorReport {
    pub schema: SchemaInfo,
    pub capabilities: StorageCapabilities,
    pub compat: CompatReport,
    pub coverage: DoctorCoverage,
    pub reconciliation: Reconciliation,
    pub raw: DoctorRaw,
    pub json: String,
    /// 版本分布只用于生成 `json`，不单独跨 IPC。
    #[serde(skip)]
    pub opencode_versions: Vec<OpencodeVersionRow>,
}

fn schema_id(mode: SchemaMode, has_session_part: bool) -> String {
    let base = match mode {
        SchemaMode::V1 => "opencode.v1",
        SchemaMode::V2Fresh => "opencode.v2",
        SchemaMode::V2Mixed => "opencode.v2-mixed",
        SchemaMode::Unsupported => "opencode.unsupported",
    };
    if mode.is_v2() && has_session_part {
        format!("{base}+session_part")
    } else {
        base.to_string()
    }
}

impl DoctorReport {
    /// 生成脱敏诊断 JSON：只做白名单投影，绝不直接序列化整个报告
    /// （`compat` / `schema` 里可能含路径、标题或错误原文）。
    pub fn sanitized_json(&self) -> String {
        let mode = serde_json::to_value(self.schema.mode).unwrap_or(serde_json::Value::Null);
        let payload = serde_json::json!({
            "schemaId": schema_id(self.schema.mode, self.capabilities.has_session_part),
            "mode": mode,
            "opencodeVersions": self.opencode_versions,
            "capabilities": self.capabilities,
            "coverage": self.coverage,
            "reconciliation": self.reconciliation,
            "raw": self.raw,
        });
        serde_json::to_string_pretty(&payload).unwrap_or_default()
    }

    #[cfg(test)]
    pub fn sample_for_test() -> Self {
        let schema = SchemaInfo {
            mode: SchemaMode::V2Fresh,
            migration_phase: crate::schema::MigrationPhase::Completed,
            has_legacy_tables: false,
            v2_session_count: 3,
            unsupported_reason: Some("/Users/me/secret/opencode.db 不可读".to_string()),
        };
        let capabilities = StorageCapabilities {
            mode: SchemaMode::V2Fresh,
            has_event: true,
            has_session_part: true,
            has_todo: false,
            has_project: true,
            has_fts: false,
            has_blob: false,
        };
        let compat = CompatReport {
            mode: SchemaMode::V2Fresh,
            has_session_part: true,
            content_source: crate::compat::compat_report::ContentSource::SessionPart,
            warnings: vec![crate::compat::compat_report::CompatWarning {
                code: "COMPAT_TEST",
                severity: crate::compat::compat_report::Severity::Warn,
                message: "session ses_abc title 无法读取：/Users/me/secret".to_string(),
                hint: Some("/Users/me/secret".to_string()),
            }],
            elapsed_ms: 3,
            checked_at: 1,
        };
        let coverage = DoctorCoverage {
            outcomes: Coverage {
                measured: 2,
                total: 3,
            },
            ttft: Coverage {
                measured: 1,
                total: 3,
            },
            variant_fallback_sessions: 1,
            tool_sources: ToolSources {
                new_table: 4,
                inline: 5,
            },
        };
        let reconciliation = Reconciliation {
            session_sum: 1.0,
            message_sum: 1.0,
            delta: 0.0,
            sessions_checked: 3,
            mismatched_sessions: 0,
            max_session_delta: 0.0,
        };
        let raw = DoctorRaw {
            unknown_part_types: 0,
            unknown_message_types: 0,
            scan_ms: 12,
            cache_hit: true,
            last_computed_ms: 1,
        };
        let opencode_versions = vec![OpencodeVersionRow {
            version: "2.1.2".to_string(),
            sessions: 3,
        }];
        let mut report = DoctorReport {
            schema,
            capabilities,
            compat,
            coverage,
            reconciliation,
            raw,
            json: String::new(),
            opencode_versions,
        };
        report.json = report.sanitized_json();
        report
    }
}

/// `roi:snapshot` 的完整返回体。
///
/// 字段顺序即 JSON 键顺序：后续任务只填各 block 的字段，不调整这里的字段名。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoiSnapshot {
    pub generated_at_ms: i64,
    pub elapsed_ms: i64,
    pub measurement: Measurement,
    pub window: RoiWindow,
    pub scope: ScopeInfo,
    pub outcomes: OutcomesBlock,
    pub errors: ErrorsBlock,
    pub latency: LatencyBlock,
    pub cost: CostBlock,
    pub variants: Vec<VariantRow>,
    pub models: Vec<ModelRow>,
    pub tools: ToolsBlock,
    pub subagents: SubagentsBlock,
    /// 不可用的指标及原因；空数组表示全部可用。
    pub unavailable: Vec<Unavailable>,
}

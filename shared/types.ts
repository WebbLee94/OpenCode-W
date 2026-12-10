// IPC response wrapper type
export type IpcResult<T = unknown> =
  | { success: true; data: T }
  | { success: false; error: string }

// DTO type definitions shared between main and renderer processes

// Database statistics
export interface DatabaseStats {
  dbSize: number;              // bytes
  rootSessionCount: number;    // 根会话数:parent_id IS NULL
  childSessionCount: number;   // 子会话数:parent_id IS NOT NULL
  sessionCount: number;        // 根+子（合计,UI 已改为展示拆分值,保留字段以兼容老缓存）
  projectCount: number;
  partCount: number;
  freelistSize: number;        // bytes
  walSize: number;             // bytes
}

// Database dialect of the currently opened file.
//  - v1        : 只有旧 session/message/part 表
//  - v2        : 只有 session_v2/session_message 表
//  - v2-mixed  : v2 表与旧的冻结表并存（迁移后形态）
//  - unsupported: 缺少必需的表或列，后端拒绝打开
export type SchemaMode = 'v1' | 'v2' | 'v2-mixed' | 'unsupported'

// `kv['migration.v1-v2'].phase`
export type MigrationPhase = 'none' | 'running' | 'completed' | 'failed' | 'unknown'

// Returned by database:info — mirrors Rust SchemaInfoDTO
export interface SchemaInfoDTO {
  mode: SchemaMode
  migrationPhase: MigrationPhase
  hasLegacyTables: boolean
  v2SessionCount: number
  unsupportedReason: string | null
}

// 历史数据可见性提示（dashboard:older-data，1.5.0 T2-2 方案 B）
export interface OlderDataInfo {
  hasOlderData: boolean
  earliestDate: string | null
}

// 上游 DB 兼容巡检结果（database:compat-report，1.5.0 T2-1）
export type ContentSource = 'inline' | 'sessionPart' | 'mixed' | 'unknown'
export type CompatSeverity = 'info' | 'warn' | 'high'

export interface CompatWarning {
  code: string
  severity: CompatSeverity
  message: string
  hint: string | null
}

export interface CompatReport {
  mode: SchemaMode
  hasSessionPart: boolean
  contentSource: ContentSource
  warnings: CompatWarning[]
  elapsedMs: number
  checkedAt: number
}

// 存储归因（storage:*，v1.6.0）
export interface StorageCapabilities {
  mode: SchemaMode;
  hasEvent: boolean;
  hasSessionPart: boolean;
  hasTodo: boolean;
  hasProject: boolean;
  hasFts: boolean;
  hasBlob: boolean;
}

export type StorageMeasurement = 'fast' | 'computing' | 'exact';

export interface StorageCategory {
  key: string;
  label: string;
  bytes: number;
  sharePercent: number;
  available: boolean;
  detail?: string | null;
}

export interface StorageOverview {
  fileBytes: number;
  walBytes: number;
  totalBytes: number;
  freelistBytes: number;
  pageBytes: number;
  categories: StorageCategory[];
  measurement: StorageMeasurement;
  computedAt: number;
  partial: boolean;
  refreshing: boolean;
}

export interface StorageProjectRow {
  projectId?: string | null;
  projectName: string;
  sessionCount: number;
  messageBytes: number;
  partBytes: number;
  archiveBytes: number;
  totalBytes: number;
  drillable: boolean;
}

export interface StorageSessionRow {
  sessionId: string;
  title: string;
  projectId?: string | null;
  messageCount: number;
  messageBytes: number;
  partBytes: number;
  reclaimableBytes: number;
  archiveBytes: number;
  lastActive: number;
}

export interface StorageSessionPage {
  rows: StorageSessionRow[];
  total: number;
}

export interface StoragePartTypeRow {
  partType: string;
  source: string;
  count: number;
  uniqueBytes: number;
}

// ─── ROI 与质量分析（v1.7）───────────────────────────────────────────────
// 镜像 Rust `src-tauri/src/models/roi.rs`：字段一一对应，序列化为 camelCase。
// Rust 枚举 `Scope` / `Measurement` 在此命名为 RoiScope / RoiMeasurement，
// 避免与全局的其它 Scope 概念混淆。

/** 会话范围：只统计主会话（`root`），或包含全部子代理（`all`）。 */
export type RoiScope = 'root' | 'all'

/** 测量状态：慢路径先返回 `computing`，前端轮询到 `ready` 后整体替换。 */
export type RoiMeasurement = 'ready' | 'computing'

/** 样本量与分母（覆盖率 = measured / total）。 */
export interface Coverage {
  measured: number
  total: number
}

/** 当前统计窗口；startMs / endMs 为空表示该端不设限。 */
export interface RoiWindow {
  range: string
  startMs: number | null
  endMs: number | null
}

/** 范围行：主会话 / 子代理总数，以及当前窗口内实际计入的会话与消息数。 */
export interface ScopeInfo {
  mode: string
  rootSessions: number
  subagentSessions: number
  countedSessions: number
  messages: number
}

/** 某项指标不可用（缺表 / 缺列 / 旧版本）；UI 显示原因而不是 0。 */
export interface Unavailable {
  metric: string
  reason: string
}

/** 结果计数（记录值或推断值各一份）。 */
export interface OutcomeCounts {
  succeeded: number
  failed: number
  interrupted: number
  unfinished: number
}

/** 结果区块（B1）：记录值与推断值分列，互不污染。 */
export interface OutcomesBlock {
  recorded: Coverage
  inferred: Coverage
  recordedCounts: OutcomeCounts
  inferredCounts: OutcomeCounts
}

/** 单个错误分类的聚合（用户语言分类）。 */
export interface ErrorTypeRow {
  kind: string
  count: number
  sessions: number
  lastSeenMs: number
}

/** 错误趋势的一天（本地日期）。 */
export interface ErrorDayRow {
  date: string
  count: number
}

/** 重试口径：上游自动重试（data.retry）与 OpenCode 会话恢复分开统计。 */
export interface RetriesBlock {
  autoRetries: number
  resumeSessions: number
  resumeAttempts: number
}

/** 错误与重试区块（B2）。 */
export interface ErrorsBlock {
  total: number
  affectedSessions: number
  finishCoverage: Coverage
  byType: ErrorTypeRow[]
  byDay: ErrorDayRow[]
  retries: RetriesBlock
}

/** 分位数（P50 / P90 / P95）；estimated 表示样本过大时使用了估算。 */
export interface Percentiles {
  p50: number
  p90: number
  p95: number
  sample: number
  estimated: boolean
}

/** 单个模型（含 variant）的首 token 延迟。 */
export interface ModelLatencyRow {
  model: string
  provider: string
  variant: string
  ttft: Percentiles
  sample: number
  sampleInsufficient: boolean
}

/** 延迟区块（B3）。 */
export interface LatencyBlock {
  ttft: Percentiles
  total: Percentiles
  outputSpeed: Percentiles
  ttftCoverage: Coverage
  /** 最早记录 firstToken 的消息时间（毫秒），用于「数据起始」说明。 */
  dataSinceMs: number | null
  byModel: ModelLatencyRow[]
  /** 消息级 variant 缺失、回退到会话级的会话数。 */
  fallbackSessions: number
}

/** 成本按结果分片；share 为占总成本的比例（0–1）。 */
export interface CostSlice {
  outcome: string
  amount: number
  share: number
}

/** 子代理成本独立行：scope=root 时不在总成本内，scope=all 时是其中一部分。 */
export interface SubagentCostLine {
  amount: number
  shareOfAll: number
  inScope: boolean
}

/** 会话成本与消息成本的对账。 */
export interface Reconciliation {
  sessionSum: number
  messageSum: number
  delta: number
  sessionsChecked: number
  mismatchedSessions: number
  maxSessionDelta: number
}

/** 成本区块（B5）：$ 一律来自 assistant 消息的 cost，会话成本只用于对账。 */
export interface CostBlock {
  total: number
  /** 固定四片：succeeded / failed / interrupted / unfinished，互斥且可加总。 */
  byOutcome: CostSlice[]
  failedWaste: number
  interruptedCost: number
  errorMessageCost: number
  freeMessages: number
  unusedMessages: number
  subagent: SubagentCostLine
  reconciliation: Reconciliation
}

/** variant 对比行（B4）：successRate 为 0–1 比例。 */
export interface VariantRow {
  model: string
  provider: string
  variant: string
  sessions: number
  messages: number
  outcomes: Coverage
  successRate: number
  ttftP50: number
  avgOutput: number
  cost: number
  sampleInsufficient: boolean
}

/** 模型对比行（B4）：按 model.id + provider 聚合，不拆 variant。 */
export interface ModelRow {
  model: string
  provider: string
  sessions: number
  messages: number
  cost: number
  ttftP50: number
  sampleInsufficient: boolean
}

/** 工具调用来源构成（按调用数）。 */
export interface ToolSources {
  /** 来自 session_part 新表的调用数。 */
  newTable: number
  /** 来自消息内联 content[] 的调用数。 */
  inline: number
}

/** 单个工具的可靠性。 */
export interface ToolRow {
  name: string
  calls: number
  errors: number
  errorRate: number
}

/** 按模型拆分的工具可靠性。 */
export interface ToolModelRow {
  model: string
  provider: string
  calls: number
  errors: number
  errorRate: number
}

/** 工具调用的每日趋势。 */
export interface ToolDayRow {
  date: string
  calls: number
  errors: number
}

/** 工具可靠性区块（B6）：同一会话只取一种来源，不读 event 表。 */
export interface ToolsBlock {
  calls: number
  completed: number
  errors: number
  running: number
  /** errors / (completed + errors)；running 不进分母。 */
  errorRate: number
  sources: ToolSources
  byTool: ToolRow[]
  byModel: ToolModelRow[]
  byDay: ToolDayRow[]
}

/** 子代理的父会话汇总。 */
export interface ParentRow {
  parentId: string
  cost: number
  sessions: number
}

/** 子代理区块（B7）。 */
export interface SubagentsBlock {
  sessions: number
  cost: number
  costShare: number
  maxDepth: number
  topParents: ParentRow[]
}

/** 下钻会话行。 */
export interface RoiSessionRow {
  sessionId: string
  title: string
  lastActiveMs: number
  outcome: string
  /** `recorded` / `inferred`。 */
  outcomeSource: string
  ttftMs: number
  totalMs: number
  cost: number
  messages: number
  errors: number
  toolCalls: number
}

/** 下钻会话分页。 */
export interface RoiSessionPage {
  rows: RoiSessionRow[]
  total: number
}

/** OpenCode 版本分布（Doctor 的 opencodeVersions）。 */
export interface OpencodeVersionRow {
  version: string
  sessions: number
}

/** Doctor 指标覆盖摘要。 */
export interface DoctorCoverage {
  outcomes: Coverage
  ttft: Coverage
  variantFallbackSessions: number
  toolSources: ToolSources
}

/** Doctor 原始计数。 */
export interface DoctorRaw {
  unknownPartTypes: number
  unknownMessageTypes: number
  scanMs: number
  cacheHit: boolean
  lastComputedMs: number
}

/**
 * Doctor 诊断报告（C2）。
 *
 * `json` 是脱敏后的诊断 JSON（白名单投影，可直接粘贴到 Issue）：
 * 只含 schemaId/mode/opencodeVersions/capabilities/coverage/reconciliation/raw，
 * 不含路径、标题、会话 id 或错误原文。
 */
export interface DoctorReport {
  schema: SchemaInfoDTO
  capabilities: StorageCapabilities
  compat: CompatReport
  coverage: DoctorCoverage
  reconciliation: Reconciliation
  raw: DoctorRaw
  json: string
}

/** `roi:snapshot` 的完整返回体。 */
export interface RoiSnapshot {
  generatedAtMs: number
  elapsedMs: number
  measurement: RoiMeasurement
  window: RoiWindow
  scope: ScopeInfo
  outcomes: OutcomesBlock
  errors: ErrorsBlock
  latency: LatencyBlock
  cost: CostBlock
  variants: VariantRow[]
  models: ModelRow[]
  tools: ToolsBlock
  subagents: SubagentsBlock
  /** 不可用的指标及原因；空数组表示全部可用。 */
  unavailable: Unavailable[]
}

// Database health info returned by database:health
export interface HealthInfo {
  ok: boolean;
  pageCount: number;
  freelistPages: number;
  walSize: number;             // bytes
  dbSize: number;              // bytes
  currentPath: string | null;
  error?: string | null;
}

export interface IntegrityCheckResult {
  ok: boolean;
  result: string | null;
  error?: string | null;
}

// Token statistics
export interface TokenStats {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheRead: number;
  cacheWrite: number;
  estimatedCost: number;
  cacheHitRate: number;    // percentage, 0-100, cacheRead / (cacheRead + inputTokens) * 100
}

// Tool ranking
export interface ToolRanking {
  toolName: string;
  count: number;
}

// Skill usage
export interface SkillUsage {
  skillName: string;
  count: number;
}

// Token group data point (for grouped token stats)
export interface TokenGroupDataPoint {
  period: string;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheRead: number;
  cacheWrite: number;
  estimatedCost: number;
}

// 趋势图通用数据点（时间 + 值 + 可选标签）
export interface TrendDataPoint2 {
  date: string;         // YYYY-MM-DD
  value: number;
  label?: string;
}

// 会话创建趋势 — 按天的会话计数
export interface SessionTrendItem extends TrendDataPoint2 {
  count: number;
}

// 成本趋势 — 按天的成本总和
export interface CostTrendItem extends TrendDataPoint2 {
  totalCost: number;
}

// 消息活跃度趋势 — 按天的消息计数
export interface MessageTrendItem extends TrendDataPoint2 {
  count: number;
}

// Time range filter
export interface TimeRange {
  startDate: string;  // ISO "2026-05-01"
  endDate: string;    // ISO "2026-05-22"
}

// Session DTOs
export interface SessionDTO {
  id: string;
  title: string;
  directory?: string;
  model?: string;
  agent?: string;
  project_id?: string;
  msg_count: number;
  total_tokens: number;
  data_size: number;       // bytes
  tokens_input: number;
  tokens_output: number;
  tokens_reasoning: number;
  tokens_cache_read: number;
  tokens_cache_write: number;
  time_created: number;    // ms timestamp
  time_updated: number;    // ms timestamp
  cost?: number;
  childCount?: number;
  /**
   * 父会话 id（根会话为 undefined）。
   *
   * 清理预览要靠它做「父子归属」：取消勾选父会话时，前端需要知道哪些行是
   * 它的子会话（`childSessionIds` 只说明「是子会话」，说不出属于谁）。
   *
   * 不填的调用点保持缺省（字段可选，向后兼容）。
   */
  parentId?: string;
}

export interface SessionDetailDTO extends SessionDTO {
  tokenStats: TokenStats;
  toolRanking: ToolRanking[];
  skillRanking: SkillUsage[];
}

export interface SessionMoveFilter { sessionIds: string[]; directory: string; }

export interface SessionFilter {
  search?: string;
  projectId?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
  startDate?: string;
  endDate?: string;
  parentFilter?: 'root' | 'all' | 'children';
}

// Message DTOs
export interface MessageDTO {
  id: string;
  session_id: string;
  role: 'user' | 'assistant' | 'tool' | 'system';
  data_size: number;       // bytes
  time_created: number;    // ms timestamp
  content?: string;        // truncated preview (max 300 chars)
}

export interface MessageDetailDTO extends MessageDTO {
  content: string;         // raw message content
  parts: PartDTO[];
}

export interface MessageFilter {
  sessionId: string;
  page?: number;
  pageSize?: number;
}

export interface MessageListByParentFilter {
  parentSessionId?: string;
  childSessionIds?: string[];
  page?: number;
  pageSize?: number;
}

// Search result
export interface SearchResult {
  id: string;
  session_id: string;
  content: string;
  session_title: string;
  time_created: number;
}

// ─── 全文搜索索引（FTS5 sidecar）─────────────────────────────────────────
// 索引与 OpenCode 库完全分离，存放于 app_data_dir/search-index-v1.sqlite。
// state: none（从未构建）/ building（后台构建中）/ ready / error（回退 LIKE）

export type SearchIndexState = 'none' | 'building' | 'ready' | 'error'

export interface SearchIndexStatus {
  state: SearchIndexState
  /** 已处理的消息行数（进度分子） */
  indexed: number
  /** 待处理的消息行数（进度分母） */
  total: number
  /** 已索引的最大 time_created（毫秒），0 表示尚未建立水位 */
  watermark: number
  error: string | null
}

/** 事件 search:index-progress 的负载 */
export interface SearchIndexProgress {
  indexed: number
  total: number
  /** rebuild / incremental / v2 / legacy / prune / done */
  phase: string
}

// Part DTO — 覆盖 OpenCode canonical Part union 全部 12 种
export type PartType =
  | 'text' | 'reasoning' | 'tool'
  | 'file' | 'patch' | 'snapshot' | 'agent'
  | 'step-start' | 'step-finish'
  | 'subtask' | 'retry' | 'compaction';

// Canonical token 嵌套结构（与 OpenCode 一致）
// 当前 PartDTO.tokens 仍为 flat（cache_read/cache_write）以兼容 ConversationView / Messages 渲染端
// 未来渲染端重构时可按 canonical 形式扩展
export interface PartTimeRange {
  start?: number;
  end?: number;
}

export interface PartFileSourceDTO {
  type: 'file' | 'symbol' | 'resource';
  path?: string;
  range?: unknown;
  name?: string;
  kind?: number;
  clientName?: string;
  uri?: string;
  text?: { value: string; start: number; end: number };
}

export interface PartDTO {
  // 基础字段
  id: string;
  message_id: string;
  session_id: string;
  type: PartType;
  data_size: number;

  // 通用可选字段
  summary?: string;             // 一行摘要
  metadata?: Record<string, unknown>;  // 通用元数据（text/reasoning/tool）

  // TextPart
  text?: string;                // 完整文本
  synthetic?: boolean;
  ignored?: boolean;
  time?: PartTimeRange;

  // ReasoningPart
  // (复用 text/metadata/time)

  // ToolPart
  toolName?: string;            // 工具名（canonical `tool` 字段）
  callID?: string;              // 工具调用 ID（canonical `callID` 字段）
  toolState?: 'pending' | 'running' | 'completed' | 'error';  // 规范化状态
  status?: string;              // 状态字符串（tool/step-finish 通用）
  input?: string;               // JSON string
  output?: string;              // JSON string
  title?: string;               // 完成态标题
  error?: string;               // 错误态错误信息
  attachments?: { mime: string; url: string; filename?: string }[];  // 附件

  // FilePart
  fileMime?: string;
  fileName?: string;
  fileUrl?: string;
  fileSource?: PartFileSourceDTO;

  // PatchPart
  patchHash?: string;
  patchFiles?: string[];

  // SnapshotPart
  snapshotData?: string;

  // AgentPart
  agentName?: string;
  agentSource?: { value: string; start: number; end: number };

  // StepStartPart
  stepSnapshot?: string;        // canonical 字符串 variant

  // StepFinishPart
  reason?: string;
  cost?: number;
  tokens?: {                    // flat 结构（cache_read/cache_write），与渲染端兼容
    input: number;
    output: number;
    reasoning: number;
    cache_read: number;
    cache_write: number;
    total?: number;             // v1 step-finish 自带；v2 由兼容层相加
  };

  // SubtaskPart
  subtaskPrompt?: string;
  subtaskDescription?: string;
  subtaskAgent?: string;
  subtaskModel?: { providerID: string; modelID: string };
  subtaskCommand?: string;

  // RetryPart
  retryAttempt?: number;
  retryError?: string;
  retryTime?: number;
  /** canonical `error.statusCode`；`retryError` 仍是字符串，保持旧前端兼容 */
  retryStatusCode?: number;
  /** canonical `error.isRetryable`；缺失表示上游未记录 */
  retryRetryable?: boolean;

  // CompactionPart
  compactionAuto?: boolean;
  compactionOverflow?: boolean;
  /** 新版本 compaction 的 `tail_start_id`（保留对话起点） */
  compactionTailStartId?: string;
}

// Cleanup DTOs

// 清理/删除的两侧明细：「v2 数据」与「旧版副本」。
// Q-02 = A 决定删除时两套表都要清，因此预览必须分列两侧。
// v1 库只有旧表，v2 侧恒为 null（v1 输出逐字不变）。
export interface CleanupSideDTO {
  sessionCount: number;   // 会话行数
  messageCount: number;   // 消息行数（同 id 消息只在 v2 侧计一次）
  partCount: number;      // 内容块数：v2 侧 = 消息行数（v2 无 part 表），旧版侧 = part 行数
  estimatedSize: number;  // bytes
}

export interface CleanupPreviewDTO {
  sessionCount: number;
  messageCount: number;
  partCount: number;
  estimatedSize: number;   // bytes
  /** 历史归档（event 表）字节数：仅目标会话事件；与 estimatedSize（message+part）分列 */
  archiveBytes: number;
  sessions: SessionDTO[];
  /**
   * 结果里的子会话 id（父会话也在结果里）。
   *
   * 子会话不能单独取消勾选：v2 删除父会话会连带删掉整棵子树，只保留子会话
   * 会留下 parent_id 悬空的孤儿（会话页只显示根会话，孤儿会凭空消失）。
   * 前端据此把这些行置灰，只允许取消父会话。
   *
   * v1 不递归（删父不动子），没有孤儿问题，因此恒为空数组。
   */
  childSessionIds: string[];
  v2?: CleanupSideDTO | null;       // v2 数据明细（v2 / 混合库才有）
  legacy?: CleanupSideDTO | null;   // 旧版副本明细（混合库才有）
}

export interface CleanupResultDTO {
  deletedSessions: number;
  deletedMessages: number;
  deletedParts: number;
  freedBytes: number;
  vacuumBefore: number;
  vacuumAfter: number;
  vacuumError?: string | null;      // VACUUM 失败原因（删除已生效，仅空间未回收）
  v2?: CleanupSideDTO | null;       // v2 侧删除计数
  legacy?: CleanupSideDTO | null;   // 旧版副本侧删除计数
}

export type CleanupStrategy = 'time' | 'size' | 'project';

export interface CleanupFilter {
  strategy: CleanupStrategy;
  days?: number;
  sizeMB?: number;
  projectId?: string;
  customWhere?: string;
  excludedSessionIds?: string[];
}

// Backup DTO
export interface BackupDTO {
  fileName: string;
  filePath: string;
  fileSize: number;
  createdAt: string;
}

// Backup preview with content counts
export interface BackupPreviewDTO extends BackupDTO {
  sessionCount: number;
  messageCount: number;
  partCount: number;
  /**
   * 备份是不是 v2 数据库：v2 备份没有 part 表，part_count 的语义是
   * session_message 行数（与仪表盘口径一致），前端据此不展示 Part 行。
   *
   * 后端始终返回该字段（无法探测时按 false 处理）；保持可选是为了兼容
   * 旧后端：字段缺失时按 v1 处理。
   */
  isV2?: boolean;
}

// Todo DTOs
export interface TodoDTO {
  session_id: string;
  position: number;
  content: string;
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled';
  priority: 'high' | 'medium' | 'low';
  time_created: number;
  time_updated: number;
  session_title: string;  // JOIN session.title
}

// 父子会话合并查询过滤条件
// 当 childSessionIds 为空数组或省略时,只查询父会话的 todos
export interface TodoFilterByParent {
  parentSessionId: string;
  childSessionIds?: string[];
}

// Session Share DTO
export interface SessionShareDTO {
  session_id: string;
  // v1 由 session_share 表提供；v2 只有 share_url，因此这两个字段可为 null
  id?: string | null;
  secret?: string | null;
  url: string;
  time_created: number;
}

// ─── Route B: Model & Provider Stats ─────────────────────────────────────

export interface ModelRankingItem {
  model: string
  tokenCount: number
  totalCost: number
}

export interface ProviderStatsItem {
  provider: string
  tokenCount: number
  totalCost: number
}

/**
 * 排行未覆盖到的 token（没有归属到任何模型 / 服务商）。
 *
 * 真库里存在**没有 model 字段**的会话（`session_v2.model` 为 NULL）：它们的
 * token 会进入概览卡的「Token 合计」，却不进入模型排行，用户对比排行与
 * 概览合计时对不上又无从解释。后端把这段差额**如实算出来**交给前端展示。
 *
 * ⚠️ 它**不是**「总数 − 排行合计」：排行是 TOP 10，模型超过 10 个时排行
 * 合计不含第 11 名及以后。所以「排行合计 + 缺口」≠ 概览 Token 合计，
 * 文案不能写成「排行未覆盖的全部 token」。
 *
 * ⚠️ 模型缺口与服务商缺口是**两组不相交**的 token，不能相加、不能互相替代：
 *   - 模型缺口 = 完全没有 model 记录的会话（不进模型排行）
 *   - 服务商缺口 = 有 model、但取不到 providerID 的会话（进模型排行、不进服务商统计）
 */
export interface RankingCoverageGap {
  /** 没有归属到任何模型（或服务商）的 token 合计 */
  tokenCount: number
  /** 涉及的会话数 */
  sessionCount: number
}

/**
 * `dashboard:modelRanking` 的返回体。
 *
 * 向后兼容：旧后端直接返回 `ModelRankingItem[]`（数组），前端两种形态都接受
 * （见 Dashboard.tsx 的 normalizeModelRanking）→ 新前端配旧后端不会崩，
 * 只是没有缺口说明。
 */
export interface ModelRankingResponse {
  items: ModelRankingItem[]
  /** 覆盖缺口；后端没有缺口（或旧库路径）时不返回该字段 → 前端整行不显示 */
  coverageGap?: RankingCoverageGap
}

/** `dashboard:providerStats` 的返回体（兼容说明同 ModelRankingResponse）。 */
export interface ProviderStatsResponse {
  items: ProviderStatsItem[]
  /** 覆盖缺口；后端没有缺口（或旧库路径）时不返回该字段 → 前端整行不显示 */
  coverageGap?: RankingCoverageGap
}

// ─── Route B: Project Ranking ──────────────────────────────────────────────

export interface ProjectRankingItem {
  project: string       // project folder name (last path segment)
  tokenCount: number
  totalCost: number
}

// === 版本更新 ===
export type UpdateState =
  | 'idle'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'installing'

/**
 * 「检查更新」的结果状态。
 *
 * 与 UpdateState（更新下载流程）分离：UpdateState 描述「已发现更新之后」的
 * 下载/安装进度，而 checkStatus 描述「这次检查得出了什么结论」。
 * 两者组合才能唯一确定设置页要呈现的状态文案。
 */
export type UpdateCheckStatus =
  | 'idle'        // 未检查
  | 'checking'    // 检查中
  | 'up-to-date'  // 已是最新版本
  | 'available'   // 有可用更新
  | 'failed'      // 检查失败

export interface UpdateInfo {
  version: string         // 远端版本号，semver
  releaseDate: string     // ISO 8601
  releaseNotes: string    // Markdown
  sizeBytes: number
}

export interface UpdateProgress {
  bytesPerSecond: number
  percent: number         // 0-100
  transferred: number
  total: number
}

/**
 * 更新相关错误的分类码。
 *
 * 注意：这里**不能**用「当前已是最新版本」作为任何错误的兜底文案 ——
 * 「已是最新」是 check() 返回 null 的成功结果，不是错误。
 */
export type UpdateErrorCode =
  | 'network'            // 网络 / 超时 / DNS / TLS
  | 'ratelimit'          // 被限流
  | 'manifest-missing'   // 远端更新清单 404 / 不可用
  | 'no-platform-asset'  // 清单里没有当前平台的产物
  | 'signature-failed'   // 签名校验失败
  | 'download-failed'    // 下载更新包失败
  | 'install-failed'     // 安装 / 重启失败
  | 'unknown'            // 无法归类

export interface UpdateErrorPayload {
  code: UpdateErrorCode
  message: string
}

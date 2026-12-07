import type { MessageDTO, MessageDetailDTO, PartDTO, SessionDetailDTO } from '../../shared/types'

/**
 * 会话详情 E2E 的 12 型合成数据。
 *
 * 只用于 `responsive`/`session-detail-768` 这类布局巡检：不含任何真实用户文本，
 * 所有值都带 `e2e` / `合成` 前缀，便于断言与审查。
 *
 * 为什么把 12 型放在**同一条 assistant 消息**上：
 *   - 预览 Tab 会按落点拆分：agent → 消息头 chip、snapshot → 消息尾、
 *     compaction → 上下文边界线、file → 附件带，其余进步骤时间线；
 *   - 解析 Tab 会逐 part 渲染表格行；
 *   - 一条消息即可同时覆盖两种视图，且不会因为分页/懒加载漏掉类型。
 */

export const SESSION_ID = 'ses_e2e_768'
export const MESSAGE_ID = 'msg_e2e_768'
export const MESSAGE_TIME = Date.UTC(2026, 0, 1, 0, 0, 0)

/**
 * 图片附件用内联 `data:image/png`（≤4MB），覆盖 v1.5.0 的「内联图片缩略图」策略；
 * 非图片或超限的 data URI 才走「无法预览」降级。1×1 PNG 足够验证固定尺寸与 alt。
 */
const ATTACHMENT_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1ZkAAAAASUVORK5CYII='

export const SESSION_DETAIL: SessionDetailDTO = {
  id: SESSION_ID,
  title: 'E2E 详情会话',
  directory: '/tmp/e2e-session',
  model: JSON.stringify({ providerID: 'anthropic', modelID: 'claude-e2e' }),
  agent: 'build',
  msg_count: 1,
  total_tokens: 8_670,
  data_size: 4_096,
  tokens_input: 7_777,
  tokens_output: 888,
  tokens_reasoning: 5,
  tokens_cache_read: 0,
  tokens_cache_write: 0,
  time_created: MESSAGE_TIME,
  time_updated: MESSAGE_TIME + 60_000,
  cost: 0.01,
  childCount: 0,
  tokenStats: {
    inputTokens: 7_777,
    outputTokens: 888,
    reasoningTokens: 5,
    cacheRead: 0,
    cacheWrite: 0,
    estimatedCost: 0.01,
    cacheHitRate: 0,
  },
  toolRanking: [{ toolName: 'e2e_tool', count: 1 }],
  skillRanking: [],
}

export const MESSAGE: MessageDTO = {
  id: MESSAGE_ID,
  session_id: SESSION_ID,
  role: 'assistant',
  data_size: 4_096,
  time_created: MESSAGE_TIME,
  content: '解析正文预览 e2e',
}

const base = {
  message_id: MESSAGE_ID,
  session_id: SESSION_ID,
  data_size: 128,
}

/**
 * 12 型顺序即预览时间线的分组顺序：
 *   step-start #1 → 正文/推理/工具/补丁/子任务/重试 → step-finish
 *   → step-start #2 → 第二步正文
 * agent / file / snapshot / compaction 由 ConversationView 放到各自落点。
 */
export const PARTS_12: PartDTO[] = [
  {
    ...base,
    id: 'prt_e2e_agent',
    type: 'agent',
    agentName: 'ag-e2e',
    agentSource: { value: '@ag-e2e', start: 0, end: 6 },
  },
  {
    ...base,
    id: 'prt_e2e_step_start_1',
    type: 'step-start',
    stepSnapshot: 'snap_step_e2e_1',
    time: { start: MESSAGE_TIME, end: MESSAGE_TIME },
  },
  {
    ...base,
    id: 'prt_e2e_text_1',
    type: 'text',
    text: '预览正文 e2e',
    summary: '预览正文 e2e',
  },
  {
    ...base,
    id: 'prt_e2e_reasoning',
    type: 'reasoning',
    text: '预览推理 e2e',
    time: { start: MESSAGE_TIME + 100, end: MESSAGE_TIME + 1_100 },
  },
  {
    ...base,
    id: 'prt_e2e_tool',
    type: 'tool',
    toolName: 'e2e_tool',
    callID: 'call_e2e_768',
    toolState: 'completed',
    status: 'completed',
    title: '合成工具',
    input: '{"filePath":"/tmp/e2e.ts"}',
    output: '合成工具输出 e2e',
  },
  {
    ...base,
    id: 'prt_e2e_patch',
    type: 'patch',
    patchHash: '0123456789abcdef0123456789abcdef01234567',
    patchFiles: ['a.ts', 'b.ts', 'c.ts', 'd.ts'],
  },
  {
    ...base,
    id: 'prt_e2e_subtask',
    type: 'subtask',
    subtaskDescription: '合成子任务 e2e',
    subtaskPrompt: '合成子任务提示 e2e',
    subtaskAgent: 'ag-sub-e2e',
    subtaskModel: { providerID: 'anthropic', modelID: 'claude-e2e' },
    subtaskCommand: 'task',
  },
  {
    ...base,
    id: 'prt_e2e_retry',
    type: 'retry',
    retryAttempt: 2,
    retryError: '合成限流错误 e2e',
    retryTime: MESSAGE_TIME + 2_000,
    retryStatusCode: 429,
    retryRetryable: true,
  },
  {
    ...base,
    id: 'prt_e2e_step_finish',
    type: 'step-finish',
    reason: 'stop',
    cost: 0.01,
    tokens: { input: 7_777, output: 888, reasoning: 5, cache_read: 0, cache_write: 0, total: 8_670 },
  },
  {
    ...base,
    id: 'prt_e2e_step_start_2',
    type: 'step-start',
    stepSnapshot: 'snap_step_e2e_2',
    time: { start: MESSAGE_TIME + 3_000, end: MESSAGE_TIME + 3_000 },
  },
  {
    ...base,
    id: 'prt_e2e_text_2',
    type: 'text',
    text: '第二步正文 e2e',
    summary: '第二步正文 e2e',
  },
  {
    ...base,
    id: 'prt_e2e_file',
    type: 'file',
    fileMime: 'image/png',
    fileName: 'e2e附件.png',
    fileUrl: ATTACHMENT_URL,
    fileSource: { type: 'file', path: '/tmp/e2e/attachment.png' },
  },
  {
    ...base,
    id: 'prt_e2e_snapshot',
    type: 'snapshot',
    snapshotData: 'snap_e2e_preview',
  },
  {
    ...base,
    id: 'prt_e2e_compaction',
    type: 'compaction',
    compactionAuto: true,
    compactionOverflow: false,
    summary: '较早对话的合成摘要 e2e',
  },
]

export const MESSAGE_DETAIL: MessageDetailDTO = {
  ...MESSAGE,
  content: '解析正文预览 e2e',
  parts: PARTS_12,
}

/** 12 种类型的原始字符串，供解析 Tab 断言表格覆盖度。 */
export const PART_TYPES = [
  'text',
  'reasoning',
  'tool',
  'file',
  'patch',
  'snapshot',
  'agent',
  'step-start',
  'step-finish',
  'subtask',
  'retry',
  'compaction',
] as const

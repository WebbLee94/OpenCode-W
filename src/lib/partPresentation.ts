import { CheckCircle2, CircleDashed, CircleHelp, Loader2, XCircle } from 'lucide-react'
import type { MessageDTO, PartDTO } from '../../shared/types'

/**
 * 预览与解析 Tab 共用的 Part 展示语义。
 *
 * 两处曾经各写一套状态/文案，出现“预览说失败、解析说 error”“压缩四种说法”的漂移。
 * 这里只放纯展示映射，不依赖 React 组件，两个 feature 都可以安全引用。
 */

export type ToolState = 'pending' | 'running' | 'completed' | 'error'

export interface ToolStateMeta {
  label: string
  Icon: typeof CheckCircle2
  tone: 'neutral' | 'running' | 'success' | 'danger'
  /** 行内状态文字颜色（预览） */
  textClass: string
  /** 解析 Tab 的弱底色徽标 */
  badgeClass: string
  spin?: boolean
}

export const TOOL_STATE_META: Record<ToolState, ToolStateMeta> = {
  pending: {
    label: '待执行',
    Icon: CircleDashed,
    tone: 'neutral',
    textClass: 'text-gray-500',
    badgeClass: 'bg-gray-100 text-gray-600',
  },
  running: {
    label: '执行中',
    Icon: Loader2,
    tone: 'running',
    textClass: 'text-blue-600',
    badgeClass: 'bg-blue-50 text-blue-700',
    spin: true,
  },
  completed: {
    label: '完成',
    Icon: CheckCircle2,
    tone: 'success',
    textClass: 'text-emerald-600',
    badgeClass: 'bg-emerald-50 text-emerald-700',
  },
  error: {
    label: '失败',
    Icon: XCircle,
    tone: 'danger',
    textClass: 'text-red-600',
    badgeClass: 'bg-red-50 text-red-700',
  },
}

/** 缺失/未知状态：不再默认成“完成”，也不默认红色 */
export const UNKNOWN_TOOL_STATE: ToolStateMeta = {
  label: '状态未知',
  Icon: CircleHelp,
  tone: 'neutral',
  textClass: 'text-gray-500',
  badgeClass: 'bg-gray-100 text-gray-600',
}

export function normalizeStatusValue(value?: string | null): ToolState | null {
  if (!value) return null
  const normalized = value.trim().toLowerCase()
  if (normalized === 'pending') return 'pending'
  if (normalized === 'running') return 'running'
  if (normalized === 'completed' || normalized === 'success' || normalized === 'done') return 'completed'
  if (normalized === 'error' || normalized === 'failed') return 'error'
  return null
}

/** canonical `state.status` 与 v1 宽松字符串归一化；预览与解析共用 */
export function normalizeToolState(part: Pick<PartDTO, 'toolState' | 'status'>): ToolState | null {
  return normalizeStatusValue(part.toolState) ?? normalizeStatusValue(part.status)
}

/** 步骤结束原因的人类可读标签；未知原因截断到 12 字，避免把英文状态码直接甩给用户 */
export function stepReasonLabel(reason?: string): string {
  const value = reason?.trim()
  if (!value) return ''
  const normalized = value.toLowerCase()
  if (['completed', 'stop', 'success', 'end_turn'].includes(normalized)) return '完成'
  if (normalized === 'tool-calls') return '继续'
  if (normalized === 'error' || normalized === 'failed') return '失败'
  return Array.from(value).slice(0, 12).join('')
}

/** 只有失败用红色；其余原因保持中性文字 */
export function stepReasonTone(reason?: string): 'danger' | 'neutral' {
  const normalized = reason?.trim().toLowerCase()
  return normalized === 'error' || normalized === 'failed' ? 'danger' : 'neutral'
}

function flag(value: unknown): boolean {
  return value === true || value === 1 || value === '1'
}

export type CompactionMode = 'overflow' | 'auto' | 'manual' | 'unknown'

/** 压缩原因四态：溢出优先，其次自动/手动，缺失时明确“原因未记录” */
export function compactionMode(part: Pick<PartDTO, 'compactionAuto' | 'compactionOverflow'>): CompactionMode {
  if (flag(part.compactionOverflow)) return 'overflow'
  if (part.compactionAuto === undefined || part.compactionAuto === null) return 'unknown'
  return flag(part.compactionAuto) ? 'auto' : 'manual'
}

const COMPACTION_LABELS: Record<CompactionMode, string> = {
  overflow: '上下文已压缩 · 溢出触发',
  auto: '上下文已压缩 · 自动',
  manual: '上下文已压缩 · 手动',
  unknown: '上下文已压缩 · 原因未记录',
}

export function compactionLabel(part: Pick<PartDTO, 'compactionAuto' | 'compactionOverflow'>): string {
  return COMPACTION_LABELS[compactionMode(part)]
}

/** 压缩影响说明统一一句，不再随溢出/自动写不同版本 */
export const COMPACTION_IMPACT_NOTE = '之后的上下文只保留摘要，不再包含原文'

/** 内联图片超过该体积就不注入 DOM：4MB 是缩略图可接受的上限 */
export const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024

export type CompactionOutcome = 'failed' | 'cancelled'

/** 真库存在 status=failed 的压缩记录；失败/取消不能被当成一次正常的“手动压缩” */
export function compactionOutcome(part: Pick<PartDTO, 'status'>): CompactionOutcome | null {
  const status = part.status?.trim().toLowerCase()
  if (status === 'failed' || status === 'error') return 'failed'
  if (status === 'cancelled' || status === 'canceled') return 'cancelled'
  return null
}

export function compactionOutcomeLabel(outcome: CompactionOutcome): string {
  return outcome === 'failed' ? '上下文压缩失败' : '上下文压缩已取消'
}

/**
 * 是否值得为一条 system 消息拉取详情：
 * system/synthetic 数量很大（真库 2,465 + 387），但只有 compaction 消息需要 Part 详情来画边界线。
 * 列表 DTO 没有 message type，只能用“内容像不像压缩摘要”做保守判断：
 * 空内容、短提示语都不查；结构化标题或明显长文本才查。
 */
export function mayContainCompactionBoundary(
  msg: Pick<MessageDTO, 'role' | 'content' | 'data_size'>,
): boolean {
  if (msg.role !== 'system') return false
  const content = msg.content?.trim()
  if (!content) return false
  return content.length >= 200
    || /^#{1,3}\s/m.test(content)
    || /(压缩|摘要|summary|compact)/i.test(content)
    || msg.data_size >= 1024
}

export function isDataUrl(url?: string | null): boolean {
  return Boolean(url && url.startsWith('data:'))
}

/**
 * data URI 的字节数：base64 可按长度估算，普通百分号编码按解码后的 UTF-8 长度。
 * 失败时返回 undefined，由调用方回退到 Part 自身的 data_size。
 */
export function dataUrlByteSize(url?: string | null): number | undefined {
  if (!url || !url.startsWith('data:')) return undefined
  const comma = url.indexOf(',')
  if (comma === -1) return undefined
  const meta = url.slice(5, comma)
  const payload = url.slice(comma + 1)
  if (/;base64/i.test(meta)) {
    const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0
    return Math.max(0, Math.floor((payload.length * 3) / 4) - padding)
  }
  try {
    return new TextEncoder().encode(decodeURIComponent(payload)).length
  } catch {
    return payload.length
  }
}

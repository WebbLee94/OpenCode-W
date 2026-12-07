import type { PartDTO } from '../../../shared/types'
import { formatLargeNumber, truncateText } from '../../lib/format'
import {
  compactionLabel,
  compactionOutcome,
  compactionOutcomeLabel,
  isDataUrl,
  normalizeToolState,
  stepReasonLabel,
  TOOL_STATE_META,
} from '../../lib/partPresentation'

/**
 * 解析 Tab 的一行摘要：12 种类型都要有可读文本。
 * 表格列宽有限，统一截断到 120 字符；原始 JSON 仍可通过展开查看。
 */
export function partSummary(part: PartDTO): string {
  const line = (value: string | undefined | null) =>
    value ? value.replace(/\s+/g, ' ').trim() : ''

  switch (part.type) {
    case 'text':
      // 正文已在详情上方展示，表格行只做定位，不重复长文
      return '已在正文区展示'
    case 'reasoning':
      return truncateText(line(part.text) || '思考过程', 120)
    case 'tool': {
      const state = normalizeToolState(part)
      const statusLabel = state ? TOOL_STATE_META[state].label : '状态未知'
      return truncateText(
        line([part.toolName || 'tool', statusLabel, part.title].filter(Boolean).join(' · ')),
        120,
      )
    }
    case 'file': {
      if (!part.fileName && isDataUrl(part.fileUrl)) {
        return truncateText([part.fileMime, '内联附件'].filter(Boolean).join(' · '), 120)
      }
      return truncateText(line(part.fileName || part.fileUrl) || '附件（无法预览）', 120)
    }
    case 'patch': {
      const count = part.patchFiles?.length ?? 0
      return `${count} 个文件${part.patchHash ? ` · ${part.patchHash.slice(0, 12)}` : ''}`
    }
    case 'snapshot':
      return part.snapshotData ? truncateText(part.snapshotData, 120) : '快照（无数据）'
    case 'agent':
      return line(part.agentName || part.agentSource?.value) || '未知 agent'
    case 'step-start':
      return part.stepSnapshot ? `步骤开始 · 快照 ${part.stepSnapshot.slice(0, 12)}` : '步骤开始'
    case 'step-finish': {
      const items: string[] = []
      if (part.tokens) {
        items.push(`${formatLargeNumber(part.tokens.input)} in`)
        items.push(`${formatLargeNumber(part.tokens.output)} out`)
      }
      if (part.cost !== undefined) items.push(`$${part.cost.toFixed(4)}`)
      return [stepReasonLabel(part.reason) || '步骤结束', ...items].join(' · ')
    }
    case 'subtask':
      return truncateText(line(part.subtaskDescription || part.subtaskPrompt) || '子任务', 120)
    case 'retry': {
      const attempt = part.retryAttempt !== undefined ? `第 ${part.retryAttempt} 次` : '重试'
      const error = typeof part.retryError === 'string'
        ? line(part.retryError).slice(0, 80)
        : part.retryError ? '有错误详情' : ''
      return [attempt, error].filter(Boolean).join(' · ')
    }
    case 'compaction': {
      const outcome = compactionOutcome(part)
      if (outcome) {
        // 失败/取消优先展示原因；正文可能为空，错误信息也要可读
        const detail = line(part.error) || line(part.text) || line(part.summary)
        return truncateText([compactionOutcomeLabel(outcome), detail].filter(Boolean).join(' · '), 120)
      }
      // 完整摘要现在在 text 里（summary 可能被截断到 200 字），表格只取一行预览
      const body = line(part.text || part.summary)
      return `${compactionLabel(part)}${body ? ` · ${truncateText(body, 80)}` : ''}`
    }
    default: {
      // 未知类型：优先 summary / metadata / text，保证表格里不是空白
      const unknown = part as unknown as PartDTO
      const raw = line(unknown.summary)
        || line(unknown.text)
        || (unknown.metadata ? JSON.stringify(unknown.metadata) : '')
      return truncateText(raw || `未知类型：${unknown.type}`, 120)
    }
  }
}

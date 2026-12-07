import { Brain } from 'lucide-react'
import { formatLargeNumber, formatNumber } from '../../../lib/format'
import { PartRow } from './PartBubbleShell'
import type { PartBubbleProps } from './partProps'

function durationLabel(part: PartBubbleProps['part']): string | undefined {
  const start = part.time?.start
  const end = part.time?.end
  if (start === undefined || end === undefined || end < start) return undefined
  const ms = end - start
  if (ms < 1000) return `${ms}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.round(ms / 60_000)}min`
}

/** 思考段只有时长和 token 两个有用信号；字符数对用户没有决策价值 */
function tokenLabel(part: PartBubbleProps['part']): string | undefined {
  if (!part.tokens) return undefined
  const total = (part.tokens.input ?? 0)
    + (part.tokens.output ?? 0)
    + (part.tokens.reasoning ?? 0)
    + (part.tokens.cache_read ?? 0)
    + (part.tokens.cache_write ?? 0)
  if (total <= 0) return undefined
  return `${total >= 10_000 ? formatLargeNumber(total) : formatNumber(total)} tok`
}

/**
 * 思考默认折叠成一行：用户多数时候只关心“想过”，需要时再展开原文。
 * 无文本时不渲染（空思考没有信息量）。
 */
export default function ReasoningBubble({ part }: PartBubbleProps) {
  if (!part.text) return null
  const meta = [durationLabel(part), tokenLabel(part)].filter(Boolean).join(' · ')
  return (
    <PartRow
      icon={<Brain size={14} />}
      title="思考"
      meta={meta || undefined}
      collapsible
      defaultExpanded={false}
      expandLabel="思考内容"
    >
      <div className="max-h-80 overflow-y-auto rounded border border-gray-100 bg-white p-2 text-sm text-gray-700 whitespace-pre-wrap break-words">
        {part.text}
      </div>
    </PartRow>
  )
}

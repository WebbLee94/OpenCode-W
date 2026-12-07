import { Flag } from 'lucide-react'
import { formatLargeNumber, formatNumber } from '../../../lib/format'
import { stepReasonLabel, stepReasonTone } from '../../../lib/partPresentation'
import { PartRow, type PartTone } from './PartBubbleShell'
import type { PartBubbleProps } from './partProps'

/**
 * 步骤尾注只保留最常用的 in / out / cost：
 * 这是用户判断“这一步贵不贵”的最小集合，缓存与 reasoning 留在解析 Tab 的完整明细里。
 * 万级以下用千分位，避免出现 “300.00 out” 这种没有意义的精度。
 */
function compactToken(value: number): string {
  return value >= 10_000 ? formatLargeNumber(value) : formatNumber(value)
}

export function stepTokenItems(part: PartBubbleProps['part']): string[] {
  const items: string[] = []
  if (part.tokens) {
    const input = part.tokens.input ?? 0
    const output = part.tokens.output ?? 0
    if (input > 0) items.push(`${compactToken(input)} in`)
    if (output > 0) items.push(`${compactToken(output)} out`)
  }
  if (part.cost !== undefined && part.cost !== null) items.push(`$${part.cost.toFixed(4)}`)
  return items
}

export function StepTokenNote({ part }: { part: PartBubbleProps['part'] }) {
  const items = stepTokenItems(part)
  if (items.length === 0) return null
  return (
    <span className="text-xs text-gray-400 break-words" aria-label="本步骤 token 与成本">
      {items.join(' · ')}
    </span>
  )
}

/** 单独渲染时的兜底；时间线里由 StepBand 组合，不重复出现。 */
export default function StepFinishBubble({ part }: PartBubbleProps) {
  const tokens = stepTokenItems(part)
  const label = stepReasonLabel(part.reason)
  if (!label && tokens.length === 0) return null
  const tone: PartTone = stepReasonTone(part.reason) === 'danger' ? 'danger' : 'neutral'

  return (
    <PartRow
      icon={<Flag size={14} />}
      title="步骤结束"
      tone={tone}
      meta={label || undefined}
      status={<StepTokenNote part={part} />}
      collapsible={false}
    />
  )
}

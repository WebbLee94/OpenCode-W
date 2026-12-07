import { Archive } from 'lucide-react'
import {
  compactionLabel,
  compactionOutcome,
  compactionOutcomeLabel,
  COMPACTION_IMPACT_NOTE,
} from '../../../lib/partPresentation'
import { TimelineEvent } from './PartBubbleShell'
import type { PartBubbleProps } from './partProps'

/**
 * 压缩是上下文边界，不是一条普通消息：用整行横线表达“从这里开始只看摘要”。
 * 后端会把完整 summary 放进 text；只有 text 缺失时才回退 summary（后者可能被截断）。
 * 失败/取消是独立状态，不能继续显示成“手动压缩”。
 */
export default function CompactionBubble({ part }: PartBubbleProps) {
  const outcome = compactionOutcome(part)
  const body = part.text || part.summary
  const title = outcome ? compactionOutcomeLabel(outcome) : compactionLabel(part)
  const note = outcome ? '压缩未完成，上下文保持不变' : COMPACTION_IMPACT_NOTE
  const hasDetail = Boolean(body || part.error)

  return (
    <TimelineEvent
      icon={<Archive size={12} />}
      title={title}
      tone={outcome ? 'danger' : 'warning'}
      note={note}
      collapsible={hasDetail}
      defaultExpanded={false}
      expandLabel="压缩摘要"
    >
      {hasDetail && (
        <div className="min-w-0 space-y-1">
          {body && (
            <pre className="max-h-64 max-w-full overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-all rounded border border-amber-200 bg-amber-50 p-2 text-xs text-gray-700">
              {body}
            </pre>
          )}
          {outcome && part.error && (
            <pre className="max-h-64 max-w-full overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-all rounded border border-red-200 bg-red-50 p-2 text-xs text-red-800">
              {part.error}
            </pre>
          )}
        </div>
      )}
    </TimelineEvent>
  )
}

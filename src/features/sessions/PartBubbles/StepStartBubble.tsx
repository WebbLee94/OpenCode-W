import { PlayCircle } from 'lucide-react'
import { PartRow } from './PartBubbleShell'
import type { PartBubbleProps } from './partProps'

/**
 * step-start 由 StepBand 组合成步骤轨道，正常不会单独出现。
 * 这里保留一个最小行，供未知排序/旧数据兜底，不显示无意义的“开始新步骤”卡片。
 */
export default function StepStartBubble({ part }: PartBubbleProps) {
  return (
    <PartRow
      icon={<PlayCircle size={14} />}
      title="步骤开始"
      meta={part.stepSnapshot ? `快照 ${part.stepSnapshot.slice(0, 12)}` : undefined}
      collapsible={false}
    />
  )
}

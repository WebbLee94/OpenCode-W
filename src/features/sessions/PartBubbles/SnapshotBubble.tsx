import { Camera } from 'lucide-react'
import { PartChip } from './PartBubbleShell'
import type { PartBubbleProps } from './partProps'

/**
 * snapshot 是“这条消息对应的代码快照”，属于元信息，不参与阅读流。
 * 收进消息尾部的微标签，完整值放 title，避免在时间线上制造噪音。
 */
export default function SnapshotBubble({ part }: PartBubbleProps) {
  if (!part.snapshotData) return null
  return (
    <PartChip icon={<Camera size={12} />} title={`快照 ${part.snapshotData}`}>
      快照
    </PartChip>
  )
}

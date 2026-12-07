import type { ComponentType, ReactNode } from 'react'
import { CircleHelp } from 'lucide-react'
import type { PartDTO, PartType } from '../../../../shared/types'
import { PartRow } from './PartBubbleShell'
import type { PartBubbleProps } from './partProps'
import TextBubble from './TextBubble'
import ReasoningBubble from './ReasoningBubble'
import ToolBubble from './ToolBubble'
import FileBubble from './FileBubble'
import PatchBubble from './PatchBubble'
import SnapshotBubble from './SnapshotBubble'
import AgentBubble from './AgentBubble'
import StepStartBubble from './StepStartBubble'
import StepFinishBubble from './StepFinishBubble'
import SubtaskBubble from './SubtaskBubble'
import RetryBubble from './RetryBubble'
import CompactionBubble from './CompactionBubble'

/**
 * Part type → Bubble 组件注册表。
 * 未来新增 part type：导入新组件 + 在此注册即可。
 */
export const PART_BUBBLES: Record<PartType, ComponentType<PartBubbleProps>> = {
  text: TextBubble,
  reasoning: ReasoningBubble,
  tool: ToolBubble,
  file: FileBubble,
  patch: PatchBubble,
  snapshot: SnapshotBubble,
  agent: AgentBubble,
  'step-start': StepStartBubble,
  'step-finish': StepFinishBubble,
  subtask: SubtaskBubble,
  retry: RetryBubble,
  compaction: CompactionBubble,
}

export interface PartRenderContext {
  /** 消息角色，仅用于附件等展示措辞 */
  role?: string
}

/** 未知类型的兜底：保留一行可读信息，不能让数据在界面上凭空消失 */
function UnknownPart({ part }: { part: PartDTO }) {
  const raw = part.summary
    || (part.metadata ? JSON.stringify(part.metadata) : '')
    || (part.text ? part.text.slice(0, 160) : '')
  return (
    <PartRow
      icon={<CircleHelp size={14} />}
      title={`未知类型：${part.type}`}
      meta={raw ? raw.slice(0, 160) : '无可用摘要'}
      collapsible={false}
    />
  )
}

/** 通用 renderPart：查注册表渲染；未知类型走通用行 */
export function renderPart(part: PartDTO, context: PartRenderContext = {}): ReactNode {
  const Bubble = (PART_BUBBLES as Record<string, ComponentType<PartBubbleProps> | undefined>)[part.type]
  if (!Bubble) return <UnknownPart key={part.id} part={part} />
  return <Bubble key={part.id} part={part} role={context.role} />
}

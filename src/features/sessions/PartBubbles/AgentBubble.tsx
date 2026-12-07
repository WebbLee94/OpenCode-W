import { Bot } from 'lucide-react'
import { PartChip } from './PartBubbleShell'
import type { PartBubbleProps } from './partProps'

/**
 * agent 是消息头 chip：说明这段内容由哪个 agent 产生。
 * 名称缺失时仍然展示“未知 agent”，而不是静默隐藏（否则用户会疑惑消息来源）。
 */
export default function AgentBubble({ part }: PartBubbleProps) {
  const name = part.agentName || '未知 agent'
  const source = part.agentSource
    ? `${part.agentSource.value} (${part.agentSource.start}-${part.agentSource.end})`
    : undefined
  return (
    <PartChip icon={<Bot size={12} />} title={source ? `agent: ${name} · ${source}` : `agent: ${name}`}>
      {name}
    </PartChip>
  )
}

import { useId, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { PartDTO } from '../../../../shared/types'
import { stepReasonLabel, stepReasonTone } from '../../../lib/partPresentation'
import { renderPart } from './registry'
import { StepTokenNote, stepTokenItems } from './StepFinishBubble'

export interface StepGroup {
  stepStart?: PartDTO
  stepFinish?: PartDTO
  body: PartDTO[]
}

/**
 * 按 step-start / step-finish 切分步骤。
 * 结束标记会关闭当前步骤，之后的正文进入新的隐式组（没有 step-start 的旧数据也能正常显示）。
 */
export function groupParts(parts: PartDTO[]): StepGroup[] {
  const groups: StepGroup[] = []
  let current: StepGroup | null = null

  for (const part of parts) {
    if (part.type === 'step-start') {
      current = { stepStart: part, body: [] }
      groups.push(current)
      continue
    }
    if (part.type === 'step-finish') {
      if (!current) {
        current = { body: [] }
        groups.push(current)
      }
      current.stepFinish = part
      current = null
      continue
    }
    if (!current) {
      current = { body: [] }
      groups.push(current)
    }
    current.body.push(part)
  }
  return groups
}

interface StepBandProps {
  group: StepGroup
  /** 1-based 步骤序号，仅多步骤时展示 */
  index: number
  showHeader: boolean
  role?: string
  /** 单条消息 >300 块时只给步骤摘要，展开后再挂载内容 */
  summaryMode?: boolean
}

export default function StepBand({ group, index, showHeader, role, summaryMode = false }: StepBandProps) {
  const [expanded, setExpanded] = useState(!summaryMode)
  const bodyId = useId()
  const bodyCount = group.body.length
  const tokenPart = group.stepFinish
  const reason = group.stepFinish?.reason
  const reasonLabel = stepReasonLabel(reason)
  const reasonTone = stepReasonTone(reason)
  const hasTokenNote = tokenPart ? stepTokenItems(tokenPart).length > 0 : false
  const headerVisible = showHeader || summaryMode

  return (
    <div className="min-w-0">
      {headerVisible && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-1 py-0.5 text-xs">
          {showHeader && <span className="font-medium text-gray-600">步骤 {index}</span>}
          {reasonLabel && (
            <span className={reasonTone === 'danger' ? 'text-red-600 break-words' : 'text-gray-500 break-words'}>
              {reasonLabel}
            </span>
          )}
          {summaryMode && <span className="text-gray-500">{bodyCount} 个内容块</span>}
          {summaryMode && (
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={bodyId}
              aria-label={`${expanded ? '收起' : '展开'}步骤 ${index} 内容`}
              onClick={() => setExpanded(v => !v)}
              className="ml-auto inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs text-brand-600 hover:bg-gray-100 hover:text-brand-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              {expanded ? '收起内容' : '展开内容'}
            </button>
          )}
        </div>
      )}

      <div id={bodyId} hidden={!expanded} className="min-w-0 space-y-1.5">
        {expanded && group.body.map(part => renderPart(part, { role }))}
      </div>

      {/* 单步失败且没有 token 时至少留一行状态，不让错误完全消失 */}
      {!headerVisible && reasonTone === 'danger' && !hasTokenNote && (
        <div className="px-1 py-0.5 text-xs text-red-600">步骤失败</div>
      )}

      {/* token 尾注统一放在内容之后右对齐；单步/多步位置一致 */}
      {tokenPart && hasTokenNote && (
        <div className="mt-0.5 flex justify-end px-1">
          <StepTokenNote part={tokenPart} />
        </div>
      )}
    </div>
  )
}

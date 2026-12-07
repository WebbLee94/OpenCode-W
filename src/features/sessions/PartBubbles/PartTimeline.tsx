import { useMemo } from 'react'
import type { PartDTO } from '../../../../shared/types'
import StepBand, { groupParts } from './StepBand'

interface PartTimelineProps {
  parts: PartDTO[]
  role?: string
}

/** 单条消息超过这个块数时进入步骤摘要模式：先看结构，按需展开，避免一次挂载上千个节点 */
export const SUMMARY_MODE_THRESHOLD = 300

/**
 * 预览 Tab 的内容流：正文、工具、事件按原始顺序排列，步骤用轨道分组。
 * 只有 2 个及以上 step-start 才显示“步骤 N”，单步骤消息保持一条干净的阅读流。
 */
export default function PartTimeline({ parts, role }: PartTimelineProps) {
  const groups = useMemo(() => groupParts(parts), [parts])
  const summaryMode = parts.length > SUMMARY_MODE_THRESHOLD
  if (groups.length === 0) return null

  const stepCount = groups.reduce((n, g) => n + (g.stepStart ? 1 : 0), 0)
  const showHeaders = stepCount > 1

  const keyOf = (group: (typeof groups)[number], i: number) =>
    group.stepStart?.id ?? group.stepFinish?.id ?? group.body[0]?.id ?? `group-${i}`

  if (showHeaders) {
    // ol > li：屏幕阅读器会把每一步当作一个独立条目播报
    return (
      <ol aria-label="执行步骤" className="min-w-0 space-y-2">
        {groups.map((group, i) => (
          <li key={keyOf(group, i)} className="min-w-0">
            <StepBand
              group={group}
              index={i + 1}
              showHeader
              role={role}
              summaryMode={summaryMode}
            />
          </li>
        ))}
      </ol>
    )
  }

  return (
    <div className="min-w-0 space-y-1.5">
      {groups.map((group, i) => (
        <StepBand
          key={keyOf(group, i)}
          group={group}
          index={i + 1}
          showHeader={false}
          role={role}
          summaryMode={summaryMode}
        />
      ))}
    </div>
  )
}

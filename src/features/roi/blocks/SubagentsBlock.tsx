/**
 * 子代理（B7）。
 *
 * 子代理事实始终来自全部范围：主会话口径下不计入上方总额，但区块照常显示；
 * 成本永远单列。父会话行只含 id 与金额（标题由会话列表提供），这里截断显示。
 */

import type { SubagentsBlock as SubagentsBlockData } from '@shared/types'
import { Metric } from '../components/Metric'
import { SectionCard } from '../components/SectionCard'
import { count, money } from '../format'

export interface SubagentsBlockProps {
  subagents: SubagentsBlockData
  onDrill?: () => void
}

function parentLabel(parentId: string): string {
  if (!parentId) return '未知父会话'
  return parentId.length > 14 ? `${parentId.slice(0, 12)}…` : parentId
}

export default function SubagentsBlock({ subagents, onDrill }: SubagentsBlockProps) {
  const share = Math.round(subagents.costShare * 100)

  return (
    <SectionCard
      id="subagents"
      title="子代理"
      coverage={`子代理 ${count(subagents.sessions)} 会话`}
      drill={onDrill ? { onClick: onDrill } : undefined}
      footnote={
        <>
          <strong>子代理口径：</strong>
          按会话的父子关系识别，不依赖标题或目录。子代理成本始终单列，不因范围开关消失；主会话口径下它不计入上方总额，含子代理口径下已并入总额并标注“其中子代理”。
        </>
      }
    >
      <div className="grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-[repeat(auto-fit,minmax(170px,1fr))]">
        <Metric
          label="子代理会话"
          value={count(subagents.sessions)}
          sub="全部范围统计"
        />
        <Metric
          label="子代理成本"
          value={money(subagents.cost)}
          sub={`占全部成本 ${share}%`}
        />
        <Metric
          label="最深嵌套"
          value={
            <>
              {count(subagents.maxDepth)}
              <span className="ml-0.5 text-sm font-medium text-gray-500">层</span>
            </>
          }
          sub="按父子链计算，最多计 10 层"
        />
      </div>

      <div className="border-t border-gray-100 pt-3">
        <div className="mb-1.5 flex flex-wrap items-center gap-2">
          <h4 className="text-[13px] font-semibold text-gray-700">成本最高的父会话</h4>
          <span className="text-xs text-gray-500">Top 5 · 标题见会话列表</span>
        </div>
        {subagents.topParents.length === 0 ? (
          <p className="text-xs text-gray-500">当前范围没有子代理成本。</p>
        ) : (
          <ul>
            {subagents.topParents.map((row) => (
              <li
                key={row.parentId}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-dashed border-gray-100 py-1.5 text-xs last:border-b-0"
              >
                <span
                  className="min-w-0 truncate font-mono text-[11px] text-gray-600"
                  title={row.parentId}
                >
                  {parentLabel(row.parentId)}
                </span>
                <span className="flex shrink-0 items-center gap-3">
                  <span className="font-medium tabular-nums text-gray-900">{money(row.cost)}</span>
                  <span className="tabular-nums text-gray-500">
                    {count(row.sessions)} 个子代理
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </SectionCard>
  )
}

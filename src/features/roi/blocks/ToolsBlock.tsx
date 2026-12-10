/**
 * 工具可靠性（B6）。
 *
 * 错误率 = 错误 /（已完成 + 错误），运行中单列、不进分母。
 * 来源只用用户语言「新表 / 内联正文」：同一会话只取一种来源，避免重复计数；
 * 不出现任何内部表名或字段名。
 */

import type { ToolsBlock as ToolsBlockData } from '@shared/types'
import { CoverageNote } from '../components/CoverageNote'
import { Metric } from '../components/Metric'
import { SectionCard } from '../components/SectionCard'
import { count, percentText, roiPercent } from '../format'

export interface ToolsBlockProps {
  tools: ToolsBlockData
  onDrill?: () => void
}

const TOP_TOOLS = 10

export default function ToolsBlock({ tools, onDrill }: ToolsBlockProps) {
  const measured = tools.completed + tools.errors
  const errorRate = roiPercent(tools.errors, measured)
  const topTools = [...tools.byTool].sort((a, b) => b.calls - a.calls).slice(0, TOP_TOOLS)
  const maxCalls = Math.max(1, ...topTools.map((row) => row.calls))

  return (
    <SectionCard
      id="tools"
      title="工具可靠性"
      coverage={`来源 新表 ${count(tools.sources.newTable)} / 内联正文 ${count(tools.sources.inline)}`}
      drill={onDrill ? { onClick: onDrill } : undefined}
      footnote={
        <>
          <strong>工具口径：</strong>
          错误率 = 错误 ÷（已完成 + 错误）；运行中单列，不进分母。工具明细来自两种存储（新表 / 内联正文），按会话择一，不读过程事件流。
        </>
      }
    >
      <div className="grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-[repeat(auto-fit,minmax(170px,1fr))]">
        <Metric
          label="工具调用"
          value={
            <>
              {count(tools.calls)}
              <span className="ml-0.5 text-sm font-medium text-gray-500">次</span>
            </>
          }
          sub={`新表 ${count(tools.sources.newTable)} · 内联正文 ${count(tools.sources.inline)}`}
        />
        <Metric
          label="错误率"
          value={percentText(errorRate)}
          sub={`${count(tools.errors)} 次错误 / ${count(measured)} 次（已完成 + 错误）`}
        />
        <Metric
          label="运行中"
          value={
            <>
              {count(tools.running)}
              <span className="ml-0.5 text-sm font-medium text-gray-500">次</span>
            </>
          }
          sub="单列，不计入错误率"
        />
      </div>

      <CoverageNote>
        来源构成：新表 <strong>{count(tools.sources.newTable)} 次</strong> / 内联正文{' '}
        <strong>{count(tools.sources.inline)} 次</strong>；同一会话只取一种来源，避免重复计数。
      </CoverageNote>

      <div className="border-t border-gray-100 pt-3">
        <div className="mb-1.5 flex flex-wrap items-center gap-2">
          <h4 className="text-[13px] font-semibold text-gray-700">按工具 · 调用与错误</h4>
          <span className="text-xs text-gray-500">Top {TOP_TOOLS}</span>
        </div>
        {topTools.length === 0 ? (
          <p className="text-xs text-gray-500">当前范围没有工具调用记录。</p>
        ) : (
          <ul>
            {topTools.map((row) => {
              const rate = roiPercent(row.errors, row.calls)
              return (
                <li
                  key={row.name}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-dashed border-gray-100 py-1.5 text-xs last:border-b-0"
                >
                  <span
                    className="w-28 shrink-0 truncate font-medium text-gray-800 sm:w-32"
                    title={row.name}
                  >
                    {row.name || 'unknown'}
                  </span>
                  <span
                    className="h-1.5 min-w-16 flex-1 overflow-hidden rounded-full bg-gray-100"
                    aria-hidden="true"
                  >
                    <span
                      className="block h-full rounded-full bg-blue-300"
                      style={{ width: `${Math.max(3, Math.round((row.calls / maxCalls) * 100))}%` }}
                    />
                  </span>
                  <span className="w-20 shrink-0 text-right tabular-nums text-gray-600">
                    {count(row.calls)} 次
                  </span>
                  <span
                    className={`w-24 shrink-0 text-right tabular-nums ${
                      row.errors > 0 ? 'font-medium text-red-700' : 'text-gray-500'
                    }`}
                  >
                    {count(row.errors)} 错 · {percentText(rate)}
                  </span>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </SectionCard>
  )
}

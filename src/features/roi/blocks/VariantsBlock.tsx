/**
 * 模型与 variant 对比（B4）。
 *
 * 模型表按成本降序；variant 表默认取成本最高的模型。样本 < 20 的分组只给
 * 样本量，不给成功率 / 延迟结论，也不参与排序结论。
 *
 * 现有模型排行故意合并 variant，本区块不影响它。
 */

import type { ModelRow, VariantRow } from '@shared/types'
import { SectionCard } from '../components/SectionCard'
import { InsufficientSample } from '../components/InsufficientSample'
import { count, money, seconds } from '../format'

export interface VariantsBlockProps {
  models: ModelRow[]
  variants: VariantRow[]
  /** 消息级 variant 缺失、回退到会话级的会话数（来自延迟区块）。 */
  fallbackSessions?: number
  onDrill?: () => void
}

function modelName(model: string): string {
  return model || '未知模型'
}

export default function VariantsBlock({
  models,
  variants,
  fallbackSessions = 0,
  onDrill,
}: VariantsBlockProps) {
  const sortedModels = [...models].sort((a, b) => b.cost - a.cost)
  const sortedVariants = [...variants].sort((a, b) => b.cost - a.cost)
  // 默认取成本最高的模型；模型表为空时退回成本最高的 variant 所属模型。
  const topModel = sortedModels[0]?.model ?? sortedVariants[0]?.model ?? ''
  const topVariants = sortedVariants.filter((row) => row.model === topModel)
  const hasOtherVariantModels = sortedVariants.some((row) => row.model !== topModel)

  return (
    <SectionCard
      id="models"
      title="模型与 variant 对比"
      coverage={`模型 ${count(sortedModels.length)} · variant ${count(sortedVariants.length)}`}
      drill={onDrill ? { onClick: onDrill } : undefined}
      footnote={
        <>
          <strong>variant 口径：</strong>
          按每条回复记录的 variant 统计；缺失时回退到会话级并标注，避免把整个会话误归因。
          {fallbackSessions > 0 && ` 本次有 ${count(fallbackSessions)} 个会话回退到会话级。`}
          现有模型排行仍会合并 variant，本表不影响它。样本不足的行不参与排序结论。
        </>
      }
    >
      <div>
        <div className="mb-1.5 flex flex-wrap items-center gap-2">
          <h4 className="text-[13px] font-semibold text-gray-700">模型</h4>
          <span className="text-xs text-gray-500">按成本降序</span>
        </div>
        {sortedModels.length === 0 ? (
          <p className="text-xs text-gray-500">当前范围没有模型记录。</p>
        ) : (
          <ul className="overflow-hidden rounded-lg border border-gray-100">
            {sortedModels.map((row) => (
              <li
                key={`${row.provider}:${row.model}`}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-dashed border-gray-100 px-3 py-2 text-xs last:border-b-0"
              >
                <span
                  className="min-w-0 flex-1 truncate font-medium text-gray-800"
                  title={`${row.provider ? `${row.provider}/` : ''}${modelName(row.model)}`}
                >
                  {modelName(row.model)}
                  {row.provider && (
                    <span className="ml-1 text-[11px] font-normal text-gray-400">{row.provider}</span>
                  )}
                </span>
                <span className="shrink-0 tabular-nums text-gray-500">
                  会话 {count(row.sessions)}
                </span>
                <span className="shrink-0 tabular-nums text-gray-500">
                  消息 {count(row.messages)}
                </span>
                {!row.sampleInsufficient && (
                  <span className="w-24 shrink-0 text-right tabular-nums text-gray-500">
                    {row.ttftP50 > 0 ? `P50 ${seconds(row.ttftP50)}s` : 'P50 —'}
                  </span>
                )}
                <span className="w-16 shrink-0 text-right font-medium tabular-nums text-gray-900">
                  {money(row.cost)}
                </span>
                {row.sampleInsufficient && (
                  <span className="basis-full">
                    <InsufficientSample sample={row.messages} />
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="border-t border-gray-100 pt-3">
        <div className="mb-1.5 flex flex-wrap items-center gap-2">
          <h4 className="text-[13px] font-semibold text-gray-700">
            variant 对比{topModel ? ` · ${topModel}` : ''}
          </h4>
          <span className="text-xs text-gray-500">样本少于 20 不参与排序</span>
          {hasOtherVariantModels && (
            <span className="text-[11px] text-gray-400">仅显示成本最高的模型</span>
          )}
        </div>
        {topVariants.length === 0 ? (
          <p className="text-xs text-gray-500">当前范围没有 variant 记录。</p>
        ) : (
          <ul className="overflow-hidden rounded-lg border border-gray-100">
            {topVariants.map((row) => (
              <li
                key={`${row.provider}:${row.model}:${row.variant}`}
                className="border-b border-dashed border-gray-100 px-3 py-2 text-xs last:border-b-0"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <span className="min-w-0 truncate font-medium text-gray-800">
                    {row.variant || '（默认 variant）'}
                  </span>
                  <span className="shrink-0 font-medium tabular-nums text-gray-900">
                    {money(row.cost)}
                  </span>
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-gray-500">
                  <span className="tabular-nums">消息 {count(row.messages)}</span>
                  {row.sampleInsufficient ? (
                    <InsufficientSample sample={row.messages} />
                  ) : (
                    <>
                      <span className="tabular-nums">
                        成功率（消息级） {Math.round(row.successRate * 100)}%
                      </span>
                      <span className="tabular-nums">
                        {row.ttftP50 > 0 ? `P50 ${seconds(row.ttftP50)}s` : 'P50 —'}
                      </span>
                      <span className="tabular-nums">平均输出 {count(row.avgOutput)}</span>
                      <span className="tabular-nums">
                        {count(row.outcomes.measured)} / {count(row.outcomes.total)} 消息有 finish
                      </span>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </SectionCard>
  )
}

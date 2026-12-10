/**
 * 成本构成（B5）。
 *
 * 结果堆叠条只按「成功 / 失败 / 中断 / 未结束」四分片（互斥、可加总），
 * 子代理成本永远独立一行；失败浪费与出错消息成本含义不同，分开显示；
 * 免费或未计费与无用量不混入平均成本。
 */

import { GitBranch } from 'lucide-react'
import type { CostBlock as CostBlockData } from '@shared/types'
import { SectionCard } from '../components/SectionCard'
import { count, money, outcomeLabel, signedMoney } from '../format'

export interface CostBlockProps {
  cost: CostBlockData
  onDrill?: () => void
}

/** 固定四片及语义色；金额来自后端 `byOutcome`。 */
const SLICE_META = [
  { outcome: 'succeeded', bar: 'bg-emerald-600', dot: 'bg-emerald-600' },
  { outcome: 'failed', bar: 'bg-red-600', dot: 'bg-red-600' },
  { outcome: 'interrupted', bar: 'bg-amber-500', dot: 'bg-amber-500' },
  { outcome: 'unfinished', bar: 'bg-slate-400', dot: 'bg-slate-400' },
] as const

export default function CostBlock({ cost, onDrill }: CostBlockProps) {
  const slices = SLICE_META.map((meta) => ({
    ...meta,
    label: outcomeLabel(meta.outcome),
    amount: cost.byOutcome.find((slice) => slice.outcome === meta.outcome)?.amount ?? 0,
  }))
  const sharePercent = (amount: number) =>
    cost.total > 0 ? (amount / cost.total) * 100 : 0

  const subagentShare = Math.round(cost.subagent.shareOfAll * 100)
  const anomalous = cost.reconciliation.mismatchedSessions > 0

  const barLabel = `成本按结果构成：${slices
    .map((slice) => `${slice.label} ${money(slice.amount)}`)
    .join('，')}，合计 ${money(cost.total)}`

  return (
    <SectionCard
      id="cost"
      title="成本构成"
      coverage={`合计 ${money(cost.total)}`}
      drill={onDrill ? { onClick: onDrill } : undefined}
      footnote={
        <>
          <strong>成本口径：</strong>
          来自每条回复的计价字段；成功 / 失败 / 中断 / 未结束互斥且可加总。失败是结果的一个子集，不与子代理成本叠成环形图。子代理成本在任何范围下都单列；主会话口径下它不在上方总额内。免费或未计费与无用量分开统计，不混入平均成本。
        </>
      }
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs text-gray-500">总成本（当前范围）</p>
          <p className="mt-0.5 text-2xl font-semibold leading-tight tabular-nums text-gray-900">
            {money(cost.total)}
          </p>
        </div>
        <p className="text-[11px] text-gray-400">按会话结果分片 · 四分片互斥</p>
      </div>

      <div
        className="flex h-[18px] w-full overflow-hidden rounded-md border border-gray-100 bg-gray-100"
        role="img"
        aria-label={barLabel}
      >
        {slices.map((slice) =>
          slice.amount > 0 ? (
            <span
              key={slice.outcome}
              data-cost-segment={slice.outcome}
              className={`block h-full ${slice.bar}`}
              style={{ width: `${sharePercent(slice.amount)}%` }}
            />
          ) : null,
        )}
      </div>

      <ul className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-gray-600">
        {slices.map((slice) => (
          <li key={slice.outcome} className="inline-flex items-center gap-1.5">
            <span className={`h-2.5 w-2.5 shrink-0 rounded-sm ${slice.dot}`} aria-hidden="true" />
            <span>{slice.label}</span>
            <strong className="font-semibold tabular-nums text-gray-900">
              {money(slice.amount)}
            </strong>
            <span className="tabular-nums text-gray-400">
              {Math.round(sharePercent(slice.amount))}%
            </span>
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-gray-300 bg-gray-50/60 px-3 py-2 text-xs text-gray-700">
        <GitBranch size={13} className="shrink-0 text-gray-500" aria-hidden="true" />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {cost.subagent.inScope ? '其中子代理' : '另有子代理'}{' '}
          <strong className="font-semibold tabular-nums text-gray-900">
            {money(cost.subagent.amount)}
          </strong>
          {cost.subagent.inScope
            ? `（${subagentShare}%）`
            : `（占全部成本 ${subagentShare}%，全部 ${money(cost.total + cost.subagent.amount)}）`}
        </span>
        <span className="ml-auto text-[11px] text-gray-400">始终独立一行，不并入上方结果构成</span>
      </div>

      <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 text-xs text-gray-600 sm:grid-cols-2">
        <p className="min-w-0">
          失败浪费 <strong className="font-semibold tabular-nums text-gray-900">{money(cost.failedWaste)}</strong>{' '}
          <span className="text-[11px] text-gray-400">失败会话的成本合计</span>
        </p>
        <p className="min-w-0">
          出错消息成本{' '}
          <strong className="font-semibold tabular-nums text-gray-900">{money(cost.errorMessageCost)}</strong>{' '}
          <span className="text-[11px] text-gray-400">按消息计，与失败浪费含义不同</span>
        </p>
        <p className="min-w-0">
          免费或未计费{' '}
          <strong className="font-semibold tabular-nums text-gray-900">{count(cost.freeMessages)} 条消息</strong>{' '}
          <span className="text-[11px] text-gray-400">有 token 用量、成本为 0</span>
        </p>
        <p className="min-w-0">
          无用量{' '}
          <strong className="font-semibold tabular-nums text-gray-900">{count(cost.unusedMessages)} 条消息</strong>{' '}
          <span className="text-[11px] text-gray-400">没有 token 也没有成本</span>
        </p>
      </div>

      {anomalous && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-xs leading-6 text-amber-900">
          <strong>成本对账异常：</strong>
          会话表合计 {money(cost.reconciliation.sessionSum)} · 消息合计{' '}
          {money(cost.reconciliation.messageSum)} · 差异{' '}
          {signedMoney(cost.reconciliation.delta)}（
          {count(cost.reconciliation.mismatchedSessions)} 个会话超过阈值，最大单会话差异{' '}
          {money(cost.reconciliation.maxSessionDelta)}）。详细数据见诊断。
        </div>
      )}
    </SectionCard>
  )
}

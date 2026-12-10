/**
 * 仪表盘 ROI 摘要卡。
 *
 * 口径与所在仪表盘一致（**含子代理**，`scope: 'all'`），卡上明示；
 * 时间范围跟随仪表盘。只给三个数字（成功率、P90 首次响应、失败浪费），
 * 完整分析进入 `/roi`。
 *
 * 状态：加载骨架、错误（有旧值则保留旧值 + 重试）、无数据、纯 v1 不可用。
 * 不可用 / 无样本不做成 0。
 */

import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { AlertTriangle, Gauge } from 'lucide-react'
import type { RoiSnapshot } from '@shared/types'
import type { RoiRange } from './api'
import { count, INSUFFICIENT_SAMPLE, money, percentText, roiPercent, seconds } from './format'
import { useRoi } from './useRoi'

export interface SummaryCardProps {
  /** 紧凑模式：用于仪表盘数据库卡片行的第 5 张卡（高度与邻居一致）。 */
  compact?: boolean
  /**
   * 与仪表盘时间范围对应的 ROI 区间。
   *
   * `null` 表示仪表盘选了自定义范围：ROI 快照只支持 7/30/90 天与全部时间，
   * 不拿一个近似区间冒充「跟随仪表盘」。
   */
  range: RoiRange | null
  /** 当前仪表盘时间范围的展示文案（如「近 30 天」）。 */
  rangeLabel: string
}

const PILL =
  'inline-flex items-center whitespace-nowrap rounded-full border border-gray-200 bg-gray-50 px-2 py-0.5 text-[11px] text-gray-600'
const LINK =
  'inline-flex min-h-9 items-center rounded-md px-2 text-xs font-medium text-brand-600 underline-offset-2 hover:bg-brand-50 hover:underline'

function MetricColumn({
  label,
  value,
  sub,
  subTitle,
  compact,
}: {
  label: string
  value: string
  sub: string
  subTitle?: string
  compact?: boolean
}) {
  if (compact) {
    return (
      <div className="flex min-w-0 flex-col-reverse">
        <dt className="mt-0.5 truncate text-[9px] leading-3 text-gray-500" title={label}>
          {label}
        </dt>
        <dd
          className="truncate text-sm font-semibold leading-tight tabular-nums text-gray-900"
          title={subTitle ?? sub}
        >
          {value}
        </dd>
      </div>
    )
  }
  return (
    <div className="min-w-0">
      <dt className="text-xs text-gray-500">{label}</dt>
      <dd className="mt-0.5 text-xl font-semibold leading-tight tabular-nums text-gray-900">
        {value}
      </dd>
      <dd className="mt-0.5 text-xs leading-5 text-gray-500" title={subTitle}>
        {sub}
      </dd>
    </div>
  )
}

function SummaryMetrics({ snapshot, compact }: { snapshot: RoiSnapshot; compact?: boolean }) {
  const { outcomes, latency, cost, unavailable } = snapshot
  const recorded = outcomes.recorded
  const inferred = outcomes.inferred
  // 阈值用原始比例判断，避免四舍五入把 49.6% 当成 50%。
  const lowCoverage = recorded.total > 0 && recorded.measured / recorded.total < 0.5
  const recordedRate = roiPercent(outcomes.recordedCounts.succeeded, recorded.measured)
  const inferredRate = roiPercent(outcomes.inferredCounts.succeeded, inferred.total)
  const outcomesUnavailable = unavailable.some((item) => item.metric === 'outcomes.recorded')

  const ttftCoverage = roiPercent(latency.ttftCoverage.measured, latency.ttftCoverage.total)
  const ttftReady = latency.ttft.sample >= INSUFFICIENT_SAMPLE
  const failedShare = roiPercent(cost.failedWaste, cost.total)

  return (
    <dl
      className={
        compact
          ? 'mt-2 grid grid-cols-3 gap-2'
          : 'mt-3 grid grid-cols-1 gap-3 min-[420px]:grid-cols-3'
      }
    >
      <MetricColumn
        label="成功率"
        value={outcomesUnavailable ? '不可用' : percentText(recordedRate)}
        sub={
          outcomesUnavailable
            ? '当前 OpenCode 版本不提供此数据'
            : lowCoverage
              ? `推断补齐后 ${percentText(inferredRate)} · 样本 ${count(recorded.measured)} / ${count(recorded.total)} 会话`
              : `样本 ${count(recorded.measured)} / ${count(recorded.total)} 会话`
        }
        compact={compact}
      />
      <MetricColumn
        label={compact ? 'P90' : 'P90 首次响应'}
        value={ttftReady ? `${seconds(latency.ttft.p90)}s` : '样本不足'}
        sub={`首 token 覆盖 ${percentText(ttftCoverage)}`}
        subTitle={`${count(latency.ttftCoverage.measured)} / ${count(latency.ttftCoverage.total)} 条消息有首 token 时间`}
        compact={compact}
      />
      <MetricColumn
        label={compact ? '失败浪费' : '失败浪费'}
        value={money(cost.failedWaste)}
        sub={`失败会话成本 · 占总成本 ${percentText(failedShare)}`}
        subTitle={`失败浪费 ${money(cost.failedWaste)} / 总成本 ${money(cost.total)}`}
        compact={compact}
      />
    </dl>
  )
}

function LoadingMetrics({ compact }: { compact?: boolean }) {
  return (
    <div className={compact ? 'mt-2' : 'mt-3'} data-testid="roi-summary-loading">
      <span className="sr-only">正在计算 ROI 摘要…</span>
      <div
        aria-hidden="true"
        className={
          compact ? 'grid grid-cols-3 gap-2' : 'grid grid-cols-1 gap-3 min-[420px]:grid-cols-3'
        }
      >
        {[0, 1, 2].map((index) => (
          <div key={index} className="animate-pulse">
            <div className="h-2.5 w-12 rounded bg-gray-200" />
            <div className={compact ? 'mt-1.5 h-4 w-14 rounded bg-gray-200' : 'mt-2 h-6 w-20 rounded bg-gray-200'} />
            {!compact && <div className="mt-2 h-3 w-32 max-w-full rounded bg-gray-100" />}
          </div>
        ))}
      </div>
    </div>
  )
}

/** 摘要正文：只有拿到可查询的区间时才挂载，避免为一个不存在的窗口发请求。 */
function SummaryContent({ range, compact }: { range: RoiRange; compact?: boolean }) {
  const { snapshot, pending, error, refresh } = useRoi(range, 'all')

  const pageUnavailable = snapshot?.unavailable.find((item) => item.metric === 'page') ?? null
  const isEmpty = snapshot != null && !pageUnavailable && snapshot.scope.countedSessions === 0

  if (pending) return <LoadingMetrics compact={compact} />

  if (!snapshot && error) {
    return (
      <div
        role="alert"
        className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-xs text-amber-900"
      >
        <AlertTriangle size={13} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">ROI 摘要加载失败：{error}</span>
        <button
          type="button"
          onClick={refresh}
          className="shrink-0 font-medium underline underline-offset-2"
        >
          重试
        </button>
      </div>
    )
  }

  if (pageUnavailable) {
    return (
      <p className="mt-3 text-xs leading-5 text-gray-500">
        <strong className="font-medium text-gray-700">ROI 指标暂不可用。</strong>
        <span className="[overflow-wrap:anywhere]"> {pageUnavailable.reason}</span>
      </p>
    )
  }

  if (isEmpty) {
    return <p className="mt-3 text-xs text-gray-500">打开会话后显示 ROI 摘要。</p>
  }

  if (!snapshot) return <LoadingMetrics />

  return (
    <>
      <SummaryMetrics snapshot={snapshot} compact={compact} />
      {error && (
        <div role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-xs text-amber-800">
          <AlertTriangle size={13} className="shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            更新失败，已保留上次结果：{error}
          </span>
          <button
            type="button"
            onClick={refresh}
            className="shrink-0 font-medium underline underline-offset-2"
          >
            重试
          </button>
        </div>
      )}
    </>
  )
}

export default function SummaryCard({ range, rangeLabel, compact }: SummaryCardProps) {
  let body: ReactNode
  if (range == null) {
    body = (
      <p className="mt-3 text-xs leading-5 text-gray-500">
        自定义时间范围暂不支持 ROI 摘要，请选择近 7 / 30 / 90 天或全部时间。
      </p>
    )
  } else {
    body = <SummaryContent range={range} compact={compact} />
  }

  if (compact) {
    return (
      <section
        aria-labelledby="roi-summary-title"
        className="flex h-[102px] min-w-0 flex-col overflow-hidden rounded-lg border border-gray-200 bg-white px-3 pb-2 pt-2"
      >
        <div className="flex flex-nowrap items-center gap-1.5">
          <span className="text-brand-600">
            <Gauge size={14} aria-hidden="true" />
          </span>
          <h3
            id="roi-summary-title"
            className="whitespace-nowrap text-xs font-semibold tracking-tight text-gray-900"
          >
            ROI 摘要
          </h3>
          <span
            className="inline-flex items-center whitespace-nowrap rounded-full border border-gray-200 bg-gray-50 px-1.5 py-0 text-[9px] leading-4 text-gray-600"
            title="与仪表盘同口径，包含子代理"
          >
            含子代理
          </span>
          <Link
            to="/roi"
            aria-label="查看完整 ROI"
            title="查看完整 ROI"
            className="ml-auto inline-flex h-6 w-6 items-center justify-center rounded text-sm font-medium text-brand-600 hover:bg-brand-50"
          >
            →
          </Link>
        </div>
        <div className="mt-auto min-w-0">{body}</div>
      </section>
    )
  }

  return (
    <section
      aria-labelledby="roi-summary-title"
      className="min-w-0 rounded-lg border border-gray-200 bg-white px-4 pb-4 pt-3.5"
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <span className="text-brand-600">
          <Gauge size={16} aria-hidden="true" />
        </span>
        <h3
          id="roi-summary-title"
          className="min-w-0 text-[15px] font-semibold tracking-tight text-gray-900"
        >
          ROI 摘要
        </h3>
        <span className={PILL} title="与仪表盘同口径，包含子代理">
          含子代理
        </span>
        <span className="text-xs text-gray-500">
          {range == null ? rangeLabel : `${rangeLabel} · 跟随仪表盘时间范围`}
        </span>
        <Link to="/roi" className={`ml-auto ${LINK}`}>
          查看完整 ROI →
        </Link>
      </div>
      {body}
    </section>
  )
}

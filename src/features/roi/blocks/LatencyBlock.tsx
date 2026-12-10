/**
 * 延迟（B3）。
 *
 * 首 token 等待、总时长与输出速度都来自后端分位数；样本 < 20 时只给样本量，
 * 不给结论性文案，也不参与「最快模型」排序。
 */

import type { LatencyBlock as LatencyBlockData, ModelLatencyRow } from '@shared/types'
import { CoverageNote } from '../components/CoverageNote'
import { InsufficientSample } from '../components/InsufficientSample'
import { Metric } from '../components/Metric'
import { SectionCard } from '../components/SectionCard'
import {
  count,
  INSUFFICIENT_SAMPLE,
  percentText,
  roiPercent,
  seconds,
} from '../format'

export interface LatencyBlockProps {
  latency: LatencyBlockData
  onDrill?: () => void
}

const SECOND_UNIT = <span className="ml-0.5 text-sm font-medium text-gray-500">s</span>

function sortModelRows(rows: ModelLatencyRow[]): ModelLatencyRow[] {
  return [...rows].sort((a, b) => {
    // 样本不足的行排在最后：不参与最快模型排序。
    if (a.sampleInsufficient !== b.sampleInsufficient) return a.sampleInsufficient ? 1 : -1
    if (a.sampleInsufficient) return b.sample - a.sample
    return a.ttft.p50 - b.ttft.p50
  })
}

export default function LatencyBlock({ latency, onDrill }: LatencyBlockProps) {
  const coverage = roiPercent(latency.ttftCoverage.measured, latency.ttftCoverage.total)
  const ttftReady = latency.ttft.sample >= INSUFFICIENT_SAMPLE
  const totalReady = latency.total.sample >= INSUFFICIENT_SAMPLE
  const speedReady = latency.outputSpeed.sample >= INSUFFICIENT_SAMPLE
  const byModel = sortModelRows(latency.byModel)

  const ttftMetric = (label: string, value: number) =>
    ttftReady ? (
      <Metric
        label={label}
        value={
          <>
            {seconds(value)}
            {SECOND_UNIT}
          </>
        }
        sub={`样本 ${count(latency.ttft.sample)} 条消息`}
      />
    ) : (
      <Metric
        label={label}
        value="样本不足"
        sub={`${count(latency.ttft.sample)} 条消息，少于 20`}
      />
    )

  return (
    <SectionCard
      id="latency"
      title="延迟"
      coverage={`消息 ${count(latency.ttftCoverage.measured)} / ${count(latency.ttftCoverage.total)} · 覆盖 ${percentText(coverage)}`}
      drill={onDrill ? { onClick: onDrill } : undefined}
      footnote={
        <>
          <strong>延迟口径：</strong>
          首 token 等待 = 首个 token 时间 − 请求时间；总时长 = 完成时间 − 请求时间；输出速度 = 输出 token ÷ 首 token 之后的时间。只统计三个时间戳齐全且差值大于 0 的消息；分位数在扫描完成后统一计算。

        </>
      }
    >
      <div className="grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-[repeat(auto-fit,minmax(170px,1fr))]">
        {ttftMetric('首 token 等待 P50', latency.ttft.p50)}
        {ttftMetric('首 token 等待 P90', latency.ttft.p90)}
        {ttftMetric('首 token 等待 P95', latency.ttft.p95)}
      </div>

      <div className="grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-[repeat(auto-fit,minmax(170px,1fr))]">
        <Metric
          label="总时长 P50 / P90"
          value={
            totalReady ? (
              <span className="text-xl">
                {seconds(latency.total.p50)}
                {SECOND_UNIT} / {seconds(latency.total.p90)}
                {SECOND_UNIT}
              </span>
            ) : (
              '样本不足'
            )
          }
          sub={
            totalReady
              ? `从请求到完成 · 样本 ${count(latency.total.sample)} 条`
              : `${count(latency.total.sample)} 条消息，少于 20`
          }
        />
        <Metric
          label="输出速度 P50"
          value={
            speedReady ? (
              <>
                {latency.outputSpeed.p50.toFixed(1)}
                <span className="ml-0.5 text-sm font-medium text-gray-500">token/s</span>
              </>
            ) : (
              '样本不足'
            )
          }
          sub={
            speedReady
              ? `首个 token 之后 · 样本 ${count(latency.outputSpeed.sample)} 条`
              : `${count(latency.outputSpeed.sample)} 条消息，少于 20`
          }
        />
      </div>

      <CoverageNote sinceMs={latency.dataSinceMs}>
        首 token 覆盖{' '}
        <strong>
          {count(latency.ttftCoverage.measured)} / {count(latency.ttftCoverage.total)}
        </strong>{' '}
        条消息（{percentText(coverage)}）· OpenCode 2.4.x 起记录首 token 时间
      </CoverageNote>

      <div className="border-t border-gray-100 pt-3">
        <div className="mb-1.5 flex flex-wrap items-center gap-2">
          <h4 className="text-[13px] font-semibold text-gray-700">按模型 · 首 token P50</h4>
          <span className="text-xs text-gray-500">样本少于 20 不参与排序</span>
        </div>
        {byModel.length === 0 ? (
          <p className="text-xs text-gray-500">当前范围没有可用的模型样本。</p>
        ) : (
          <ul>
            {byModel.map((row) => (
              <li
                key={`${row.provider}:${row.model}:${row.variant}`}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 border-b border-dashed border-gray-100 py-1.5 text-xs last:border-b-0"
              >
                <span
                  className="min-w-0 max-w-full truncate font-medium text-gray-800"
                  title={`${row.provider ? `${row.provider}/` : ''}${row.model}`}
                >
                  {row.model || '未知模型'}
                  {row.variant && <span className="ml-1 text-gray-400">· {row.variant}</span>}
                </span>
                {row.sampleInsufficient ? (
                  <InsufficientSample sample={row.sample} />
                ) : (
                  <span className="tabular-nums text-gray-600">
                    P50 {seconds(row.ttft.p50)}
                    {SECOND_UNIT} · 样本 {count(row.sample)} 条
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </SectionCard>
  )
}

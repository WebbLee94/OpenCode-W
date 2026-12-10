/**
 * 结果与失败原因（B1 + B2）。
 *
 * 主数字永远是记录值；只有记录覆盖 < 50% 时才并列推断值并给出警告。
 * 失败原因按用户语言归并（原始类型只在 Doctor 中展示）。
 */

import { AlertTriangle } from 'lucide-react'
import type { ErrorDayRow, ErrorsBlock, OutcomesBlock, Unavailable } from '@shared/types'
import { CoverageNote } from '../components/CoverageNote'
import { Metric, Provenance } from '../components/Metric'
import { SectionCard } from '../components/SectionCard'
import { Unavailable as UnavailableBox } from '../components/Unavailable'
import {
  count,
  errorKindLabel,
  percentText,
  roiPercent,
  shortDate,
} from '../format'

export interface OutcomeBlockProps {
  outcomes: OutcomesBlock
  errors: ErrorsBlock
  unavailable?: Unavailable[]
  onDrill?: () => void
  onShare?: () => void
  onDiagnose?: () => void
}

function ErrorTrend({ days }: { days: ErrorDayRow[] }) {
  const max = Math.max(1, ...days.map((day) => day.count))
  const sum = days.reduce((total, day) => total + day.count, 0)
  const summary = days.map((day) => `${day.date} ${count(day.count)} 次`).join('，')
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div
        className="flex h-12 items-end gap-1"
        role="img"
        aria-label={`最近 14 天错误趋势：${summary}；合计 ${count(sum)} 次`}
      >
        {days.map((day, index) => (
          <span
            key={day.date}
            className={`min-w-1 max-w-3 flex-1 basis-0 rounded-t ${
              index === days.length - 1 ? 'bg-blue-500' : 'bg-blue-200'
            }`}
            style={{ height: `${Math.max(8, Math.round((day.count / max) * 100))}%` }}
            title={`${day.date}：${count(day.count)} 次`}
          />
        ))}
      </div>
      <div className="text-[11px] leading-5 text-gray-500">
        最近 14 天错误分布
        <br />
        最高 {count(max)} 次 · 合计 {count(sum)} 次
      </div>
    </div>
  )
}

export default function OutcomeBlock({
  outcomes,
  errors,
  unavailable = [],
  onDrill,
  onShare,
  onDiagnose,
}: OutcomeBlockProps) {
  const recorded = outcomes.recorded
  const inferred = outcomes.inferred
  const coverage = roiPercent(recorded.measured, recorded.total)
  // 阈值用原始比例判断，避免四舍五入把 49.6% 当成 50%。
  const low = recorded.total > 0 && recorded.measured / recorded.total < 0.5
  const recordedUnavailable = unavailable.find((item) => item.metric === 'outcomes.recorded')
  const retriesUnavailable = unavailable.find((item) => item.metric === 'errors.retries')

  const recordedRate = roiPercent(outcomes.recordedCounts.succeeded, recorded.measured)
  const inferredRate = roiPercent(outcomes.inferredCounts.succeeded, inferred.total)

  // 高覆盖时失败数与记录值一致；低覆盖时改用推断值并明确标注。
  const failCounts = low ? outcomes.inferredCounts : outcomes.recordedCounts
  const topCauses = [...errors.byType].slice(0, 5)
  const maxCause = Math.max(1, ...topCauses.map((row) => row.count))

  return (
    <SectionCard
      id="outcome"
      title="结果与失败原因"
      coverage={`样本 ${count(recorded.measured)} / ${count(recorded.total)} 会话 · 覆盖 ${percentText(coverage)}`}
      drill={onDrill ? { onClick: onDrill } : undefined}
      share={onShare ? { onClick: onShare } : undefined}
      footnote={
        <>
          <strong>结果来源：</strong>OpenCode 2.4.x 起记录会话结果。
          <strong>推断规则：</strong>
          无记录时看会话最后一条回复——正常结束（含工具调用）为完成；有错误或异常结束为失败；被中断为中断；没有结束标记为未结束。
          <strong>重试口径：</strong>
          自动重试是上游对单次请求的重试记录，会话恢复是中断后继续同一会话；同一会话里再次提问不算重试。错误类型已按用户语言归并，原始类型只在诊断中展示。
        </>
      }
    >
      {recordedUnavailable && (
        <UnavailableBox reason={recordedUnavailable.reason} onDiagnose={onDiagnose} />
      )}

      <div className="grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-[repeat(auto-fit,minmax(170px,1fr))]">
        {!recordedUnavailable && (
          <Metric
            label={
              <>
                成功率 <Provenance kind="recorded" />
              </>
            }
            value={percentText(recordedRate)}
            sub={
              low
                ? `样本 ${count(recorded.measured)} / ${count(recorded.total)} 会话 · 覆盖 ${percentText(coverage)}`
                : `${count(outcomes.recordedCounts.succeeded)} / ${count(recorded.measured)} 会话成功`
            }
          />
        )}
        {low && (
          <Metric
            tone="inferred"
            label={
              <>
                成功率 <Provenance kind="inferred" />
              </>
            }
            value={percentText(inferredRate)}
            sub={`补齐其余 ${count(Math.max(0, recorded.total - recorded.measured))} 个会话后`}
          />
        )}
        <Metric
          label="失败 / 中断 / 未结束"
          value={
            <span className="text-xl">
              {count(failCounts.failed)} / {count(failCounts.interrupted)} /{' '}
              {count(failCounts.unfinished)}
            </span>
          }
          sub={low ? '推断后的会话数' : '记录值 · 会话数'}
        />
      </div>

      <CoverageNote>
        样本 <strong>{count(recorded.measured)} / {count(recorded.total)}</strong> 会话 · 覆盖{' '}
        <strong>{percentText(coverage)}</strong>
        {recorded.measured < recorded.total && (
          <>
            {' '}· 推断补齐后{' '}
            <strong>
              {count(outcomes.inferredCounts.succeeded)} / {count(inferred.total)}
            </strong>{' '}
            成功
          </>
        )}
      </CoverageNote>

      {low && !recordedUnavailable && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-xs leading-6 text-amber-900">
          <AlertTriangle size={13} className="mt-1 shrink-0" aria-hidden="true" />
          <span>
            <strong>记录值只覆盖 {percentText(coverage)} 的会话：</strong>
            OpenCode 从 2.4.x 起才记录结果；更早会话为推断值，两个数字不要混读。
          </span>
        </div>
      )}

      <div className="border-t border-gray-100 pt-3">
        <div className="mb-1.5 flex flex-wrap items-center gap-2">
          <h4 className="text-[13px] font-semibold text-gray-700">失败原因 Top 5</h4>
          <span className="text-xs text-gray-500">按错误次数；一条消息最多计一次</span>
        </div>
        {topCauses.length === 0 ? (
          <p className="text-xs text-gray-500">当前范围没有失败记录。</p>
        ) : (
          <ul>
            {topCauses.map((row) => (
              <li
                key={row.kind}
                className="flex flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-dashed border-gray-100 py-1.5 text-xs last:border-b-0"
              >
                <span className="w-32 shrink-0 font-medium text-gray-700">
                  {errorKindLabel(row.kind)}
                </span>
                <span className="h-1.5 min-w-16 flex-1 overflow-hidden rounded-full bg-gray-100" aria-hidden="true">
                  <span
                    className="block h-full rounded-full bg-gray-400"
                    style={{ width: `${Math.max(3, Math.round((row.count / maxCause) * 100))}%` }}
                  />
                </span>
                <span className="w-16 shrink-0 text-right font-semibold tabular-nums text-gray-900">
                  {count(row.count)} 次
                </span>
                <span className="basis-full text-gray-500 sm:basis-auto sm:flex-1 sm:text-right">
                  {count(row.sessions)} 会话 · 最近 {shortDate(row.lastSeenMs)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-600">
        <span>
          自动重试{' '}
          <strong className="font-semibold text-gray-900">
            {count(errors.retries.autoRetries)}
          </strong>{' '}
          次
        </span>
        {retriesUnavailable ? (
          <span className="text-gray-500">会话恢复次数：当前 OpenCode 版本不记录</span>
        ) : (
          <span>
            会话恢复{' '}
            <strong className="font-semibold text-gray-900">
              {count(errors.retries.resumeSessions)}
            </strong>{' '}
            个（{count(errors.retries.resumeAttempts)} 次）
          </span>
        )}
      </div>

      {errors.byDay.length > 0 && <ErrorTrend days={errors.byDay} />}
    </SectionCard>
  )
}

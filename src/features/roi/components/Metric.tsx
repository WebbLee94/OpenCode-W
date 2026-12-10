/**
 * 指标卡与「记录值 / 推断值」来源标记。
 *
 * 数字必须可核对：记录值用实线蓝标，推断值用虚线灰标 + ≈，
 * 推断规则由区块脚注解释。
 */

import type { ReactNode } from 'react'

export interface MetricProps {
  label: ReactNode
  value: ReactNode
  sub?: ReactNode
  /** `inferred` 用虚线 + 灰字表示推断值。 */
  tone?: 'default' | 'inferred'
}

export function Metric({ label, value, sub, tone = 'default' }: MetricProps) {
  const inferred = tone === 'inferred'
  return (
    <div className="min-w-0 rounded-lg border border-gray-200/80 bg-gray-50/40 px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-gray-500">
        {label}
      </div>
      <div
        className={`mt-1 text-2xl font-semibold leading-tight tabular-nums ${
          inferred
            ? 'w-fit border-b border-dotted border-gray-400 text-gray-600'
            : 'text-gray-900'
        }`}
      >
        {value}
      </div>
      {sub && <div className="mt-1 text-xs leading-5 text-gray-500">{sub}</div>}
    </div>
  )
}

/** 结果来源标记：记录值（实线蓝）/ 推断值（虚线灰 + ≈）。 */
export function Provenance({ kind }: { kind: 'recorded' | 'inferred' }) {
  if (kind === 'recorded') {
    return (
      <span className="inline-flex items-center rounded border border-blue-200 bg-blue-50 px-1.5 py-px text-[10.5px] font-semibold text-blue-700">
        记录值
      </span>
    )
  }
  return (
    <span
      className="inline-flex items-center gap-0.5 rounded border border-dashed border-gray-400 bg-white px-1.5 py-px text-[10.5px] font-semibold text-gray-600"
      title="推断规则见本区块脚注"
    >
      <span aria-hidden="true">≈</span>推断值
    </span>
  )
}

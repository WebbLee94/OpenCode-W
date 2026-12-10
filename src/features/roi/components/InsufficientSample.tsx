/**
 * 样本不足标记（分组样本 < 20）。
 *
 * 只陈述样本量与阈值：不给结论性文案，不参与排序。
 */

import { count } from '../format'

export interface InsufficientSampleProps {
  sample: number
  unit?: string
}

export function InsufficientSample({ sample, unit = '条消息' }: InsufficientSampleProps) {
  return (
    <span className="inline-flex items-center rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">
      样本不足（{count(sample)} {unit}，少于 20）
    </span>
  )
}

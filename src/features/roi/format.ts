/**
 * ROI 区块共用的展示格式化。
 *
 * 只做「数字 → 用户语言」的转换，不聚合任何统计口径（口径全部由后端
 * `roi_snapshot` 给出）。所有百分比都必须与样本量一起展示，禁止裸比例。
 */

import { formatNumber, toLocalDateString } from '@/lib/format'

/** 分组样本低于该值时不给出结论性文案，也不参与排序。 */
export const INSUFFICIENT_SAMPLE = 20

/** 覆盖率百分比（整数）；分母为 0 时返回 null（没有样本，不冒充 0%）。 */
export function roiPercent(part: number, whole: number): number | null {
  if (!Number.isFinite(part) || !Number.isFinite(whole) || whole <= 0) return null
  return Math.round((part / whole) * 100)
}

/** `null` 显示为占位符，而不是 0%。 */
export function percentText(value: number | null): string {
  return value == null ? '—' : `${value}%`
}

/** 毫秒 → 秒（默认 1 位小数，不带单位）。 */
export function seconds(ms: number, digits = 1): string {
  if (!Number.isFinite(ms)) return '—'
  return (ms / 1000).toFixed(digits)
}

/** 金额：两位小数，负数用真正的减号。 */
export function money(amount: number): string {
  if (!Number.isFinite(amount)) return '$0.00'
  return amount < 0 ? `−$${Math.abs(amount).toFixed(2)}` : `$${amount.toFixed(2)}`
}

/** 带符号的差额（对账用）。 */
export function signedMoney(amount: number): string {
  if (!Number.isFinite(amount)) return '$0.00'
  return `${amount < 0 ? '−' : '+'}$${Math.abs(amount).toFixed(2)}`
}

/** 千分位整数。 */
export function count(value: number): string {
  return formatNumber(value)
}

/** 本地日期 `YYYY-MM-DD`（不用 UTC，避免跨时区差一天）。 */
export function localDate(ms: number): string {
  return toLocalDateString(new Date(ms))
}

/** 本地短日期 `MM-DD`，用于「最近出现」。 */
export function shortDate(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 本地时间戳 `YYYY-MM-DD HH:mm:ss`（页头「计算于」）。 */
export function localTimestamp(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** 本地短时间 `MM-DD HH:mm`（列表的「最近活跃」）。 */
export function shortTimestamp(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 错误分类 → 用户语言（原始类型只在 Doctor 中展示）。 */
export function errorKindLabel(kind: string): string {
  switch (kind) {
    case 'server':
      return '服务端错误'
    case 'quota':
      return '额度或频率限制'
    case 'transport':
      return '连接中断'
    case 'invalid':
      return '模型输出或请求异常'
    case 'aborted':
      return '被中断'
    default:
      return '其他错误'
  }
}

/** 结果分片的用户语言。 */
export function outcomeLabel(outcome: string): string {
  switch (outcome) {
    case 'succeeded':
      return '成功'
    case 'failed':
      return '失败'
    case 'interrupted':
      return '中断'
    case 'unfinished':
      return '未结束'
    default:
      return outcome
  }
}

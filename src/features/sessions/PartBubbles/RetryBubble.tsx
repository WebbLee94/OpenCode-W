import { RotateCcw } from 'lucide-react'
import { PartRow } from './PartBubbleShell'
import type { PartBubbleProps } from './partProps'

/**
 * 后端在不同版本里把 retry.error 映射成字符串或对象，展示层两种都要能读。
 * 对象优先取 message，再退回 JSON，避免出现 "[object Object]"。
 */
function errorText(error: unknown): string | undefined {
  if (error === undefined || error === null) return undefined
  if (typeof error === 'string') return error
  if (typeof error === 'object') {
    const e = error as { message?: unknown; name?: unknown; data?: { message?: unknown } }
    if (typeof e.message === 'string' && e.message) return e.message
    if (typeof e.data?.message === 'string' && e.data.message) return e.data.message
    if (typeof e.name === 'string' && e.name) return e.name
    try {
      return JSON.stringify(error, null, 2)
    } catch {
      return undefined
    }
  }
  return String(error)
}

/** 步骤内异常行：默认折叠，展开后是原始错误 */
export default function RetryBubble({ part }: PartBubbleProps) {
  const text = errorText(part.retryError)
  const attempt = part.retryAttempt
  const statusCode = part.retryStatusCode
  const retryable = part.retryRetryable
  const meta = [
    part.retryTime ? new Date(part.retryTime).toLocaleString() : undefined,
    statusCode !== undefined ? `HTTP ${statusCode}` : undefined,
  ].filter(Boolean).join(' · ')
  // “不可重试”是上游明确记录的事实，比单纯“有错误”更能帮助用户决定下一步
  const statusLabel = retryable === false ? '不可重试' : text ? '有错误' : '无错误详情'
  return (
    <PartRow
      icon={<RotateCcw size={14} />}
      tone="danger"
      title={attempt !== undefined ? `重试第 ${attempt} 次` : '重试'}
      meta={meta || undefined}
      status={<span className="text-red-600">{statusLabel}</span>}
      collapsible={Boolean(text)}
      defaultExpanded={false}
      expandLabel="错误详情"
    >
      {text && (
        <pre className="max-h-64 max-w-full overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-all rounded border border-red-200 bg-red-50 p-2 text-xs text-red-800">
          {text}
        </pre>
      )}
    </PartRow>
  )
}

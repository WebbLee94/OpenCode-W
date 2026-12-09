import type { StorageSessionRow } from '@shared/types'
import { Link } from 'react-router'
import { formatBytes, formatNumber, formatRelativeTime } from '@/lib/format'

interface SessionTableProps {
  sessions: StorageSessionRow[]
  loading: boolean
  refreshing?: boolean
  error: string | null
  offset: number
  total: number
  onPrev: () => void
  onNext: () => void
  onOpenSession: (session: StorageSessionRow) => void
}

function CleanupLink() {
  return (
    <p className="text-sm text-gray-500 mt-2">
      在清理向导中选择要删除的会话：
      <Link to="/cleanup" className="text-brand-700 underline underline-offset-2 hover:text-brand-800">
        去清理向导
      </Link>
    </p>
  )
}

export default function SessionTable({
  sessions,
  loading,
  refreshing = false,
  error,
  offset,
  total,
  onPrev,
  onNext,
  onOpenSession,
}: SessionTableProps) {
  if (loading) {
    return (
      <div className="bg-white rounded-lg border border-gray-200 p-5 animate-pulse">
        <div className="h-4 bg-gray-200 rounded w-32 mb-4" />
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-10 bg-gray-100 rounded" />
          ))}
        </div>
      </div>
    )
  }

  if (error && sessions.length === 0) {
    return (
      <div className="bg-white rounded-lg border border-red-200 p-5">
        <p className="text-sm font-medium text-red-700">加载会话明细失败</p>
        <p className="text-sm text-gray-600 mt-1 break-words">{error}</p>
        <CleanupLink />
      </div>
    )
  }

  if (sessions.length === 0) {
    return (
      <div className="bg-white rounded-lg border border-gray-200 p-8 text-center">
        <p className="text-sm font-medium text-gray-700">这个项目下暂无会话</p>
        <p className="text-sm text-gray-500 mt-1">有会话后，可在这里查看可回收估算。</p>
        <CleanupLink />
      </div>
    )
  }

  const start = total === 0 ? 0 : offset + 1
  const end = total === 0 ? 0 : Math.min(offset + sessions.length, total)
  const canPrev = offset > 0
  const canNext = offset + sessions.length < total

  return (
    <div className="bg-white rounded-lg border border-gray-200 overflow-hidden">
      <div className="px-5 py-4 border-b border-gray-100 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-gray-800">会话明细</h3>
            {refreshing && <span className="text-xs text-gray-400">刷新中…</span>}
          </div>
          <p className="text-sm text-gray-500 mt-1">点击会话可查看内容块构成。</p>
          <p className="text-sm text-gray-500 mt-1">
            在清理向导中选择要删除的会话：
            <Link to="/cleanup" className="text-brand-700 underline underline-offset-2 hover:text-brand-800">
              去清理向导
            </Link>
          </p>
          {error && <p className="text-xs text-amber-700 mt-2">刷新失败，已保留上次结果：{error}</p>}
        </div>
        <div className="flex items-center gap-2 text-sm text-gray-600 shrink-0">
          <span className="tabular-nums">第 {start}–{end} 条 / 共 {total} 条</span>
          <button
            type="button"
            onClick={onPrev}
            disabled={!canPrev}
            className="px-2.5 py-1.5 rounded-md border border-gray-200 text-gray-700 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            上一页
          </button>
          <button
            type="button"
            onClick={onNext}
            disabled={!canNext}
            className="px-2.5 py-1.5 rounded-md border border-gray-200 text-gray-700 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            下一页
          </button>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="bg-gray-50 text-gray-600">
              <th className="text-left font-medium px-4 py-3">会话</th>
              <th className="text-right font-medium px-4 py-3">消息数</th>
              <th className="text-right font-medium px-4 py-3">可回收</th>
              <th className="text-right font-medium px-4 py-3">历史归档</th>
              <th className="text-right font-medium px-4 py-3">最近活跃</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {sessions.map((row) => (
              <tr key={row.sessionId} className="hover:bg-gray-50">
                <td className="px-4 py-3">
                  <button
                    type="button"
                    className="text-left text-gray-900 font-medium hover:text-brand-700 hover:underline underline-offset-2"
                    onClick={() => onOpenSession(row)}
                    title={row.title}
                  >
                    {row.title || '未命名会话'}
                  </button>
                </td>
                <td className="px-4 py-3 text-right text-gray-700 tabular-nums">{formatNumber(row.messageCount)}</td>
                <td className="px-4 py-3 text-right text-gray-700 tabular-nums">约 {formatBytes(row.reclaimableBytes)}</td>
                <td className="px-4 py-3 text-right text-gray-700 tabular-nums">约 {formatBytes(row.archiveBytes)}</td>
                <td className="px-4 py-3 text-right text-gray-500 tabular-nums whitespace-nowrap">
                  {row.lastActive > 0 ? formatRelativeTime(row.lastActive) : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

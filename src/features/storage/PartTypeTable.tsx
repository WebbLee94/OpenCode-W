import type { StoragePartTypeRow } from '@shared/types'
import { formatBytes, formatNumber } from '@/lib/format'

interface PartTypeTableProps {
  sessionTitle: string
  rows: StoragePartTypeRow[]
  loading: boolean
  refreshing?: boolean
  error: string | null
  isV1: boolean
  capabilitiesLoading: boolean
}

const SOURCE_LABELS: Record<string, string> = {
  event: '事件归档',
  archive: '事件归档',
  archive_event: '事件归档',
  message: '消息正文',
  session_message: '消息正文',
  part: '内容块',
  session_part: '内容块',
  content_block: '内容块',
}

const PART_TYPE_LABELS: Record<string, string> = {
  text: '文本',
  reasoning: '推理',
  'tool-call': '工具调用',
  tool_call: '工具调用',
  'tool-result': '工具结果',
  tool_result: '工具结果',
  file: '文件',
  image: '图片',
  patch: '补丁',
  snapshot: '快照',
  step: '步骤',
  agent: '代理',
  compaction: '压缩记录',
}

function sourceLabel(source: string): string {
  const key = source.trim().toLowerCase()
  return SOURCE_LABELS[key] ?? (source || '未知来源')
}

function partTypeLabel(partType: string): string {
  const key = partType.trim()
  return PART_TYPE_LABELS[key] ?? PART_TYPE_LABELS[key.toLowerCase()] ?? (partType || '未知类型')
}

export default function PartTypeTable({
  sessionTitle,
  rows,
  loading,
  refreshing = false,
  error,
  isV1,
  capabilitiesLoading,
}: PartTypeTableProps) {
  if (capabilitiesLoading) {
    return (
      <div className="bg-white rounded-lg border border-gray-200 p-8 text-center">
        <p className="text-sm font-medium text-gray-700">正在检测兼容性…</p>
        <p className="text-sm text-gray-500 mt-1">确认数据库版本后再显示内容块构成。</p>
      </div>
    )
  }

  if (isV1) {
    return (
      <div className="bg-white rounded-lg border border-gray-200 p-8 text-center">
        <p className="text-sm font-medium text-gray-700">旧版口径不提供</p>
        <p className="text-sm text-gray-500 mt-1">当前数据库是旧版口径，暂不支持按内容块类型查看占用。</p>
      </div>
    )
  }

  if (loading) {
    return (
      <div className="bg-white rounded-lg border border-gray-200 p-5 animate-pulse">
        <div className="h-4 bg-gray-200 rounded w-40 mb-4" />
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-10 bg-gray-100 rounded" />
          ))}
        </div>
      </div>
    )
  }

  if (error && rows.length === 0) {
    return (
      <div className="bg-white rounded-lg border border-red-200 p-5">
        <p className="text-sm font-medium text-red-700">加载内容块构成失败</p>
        <p className="text-sm text-gray-600 mt-1 break-words">{error}</p>
      </div>
    )
  }

  if (rows.length === 0) {
    return (
      <div className="bg-white rounded-lg border border-gray-200 p-8 text-center">
        <p className="text-sm font-medium text-gray-700">暂无内容块明细</p>
        <p className="text-sm text-gray-500 mt-1">这个会话没有可展示的内容块占用数据。</p>
      </div>
    )
  }

  return (
    <div className="bg-white rounded-lg border border-gray-200 overflow-hidden">
      <div className="px-5 py-4 border-b border-gray-100">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold text-gray-800">内容块构成</h3>
          {refreshing && <span className="text-xs text-gray-400">刷新中…</span>}
        </div>
        <p className="text-sm text-gray-500 mt-1">当前会话：{sessionTitle}</p>
        {error && <p className="text-xs text-amber-700 mt-2">刷新失败，已保留上次结果：{error}</p>}
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="bg-gray-50 text-gray-600">
              <th className="text-left font-medium px-5 py-3">类型</th>
              <th className="text-left font-medium px-4 py-3">来源</th>
              <th className="text-right font-medium px-4 py-3">数量</th>
              <th className="text-right font-medium px-4 py-3">唯一内容大小</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {rows.map((row) => (
              <tr key={`${row.source}-${row.partType}`} className="hover:bg-gray-50">
                <td className="px-5 py-3 text-gray-900 font-medium">{partTypeLabel(row.partType)}</td>
                <td className="px-4 py-3 text-gray-700">{sourceLabel(row.source)}</td>
                <td className="px-4 py-3 text-right text-gray-700 tabular-nums">{formatNumber(row.count)}</td>
                <td className="px-4 py-3 text-right text-gray-700 tabular-nums">约 {formatBytes(row.uniqueBytes)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

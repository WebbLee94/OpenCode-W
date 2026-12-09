import { ChevronRight } from 'lucide-react'
import type { StorageProjectRow } from '@shared/types'
import { formatBytes, formatNumber, tildifyPath } from '@/lib/format'
import { useHomePath } from '@/lib/useHomePath'

interface ProjectTableProps {
  projects: StorageProjectRow[]
  loading: boolean
  refreshing?: boolean
  error: string | null
  onSelectProject: (project: StorageProjectRow) => void
}

function reclaimableBytes(row: StorageProjectRow): number {
  return Math.max(0, row.messageBytes) + Math.max(0, row.partBytes)
}

export default function ProjectTable({ projects, loading, refreshing = false, error, onSelectProject }: ProjectTableProps) {
  const homePath = useHomePath()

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

  if (error && projects.length === 0) {
    return (
      <div className="bg-white rounded-lg border border-red-200 p-5">
        <p className="text-sm font-medium text-red-700">加载项目占用失败</p>
        <p className="text-sm text-gray-600 mt-1 break-words">{error}</p>
      </div>
    )
  }

  if (projects.length === 0) {
    return (
      <div className="bg-white rounded-lg border border-gray-200 p-8 text-center">
        <p className="text-sm font-medium text-gray-700">暂无项目数据</p>
        <p className="text-sm text-gray-500 mt-1">连接数据库后可查看各项目占用。</p>
      </div>
    )
  }

  return (
    <div className="bg-white rounded-lg border border-gray-200 overflow-hidden">
      <div className="px-5 py-4 border-b border-gray-100">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold text-gray-800">按项目查看</h3>
          {refreshing && <span className="text-xs text-gray-400">刷新中…</span>}
        </div>
        <p className="text-sm text-gray-500 mt-1">选择一个项目，查看会话明细与可回收估算。</p>
        {error && <p className="text-xs text-amber-700 mt-2">刷新失败，已保留上次结果：{error}</p>}
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="bg-gray-50 text-gray-600">
              <th className="text-left font-medium px-5 py-3">项目</th>
              <th className="text-right font-medium px-4 py-3">会话数</th>
              <th className="text-right font-medium px-4 py-3">可回收</th>
              <th className="text-right font-medium px-4 py-3">历史归档</th>
              <th className="text-right font-medium px-4 py-3">总计</th>
              <th className="w-10 px-3 py-3" aria-hidden="true" />
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {projects.map((row) => {
              const reclaimable = reclaimableBytes(row)
              const key = row.projectId ?? row.projectName
              // 仅展示脱敏；下钻等动作仍使用原始 projectName
              const displayName = tildifyPath(row.projectName, homePath)
              const rowContent = (
                <>
                  <td className="px-5 py-3">
                    <div className="min-w-0">
                      <p className={`font-medium ${row.drillable ? 'text-gray-900' : 'text-gray-600'}`}>
                        {displayName}
                      </p>
                      {!row.drillable && (
                        <p className="text-xs text-gray-400 mt-0.5">不可下钻</p>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right text-gray-700 tabular-nums">{formatNumber(row.sessionCount)}</td>
                  <td className="px-4 py-3 text-right text-gray-700 tabular-nums">约 {formatBytes(reclaimable)}</td>
                  <td className="px-4 py-3 text-right text-gray-700 tabular-nums">约 {formatBytes(row.archiveBytes)}</td>
                  <td className="px-4 py-3 text-right text-gray-900 font-medium tabular-nums">约 {formatBytes(row.totalBytes)}</td>
                  <td className="px-3 py-3 text-right text-gray-400">
                    {row.drillable ? <ChevronRight size={16} className="inline-block" /> : null}
                  </td>
                </>
              )

              if (!row.drillable) {
                return (
                  <tr key={key} className="bg-gray-50/40 text-gray-500" aria-disabled="true">
                    {rowContent}
                  </tr>
                )
              }

              return (
                <tr
                  key={key}
                  className="hover:bg-gray-50 cursor-pointer focus-within:bg-gray-50"
                  onClick={() => onSelectProject(row)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      onSelectProject(row)
                    }
                  }}
                  tabIndex={0}
                  role="button"
                  aria-label={`查看项目 ${displayName}`}
                >
                  {rowContent}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

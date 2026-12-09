import { useMemo, useState } from 'react'
import { AlertCircle, Database, Info, Loader2, RefreshCw } from 'lucide-react'
import type { StorageCategory, StorageMeasurement } from '@shared/types'
import { formatBytes } from '@/lib/format'
import { useStorageOverview } from './useStorage'

type CategoryMeta = {
  label: string
  description: string
  color: string
  barClass: string
  dotClass: string
  reclaimable?: boolean
}

const CATEGORY_META: Record<string, CategoryMeta> = {
  messages: {
    label: '消息正文',
    description: '会话里的消息内容。删除不需要的会话后，可以回收这部分空间。',
    color: '#3B82F6',
    barClass: 'bg-blue-500',
    dotClass: 'bg-blue-500',
    reclaimable: true,
  },
  content_blocks: {
    label: '内容块',
    description: '消息里的内容块（如文本片段、工具结果等）。删除会话后可一起回收。',
    color: '#60A5FA',
    barClass: 'bg-blue-400',
    dotClass: 'bg-blue-400',
    reclaimable: true,
  },
  archive: {
    label: '历史归档（旧版过程记录）',
    description: '旧版 OpenCode 留下的过程记录。删除会话不会删除旧版过程记录；v1.6 不提供旧版过程记录清理。',
    color: '#F59E0B',
    barClass: 'bg-amber-400',
    dotClass: 'bg-amber-400',
  },
  index_overhead: {
    label: '查询索引与存储开销',
    description: '用于加快查询的索引和数据库存储开销。删除数据后可能部分减少。',
    color: '#94A3B8',
    barClass: 'bg-slate-400',
    dotClass: 'bg-slate-400',
  },
  freelist: {
    label: '空闲空间',
    description: '已经释放、但文件还没缩小的空间。清理会尝试整理数据库（VACUUM）：成功则文件缩小；失败时这部分空间仍可被新数据复用。',
    color: '#CBD5E1',
    barClass: 'bg-slate-300',
    dotClass: 'bg-slate-300',
  },
  wal: {
    label: '写入日志',
    description: '数据库的写入日志。自动合并后通常会变小，不等于数据丢失。',
    color: '#E2E8F0',
    barClass: 'bg-slate-200',
    dotClass: 'bg-slate-200',
  },
  legacy_frozen: {
    label: '旧版冻结副本',
    description: '混合库里的旧版冻结数据。v1.6 只读展示，不参与清理。',
    color: '#A78BFA',
    barClass: 'bg-violet-400',
    dotClass: 'bg-violet-400',
  },
  other: {
    label: '其他数据',
    description: '其他元数据和小型数据。',
    color: '#D1D5DB',
    barClass: 'bg-gray-300',
    dotClass: 'bg-gray-300',
  },
}

const CATEGORY_ORDER = [
  'messages',
  'content_blocks',
  'archive',
  'index_overhead',
  'freelist',
  'wal',
  'legacy_frozen',
  'other',
]

function getMeta(key: string): CategoryMeta {
  return (
    CATEGORY_META[key] ?? {
      label: key,
      description: '这部分数据暂时无法识别。',
      color: '#9CA3AF',
      barClass: 'bg-gray-300',
      dotClass: 'bg-gray-300',
    }
  )
}

function measurementBadge(m: StorageMeasurement): { text: string; className: string } {
  switch (m) {
    case 'fast':
      return { text: '约 · 快速估算', className: 'bg-amber-50 text-amber-700 border-amber-200' }
    case 'computing':
      return { text: '精确计算中…', className: 'bg-blue-50 text-blue-700 border-blue-200' }
    case 'exact':
      return { text: '精确 · 按磁盘实际占用', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' }
    default:
      return { text: '约 · 快速估算', className: 'bg-gray-50 text-gray-600 border-gray-200' }
  }
}

function sortCategories(categories: StorageCategory[]): StorageCategory[] {
  return [...categories].sort((a, b) => {
    const ia = CATEGORY_ORDER.indexOf(a.key)
    const ib = CATEGORY_ORDER.indexOf(b.key)
    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib)
  })
}

function pct(bytes: number, total: number): number {
  if (total <= 0) return 0
  return (bytes / total) * 100
}

export default function Overview() {
  const { overview, status, error, refresh, isRefreshing, pollTimedOut } = useStorageOverview()
  const [showExplainer, setShowExplainer] = useState(true)

  const categories = useMemo(() => sortCategories(overview?.categories ?? []), [overview])

  const reclaimableBytes = useMemo(() => {
    return (overview?.categories ?? [])
      .filter((c) => c.key === 'messages' || c.key === 'content_blocks')
      .reduce((sum, c) => sum + Math.max(0, c.bytes), 0)
  }, [overview])

  const archiveBytes = useMemo(() => {
    return (overview?.categories ?? [])
      .filter((c) => c.key === 'archive')
      .reduce((sum, c) => sum + Math.max(0, c.bytes), 0)
  }, [overview])

  if (status === 'loading') {
    return (
      <div className="space-y-4">
        <div className="bg-white rounded-lg border border-gray-200 p-6 animate-pulse">
          <div className="h-4 bg-gray-200 rounded w-40 mb-4" />
          <div className="h-6 bg-gray-100 rounded w-full mb-4" />
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-20 bg-gray-100 rounded" />
            ))}
          </div>
        </div>
      </div>
    )
  }

  if (status === 'error') {
    return (
      <div className="bg-white rounded-lg border border-red-200 p-6">
        <div className="flex items-start gap-3">
          <AlertCircle className="text-red-500 mt-0.5" size={20} />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-red-700">加载存储构成失败</p>
            <p className="text-sm text-gray-600 mt-1 break-words">{error || '未知错误'}</p>
            <button
              onClick={() => void refresh(true)}
              className="mt-3 inline-flex items-center gap-1.5 px-3 py-1.5 text-sm text-brand-600 border border-brand-300 rounded-md hover:bg-brand-50 transition-colors"
            >
              <RefreshCw size={14} />
              重试
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (status === 'empty' || !overview) {
    return (
      <div className="bg-white rounded-lg border border-gray-200 p-10 text-center">
        <Database size={36} className="mx-auto text-gray-300 mb-3" />
        <p className="text-base font-medium text-gray-700">还没有可归因的数据</p>
        <p className="text-sm text-gray-500 mt-1">打开会话或连接数据库后再来查看</p>
      </div>
    )
  }

  const badge = measurementBadge(overview.measurement)
  const total = overview.totalBytes > 0 ? overview.totalBytes : overview.fileBytes
  const isApprox = overview.measurement !== 'exact'
  const isCategoryLoading = overview.measurement === 'computing' && categories.length === 0 && !overview.refreshing
  // 轮询超时后不再显示「更新中…」/旋转图标：保留最后一次数据，手动刷新可重新开始。
  const isRefreshingData = !pollTimedOut && (overview.refreshing || (overview.measurement === 'computing' && categories.length > 0))
  const badgeText = isCategoryLoading ? '正在统计分类…' : (isRefreshingData ? '更新中…' : badge.text)
  const showSpinner = !pollTimedOut && (overview.measurement === 'computing' || overview.refreshing)

  return (
    <div className="space-y-4">
      {/* Measurement + total */}
      <div className="bg-white rounded-lg border border-gray-200 p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-base font-semibold text-gray-900">总览</h3>
              <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-xs rounded-full border ${(isCategoryLoading || isRefreshingData) ? 'bg-blue-50 text-blue-700 border-blue-200' : badge.className}`}>
                {showSpinner && <Loader2 size={12} className="animate-spin" />}
                {badgeText}
              </span>
              {overview.partial && (
                <span className="inline-flex items-center px-2 py-0.5 text-xs rounded-full border bg-orange-50 text-orange-700 border-orange-200">
                  部分数据不可用
                </span>
              )}
            </div>
            <p className="text-sm text-gray-500 mt-1">
              文件总大小 {formatBytes(total)}
              {overview.walBytes > 0 ? `（含写入日志 ${formatBytes(overview.walBytes)}）` : ''}
              {overview.freelistBytes > 0 ? ` · 空闲空间 ${formatBytes(overview.freelistBytes)}` : ''}
            </p>
          </div>
          <button
            onClick={() => void refresh(true)}
            disabled={isRefreshing}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm text-gray-600 border border-gray-200 rounded-md hover:bg-gray-50 transition-colors disabled:opacity-50 self-start"
          >
            <RefreshCw size={14} className={isRefreshing ? 'animate-spin' : ''} />
            刷新
          </button>
        </div>
        {error && (
          <p className="mt-3 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1.5">
            刷新失败，已保留上次结果：{error}
          </p>
        )}

        {/* Segmented bar */}
        <div className="mt-4">
          {isCategoryLoading ? (
            <div className="space-y-3" aria-label="存储构成加载中">
              <div className="w-full h-5 rounded-full overflow-hidden bg-gray-100 animate-pulse" />
              <p className="text-sm text-gray-500">正在统计分类…</p>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-3 w-24 bg-gray-100 rounded animate-pulse" />
                ))}
              </div>
            </div>
          ) : (
            <>
              <div className="w-full h-5 rounded-full overflow-hidden bg-gray-100 flex" aria-label="存储构成分段条">
                {categories.map((cat) => {
                  const meta = getMeta(cat.key)
                  const width = pct(Math.max(0, cat.bytes), total)
                  if (width <= 0) return null
                  return (
                    <div
                      key={cat.key}
                      className={`${meta.barClass} h-full`}
                      style={{ width: `${width}%` }}
                      title={`${meta.label} ${formatBytes(cat.bytes)}`}
                    />
                  )
                })}
              </div>
              <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2">
                {categories.map((cat) => {
                  const meta = getMeta(cat.key)
                  return (
                    <div key={cat.key} className="flex items-center gap-1.5 text-xs text-gray-600">
                      <span className={`inline-block w-2.5 h-2.5 rounded-sm ${meta.dotClass}`} />
                      <span>{meta.label}</span>
                      <span className="text-gray-400">{formatBytes(cat.bytes)}</span>
                      <span className="text-gray-400">{pct(cat.bytes, total).toFixed(1)}%</span>
                    </div>
                  )
                })}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Insight cards */}
      {isCategoryLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4" aria-label="洞察加载中">
          {[1, 2, 3].map((i) => (
            <div key={i} className="bg-white rounded-lg border border-gray-200 p-4 animate-pulse">
              <div className="h-3 bg-gray-200 rounded w-20 mb-3" />
              <div className="h-7 bg-gray-100 rounded w-28 mb-3" />
              <div className="h-3 bg-gray-100 rounded w-full mb-2" />
              <div className="h-3 bg-gray-100 rounded w-4/5" />
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-white rounded-lg border border-blue-200 p-4">
            <p className="text-xs font-medium text-blue-700 mb-1">可回收空间</p>
            <p className="text-2xl font-semibold text-gray-900">
              {isApprox ? '约 ' : ''}{formatBytes(reclaimableBytes)}
            </p>
            <p className="text-sm text-gray-600 mt-2">
              来自消息正文与内容块。删除不需要的会话后可回收这部分内容。清理会尝试整理数据库（VACUUM）：成功则文件缩小；失败则空间先回到可复用的空闲空间，文件暂时不会缩小。
            </p>
          </div>

          <div className="bg-white rounded-lg border border-amber-200 p-4">
            <p className="text-xs font-medium text-amber-700 mb-1">历史归档说明</p>
            <p className="text-2xl font-semibold text-gray-900">
              {isApprox ? '约 ' : ''}{formatBytes(archiveBytes)}
            </p>
            <p className="text-sm text-gray-600 mt-2">
              <span className="font-medium text-amber-800">删除会话不会删除旧版过程记录</span>
              ；v1.6 不提供旧版过程记录清理。
            </p>
          </div>

          <div className="bg-white rounded-lg border border-gray-200 p-4">
            <p className="text-xs font-medium text-gray-600 mb-1">回收预期</p>
            <p className="text-base font-semibold text-gray-900 mt-1">在清理向导中预览可回收空间</p>
            <p className="text-sm text-gray-600 mt-2">
              清理向导会先预览可回收空间再执行删除；历史归档（旧版过程记录）不会随本次清理删除。
            </p>
          </div>
        </div>
      )}

      {/* Explainer */}
      <div className="bg-white rounded-lg border border-gray-200">
        <button
          type="button"
          className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left"
          onClick={() => setShowExplainer((v) => !v)}
          aria-expanded={showExplainer}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Info size={16} className="text-brand-600 shrink-0" />
            <span className="text-sm font-medium text-gray-800">为什么文件比正文大</span>
          </div>
          <span className="text-xs text-gray-500 shrink-0">{showExplainer ? '收起' : '展开'}</span>
        </button>
        {showExplainer && (
          <div className="px-4 pb-4 text-sm text-gray-600 space-y-2">
            <p>正文（消息正文 + 内容块）只是其中一部分；查询索引、空闲空间和写入日志也会占空间。</p>
            <p>清理会尝试整理数据库（VACUUM）：成功则文件缩小；失败则空间先回到可复用的空闲空间，文件暂时不会缩小。</p>
            <p>下钻数字是内容估算（不含索引），总览精确模式才按磁盘实际占用对账文件大小。</p>
          </div>
        )}
      </div>

      {/* Category cards */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold text-gray-800">分类明细</h3>
          <span className="text-xs text-gray-500">
            {isCategoryLoading ? '正在统计分类…' : isApprox ? '显示为快速估算' : '显示为按磁盘实际占用'}
          </span>
        </div>
        {isCategoryLoading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4" aria-label="分类加载中">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="bg-white rounded-lg border border-gray-200 p-4 animate-pulse">
                <div className="h-4 bg-gray-200 rounded w-28 mb-3" />
                <div className="h-7 bg-gray-100 rounded w-24 mb-2" />
                <div className="h-3 bg-gray-100 rounded w-16 mb-3" />
                <div className="h-3 bg-gray-100 rounded w-full mb-2" />
                <div className="h-3 bg-gray-100 rounded w-3/4" />
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
            {categories.map((cat) => {
              const meta = getMeta(cat.key)
              const show = cat.key !== 'legacy_frozen' || cat.available || cat.bytes > 0
              if (!show) return null
              return (
                <CategoryCard
                  key={cat.key}
                  category={cat}
                  meta={meta}
                  total={total}
                  approx={isApprox}
                />
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

function CategoryCard({
  category,
  meta,
  total,
  approx,
}: {
  category: StorageCategory
  meta: CategoryMeta
  total: number
  approx: boolean
}) {
  const percent = pct(category.bytes, total)
  return (
    <div className="bg-white rounded-lg border border-gray-200 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <span className={`inline-block w-2.5 h-2.5 rounded-sm shrink-0 ${meta.dotClass}`} />
          <p className="text-sm font-medium text-gray-900 truncate">{meta.label}</p>
        </div>
        <span className="text-[11px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-500 shrink-0">
          {approx ? '估算' : '精确'}
        </span>
      </div>
      <p className="text-xl font-semibold text-gray-900 mt-2">{formatBytes(category.bytes)}</p>
      <p className="text-xs text-gray-500 mt-0.5">占总量 {percent.toFixed(1)}%</p>
      <p className="text-sm text-gray-600 mt-3 leading-5">{meta.description}</p>
      {!category.available && (
        <p className="text-xs text-amber-700 mt-2">当前数据库版本不提供这部分数据</p>
      )}
    </div>
  )
}

/**
 * 维度下钻会话列表（`/roi/sessions`）。
 *
 * URL 参数：`dimension`（outcome | latency | cost | tool | subagent）、`value`、
 * `range`、`scope`、`page`。列随维度变化；分页复用 `PaginationBar`，
 * 每页 50 条，总数用后端返回的 `total`。
 *
 * 数据来自 `roi:sessions`（经 `./api` 的 `fetchRoiSessions`），组件不自行聚合。
 * 加载 / 空态 / 错误重试都有独立表现；≤ 768px 时表格转为逐行卡片
 * （字段名 + 值），不横向滚动。
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { AlertTriangle, ArrowLeft, ChevronRight, Inbox, RefreshCw, X } from 'lucide-react'
import type { RoiScope, RoiSessionPage, RoiSessionRow } from '@shared/types'
import PaginationBar from '@/components/PaginationBar'
import { fetchRoiSessions, type RoiDimension, type RoiRange } from './api'
import { count, money, outcomeLabel, seconds } from './format'

const PAGE_SIZE = 50

const DIMENSIONS: readonly RoiDimension[] = ['outcome', 'latency', 'cost', 'tool', 'subagent']

const DIMENSION_LABELS: Record<RoiDimension, string> = {
  outcome: '结果',
  latency: '延迟',
  cost: '成本',
  tool: '工具',
  subagent: '子代理',
}

const RANGES: readonly RoiRange[] = ['7d', '30d', '90d', 'all']

const RANGE_LABELS: Record<RoiRange, string> = {
  '7d': '近 7 天',
  '30d': '近 30 天',
  '90d': '近 90 天',
  all: '全部时间',
}

// ─── URL 参数解析（非法值回退默认，不把坏 URL 变成错误页） ─────────────────────

function parseDimension(raw: string | null): RoiDimension {
  return DIMENSIONS.includes(raw as RoiDimension) ? (raw as RoiDimension) : 'outcome'
}

function parseRange(raw: string | null): RoiRange {
  return RANGES.includes(raw as RoiRange) ? (raw as RoiRange) : '30d'
}

function parseScope(raw: string | null): RoiScope {
  return raw === 'all' ? 'all' : 'root'
}

function parsePage(raw: string | null): number {
  const page = Number(raw)
  return Number.isInteger(page) && page >= 1 ? page : 1
}

// ─── 单元格格式化 ───────────────────────────────────────────────────────────

/** 本地短时间 `MM-DD HH:mm`；没有活跃时间时给占位符而不是 1970。 */
function activeTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  const date = new Date(ms)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const OUTCOME_PILL: Record<string, string> = {
  succeeded: 'border-green-200 bg-green-50 text-green-700',
  failed: 'border-red-200 bg-red-50 text-red-700',
  interrupted: 'border-amber-200 bg-amber-50 text-amber-800',
  unfinished: 'border-gray-200 bg-gray-100 text-gray-600',
}

/** 结果 + 来源（记录 / 推断）：来源必须与结果同时出现，不能只有一个数字。 */
function OutcomeCell({ row }: { row: RoiSessionRow }) {
  const recorded = row.outcomeSource === 'recorded'
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span
        className={`inline-flex items-center rounded-full border px-1.5 py-px text-[10px] font-medium ${
          OUTCOME_PILL[row.outcome] ?? OUTCOME_PILL.unfinished
        }`}
      >
        {outcomeLabel(row.outcome)}
      </span>
      <span
        className={`text-[10px] ${recorded ? 'text-blue-600' : 'text-gray-400'}`}
        title={recorded ? 'OpenCode 记录的会话结果' : '根据最后一条回复推断'}
      >
        {recorded ? '记录' : '推断'}
      </span>
    </span>
  )
}

/** 毫秒 → 秒；没有样本（0）显示「不可用」，绝不用 0 占位。 */
function DurationCell({ ms }: { ms: number }) {
  if (!Number.isFinite(ms) || ms <= 0) return <span className="text-gray-400">不可用</span>
  return <span className="tabular-nums">{seconds(ms)}s</span>
}

function ErrorsCell({ errors }: { errors: number }) {
  return (
    <span className={errors > 0 ? 'font-medium tabular-nums text-red-600' : 'tabular-nums text-gray-500'}>
      {count(errors)}
    </span>
  )
}

// ─── 列定义：每个维度只展示与该维度相关的字段 ────────────────────────────────

interface Column {
  key: string
  /** 表头文案。 */
  label: string
  /** 卡片里的字段名（默认同表头）。 */
  cardLabel?: string
  /** 单元格对齐等附加类。 */
  className?: string
  render: (row: RoiSessionRow) => ReactNode
}

const LAST_ACTIVE: Column = {
  key: 'lastActiveMs',
  label: '最近活跃',
  render: (row) => <span className="tabular-nums">{activeTime(row.lastActiveMs)}</span>,
}

const OUTCOME: Column = {
  key: 'outcome',
  label: '结果（记录·推断）',
  cardLabel: '结果',
  render: (row) => <OutcomeCell row={row} />,
}

const TTFT: Column = {
  key: 'ttftMs',
  label: '首 token',
  render: (row) => <DurationCell ms={row.ttftMs} />,
}

const TOTAL: Column = {
  key: 'totalMs',
  label: '总时长',
  render: (row) => <DurationCell ms={row.totalMs} />,
}

const COST: Column = {
  key: 'cost',
  label: '成本',
  className: 'text-right',
  render: (row) => <span className="tabular-nums">{money(row.cost)}</span>,
}

const MESSAGES: Column = {
  key: 'messages',
  label: '消息数',
  className: 'text-right',
  render: (row) => <span className="tabular-nums">{count(row.messages)}</span>,
}

const ERRORS: Column = {
  key: 'errors',
  label: '错误数',
  className: 'text-right',
  render: (row) => <ErrorsCell errors={row.errors} />,
}

const TOOL_CALLS: Column = {
  key: 'toolCalls',
  label: '工具调用',
  className: 'text-right',
  render: (row) => <span className="tabular-nums">{count(row.toolCalls)}</span>,
}

const COLUMNS: Record<RoiDimension, Column[]> = {
  outcome: [LAST_ACTIVE, OUTCOME, TTFT, COST],
  latency: [LAST_ACTIVE, TTFT, TOTAL, MESSAGES],
  cost: [LAST_ACTIVE, OUTCOME, COST, MESSAGES],
  tool: [LAST_ACTIVE, TOOL_CALLS, ERRORS, COST],
  subagent: [LAST_ACTIVE, COST, MESSAGES, TOOL_CALLS],
}

/** 当前筛选的用户语言（与后端 `value` 的语义一致）。 */
function filterLabel(dimension: RoiDimension, value: string): string {
  switch (dimension) {
    case 'outcome':
    case 'latency':
    case 'cost':
      return `结果：${outcomeLabel(value)}`
    case 'tool':
      return `工具：${value}`
    case 'subagent':
      return `父会话：${value.length > 14 ? `${value.slice(0, 12)}…` : value}`
  }
}

const SECONDARY_BUTTON =
  'inline-flex min-h-9 items-center gap-1.5 rounded-md border border-gray-200 bg-white px-2.5 text-xs font-medium text-gray-600 transition-colors hover:bg-gray-50'
const PRIMARY_BUTTON =
  'inline-flex min-h-9 items-center gap-1.5 rounded-md bg-brand-600 px-3 text-xs font-medium text-white transition-colors hover:bg-brand-700'

function chipClass(active: boolean): string {
  return `inline-flex min-h-9 items-center gap-1 rounded-full border px-3 text-xs font-medium transition-colors ${
    active
      ? 'border-brand-300 bg-brand-50 text-brand-700'
      : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'
  }`
}

// ─── 状态视图 ───────────────────────────────────────────────────────────────

function LoadingRows() {
  return (
    <div className="rounded-lg border border-gray-200 bg-white" aria-hidden="true">
      <div className="space-y-2.5 p-4">
        {[0, 1, 2, 3, 4].map((index) => (
          <div key={index} className="flex animate-pulse items-center gap-3">
            <div className="h-3 w-1/3 rounded bg-gray-100" />
            <div className="h-3 w-16 rounded bg-gray-100" />
            <div className="ml-auto h-3 w-24 rounded bg-gray-100" />
          </div>
        ))}
      </div>
    </div>
  )
}

function ErrorCard({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="rounded-lg border border-red-200 bg-white p-5">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600">
          <AlertTriangle size={20} aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-red-800">无法加载会话列表</h3>
          <p className="mt-1 text-xs leading-6 text-red-900 [overflow-wrap:anywhere]">{message}</p>
          <button type="button" onClick={onRetry} className={`mt-3 ${PRIMARY_BUTTON}`}>
            <RefreshCw size={13} aria-hidden="true" />
            重试
          </button>
        </div>
      </div>
    </div>
  )
}

function EmptyCard({
  filter,
  onClear,
  backTo,
}: {
  filter: string | null
  onClear: () => void
  backTo: string
}) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-8 text-center sm:p-10">
      <Inbox size={36} className="mx-auto mb-3 text-gray-300" aria-hidden="true" />
      <h3 className="text-base font-medium text-gray-700">当前筛选没有会话</h3>
      <p className="mx-auto mt-1 max-w-md text-xs leading-6 text-gray-500">
        {filter
          ? `没有匹配「${filter}」的会话，清除筛选或换个维度后再试。`
          : '当前时间范围内没有可统计的会话。'}
      </p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        {filter && (
          <button type="button" onClick={onClear} className={SECONDARY_BUTTON}>
            <X size={13} aria-hidden="true" />
            清除筛选
          </button>
        )}
        <Link to={backTo} className={SECONDARY_BUTTON}>
          返回 ROI 概览
        </Link>
      </div>
    </div>
  )
}

// ─── 列表 ───────────────────────────────────────────────────────────────────

function ListCard({
  rows,
  columns,
  page,
  total,
  onPageChange,
}: {
  rows: RoiSessionRow[]
  columns: Column[]
  page: number
  total: number
  onPageChange: (page: number) => void
}) {
  return (
    <div className="min-w-0 overflow-hidden rounded-lg border border-gray-200 bg-white">
      {/* ≥ 769px：表格；≤ 768px：逐行卡片（字段名 + 值），不横向滚动。 */}
      <div className="hidden min-[769px]:block" data-testid="drill-table-wrap">
        <table className="w-full table-fixed border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-gray-200 bg-gray-50 text-gray-500">
              <th scope="col" className="w-[34%] px-3 py-2 font-medium">
                会话
              </th>
              {columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  className={`px-3 py-2 font-medium ${column.className ?? ''}`}
                >
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.sessionId}
                className="border-b border-gray-100 last:border-b-0 hover:bg-gray-50/60"
              >
                <td className="min-w-0 px-3 py-2.5 align-top">
                  <span
                    className="block truncate font-medium text-gray-800"
                    title={row.title}
                  >
                    {row.title}
                  </span>
                  <span
                    className="block truncate font-mono text-[10px] text-gray-400"
                    title={row.sessionId}
                  >
                    {row.sessionId}
                  </span>
                </td>
                {columns.map((column) => (
                  <td
                    key={column.key}
                    className={`px-3 py-2.5 align-top text-gray-700 ${column.className ?? ''}`}
                  >
                    {column.render(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="divide-y divide-gray-100 min-[769px]:hidden" data-testid="drill-cards">
        {rows.map((row) => (
          <li key={row.sessionId} className="min-w-0 px-3 py-2.5">
            <p className="truncate text-[13px] font-medium text-gray-800" title={row.title}>
              {row.title}
            </p>
            <p className="truncate font-mono text-[10px] text-gray-400" title={row.sessionId}>
              {row.sessionId}
            </p>
            <dl className="mt-1.5 grid grid-cols-1 gap-x-3 gap-y-1 text-[11px] min-[420px]:grid-cols-2">
              {columns.map((column) => (
                <div
                  key={column.key}
                  className="flex min-w-0 items-baseline justify-between gap-1.5"
                >
                  <dt className="shrink-0 text-gray-400">{column.cardLabel ?? column.label}</dt>
                  <dd className="min-w-0 truncate text-right text-gray-700">
                    {column.render(row)}
                  </dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>

      <PaginationBar
        page={page}
        total={total}
        pageSize={PAGE_SIZE}
        pageSizeOptions={[PAGE_SIZE]}
        onPageChange={onPageChange}
        // 每页固定 50 条，不提供切换。
        onPageSizeChange={() => {}}
        sticky={false}
      />
    </div>
  )
}

// ─── 页面 ───────────────────────────────────────────────────────────────────

export default function DrillList() {
  const [searchParams, setSearchParams] = useSearchParams()

  const dimension = parseDimension(searchParams.get('dimension'))
  const value = searchParams.get('value')
  const range = parseRange(searchParams.get('range'))
  const scope = parseScope(searchParams.get('scope'))
  const page = parsePage(searchParams.get('page'))
  const offset = (page - 1) * PAGE_SIZE

  const [data, setData] = useState<RoiSessionPage | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const generationRef = useRef(0)

  const columns = COLUMNS[dimension]

  useEffect(() => {
    const generation = ++generationRef.current
    let cancelled = false
    setLoading(true)
    setError(null)

    fetchRoiSessions({ range, scope, dimension, value, limit: PAGE_SIZE, offset })
      .then((result) => {
        if (cancelled || generation !== generationRef.current) return
        setData(result)
        setLoading(false)
      })
      .catch((err: unknown) => {
        if (cancelled || generation !== generationRef.current) return
        setError(err instanceof Error ? err.message : String(err))
        setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [range, scope, dimension, value, offset, nonce])

  const updateParams = (changes: Record<string, string | null>, resetPage = false) => {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous)
      for (const [key, nextValue] of Object.entries(changes)) {
        if (nextValue == null) next.delete(key)
        else next.set(key, nextValue)
      }
      if (resetPage) next.delete('page')
      return next
    })
  }

  const backTo = `/roi?${new URLSearchParams({ range, scope }).toString()}`
  const filter = value ? filterLabel(dimension, value) : null

  let content: ReactNode
  if (loading) {
    content = <LoadingRows />
  } else if (error) {
    content = <ErrorCard message={error} onRetry={() => setNonce((current) => current + 1)} />
  } else if (!data || data.rows.length === 0) {
    content = (
      <EmptyCard
        filter={filter}
        onClear={() => updateParams({ value: null }, true)}
        backTo={backTo}
      />
    )
  } else {
    content = (
      <ListCard
        rows={data.rows}
        columns={columns}
        page={page}
        total={data.total}
        onPageChange={(nextPage) => updateParams({ page: String(nextPage) })}
      />
    )
  }

  return (
    <div className="min-w-0 space-y-4 p-6">
      <header className="min-w-0">
        <nav
          aria-label="面包屑"
          className="flex flex-wrap items-center gap-1.5 text-xs text-gray-500"
        >
          <Link to={backTo} className="transition-colors hover:text-brand-600">
            ROI 与质量
          </Link>
          <ChevronRight size={12} aria-hidden="true" />
          <span className="font-medium text-gray-900">{DIMENSION_LABELS[dimension]}</span>
          <ChevronRight size={12} aria-hidden="true" />
          <span className="font-medium text-gray-900">会话列表</span>
        </nav>

        <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-2xl font-semibold text-gray-900">
              {DIMENSION_LABELS[dimension]} · 会话列表
            </h2>
            <p className="mt-1 text-sm text-gray-500">
              列与当前维度一致；返回后保留原范围与滚动位置。
            </p>
          </div>
          <Link to={backTo} className={SECONDARY_BUTTON}>
            <ArrowLeft size={13} aria-hidden="true" />
            返回 ROI 概览
          </Link>
        </div>
      </header>

      <div className="min-w-0 rounded-lg border border-gray-200 bg-white p-3 sm:p-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div role="group" aria-label="维度筛选" className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              aria-pressed={!value}
              onClick={() => updateParams({ value: null }, true)}
              className={chipClass(!value)}
            >
              全部
            </button>
            {value && (
              <button
                type="button"
                aria-pressed
                onClick={() => updateParams({ value: null }, true)}
                title="清除筛选"
                className={chipClass(true)}
              >
                {filter}
                <X size={11} aria-hidden="true" />
              </button>
            )}
          </div>
          <span className="text-xs text-gray-500">
            范围：{RANGE_LABELS[range]} · {scope === 'root' ? '主会话' : '含子代理'}
          </span>
          {data && !loading && (
            <span className="text-xs text-gray-400">共 {count(data.total)} 个会话</span>
          )}
        </div>
      </div>

      <div className="sr-only" role="status" aria-live="polite">
        {loading ? '正在加载会话列表…' : error ? '' : data ? `已加载 ${data.total} 个会话` : ''}
      </div>

      {content}
    </div>
  )
}

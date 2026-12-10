/**
 * ROI 与质量页（`/roi`）。
 *
 * 页头控件（时间范围 / 范围开关 / 固定口径说明 / 范围行 / 刷新 / 分享卡 /
 * 诊断）→ 六个区块。纯 v1 库整页不可用；空库、加载、计算中、错误都有独立
 * 表现，绝不用 0 占位。
 *
 * 会话列表下钻已接入 `/roi/sessions`；分享卡与 Doctor 诊断已接入弹窗。
 * 从下钻页返回时通过 `?range=&scope=` 恢复原范围。
 */

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import {
  Activity,
  AlertTriangle,
  Ban,
  Gauge,
  Inbox,
  Info,
  Loader2,
  RefreshCw,
  Share2,
} from 'lucide-react'
import type { RoiScope, RoiSnapshot } from '@shared/types'
import { ROI_RANGE_LABEL, type RoiDimension, type RoiRange } from './api'
import { count, localDate, localTimestamp } from './format'
import { useRoi } from './useRoi'
import ShareCardDialog from './share/ShareCardDialog'
import DoctorDialog from './DoctorDialog'
import OutcomeBlock from './blocks/OutcomeBlock'
import LatencyBlock from './blocks/LatencyBlock'
import CostBlock from './blocks/CostBlock'
import VariantsBlock from './blocks/VariantsBlock'
import ToolsBlock from './blocks/ToolsBlock'
import SubagentsBlock from './blocks/SubagentsBlock'

const RANGE_OPTIONS: Array<{ value: RoiRange; label: string }> = [
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
  { value: '90d', label: '近 90 天' },
  { value: 'all', label: '全部时间' },
]

const SCOPE_OPTIONS: Array<{ value: RoiScope; label: string }> = [
  { value: 'root', label: '主会话' },
  { value: 'all', label: '含子代理' },
]

/** 从 URL 恢复范围（下钻页返回时带上），非法值回退默认。 */
const RANGE_STORAGE_KEY = 'roi.range'
const SCOPE_STORAGE_KEY = 'roi.scope'

function storedRange(): RoiRange {
  try {
    const value = localStorage.getItem(RANGE_STORAGE_KEY)
    return value === '7d' || value === '30d' || value === '90d' || value === 'all' ? value : '30d'
  } catch {
    return '30d'
  }
}

function storedScope(): RoiScope {
  try {
    return localStorage.getItem(SCOPE_STORAGE_KEY) === 'all' ? 'all' : 'root'
  } catch {
    return 'root'
  }
}

function initialRange(raw: string | null): RoiRange {
  return raw === '7d' || raw === '30d' || raw === '90d' || raw === 'all' ? raw : storedRange()
}

function initialScope(raw: string | null): RoiScope {
  return raw === 'all' || raw === 'root' ? raw : storedScope()
}

const SECONDARY_BUTTON =
  'inline-flex min-h-9 items-center gap-1.5 rounded-md border border-gray-200 bg-white px-2.5 text-xs font-medium text-gray-600 transition-colors hover:bg-gray-50 disabled:opacity-50'
const PRIMARY_BUTTON =
  'inline-flex min-h-9 items-center gap-1.5 rounded-md bg-brand-600 px-3 text-xs font-medium text-white transition-colors hover:bg-brand-700'

interface SegmentedProps<T extends string> {
  label: string
  options: Array<{ value: T; label: string }>
  value: T
  onChange: (value: T) => void
}

/** 分段按钮组：aria-pressed + roving tabindex，←/→/Home/End 在组内移动。 */
function Segmented<T extends string>({ label, options, value, onChange }: SegmentedProps<T>) {
  const refs = useRef<Array<HTMLButtonElement | null>>([])

  const move = (index: number) => {
    const option = options[index]
    if (!option) return
    onChange(option.value)
    refs.current[index]?.focus()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        event.preventDefault()
        move((index + 1) % options.length)
        break
      case 'ArrowLeft':
      case 'ArrowUp':
        event.preventDefault()
        move((index - 1 + options.length) % options.length)
        break
      case 'Home':
        event.preventDefault()
        move(0)
        break
      case 'End':
        event.preventDefault()
        move(options.length - 1)
        break
      default:
        break
    }
  }

  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex flex-wrap gap-0.5 rounded-lg border border-gray-200 bg-gray-100 p-0.5"
    >
      {options.map((option, index) => {
        const selected = option.value === value
        return (
          <button
            key={option.value}
            ref={(element) => {
              refs.current[index] = element
            }}
            type="button"
            aria-pressed={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={`min-h-9 whitespace-nowrap rounded-md px-2.5 text-xs transition-colors ${
              selected
                ? 'bg-white font-semibold text-brand-700 shadow-sm'
                : 'font-medium text-gray-600 hover:bg-white/70'
            }`}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

function LoadingView({ slow }: { slow: boolean }) {
  return (
    <div className="space-y-3" data-testid="roi-loading">
      {slow && (
        <div className="flex items-center gap-2.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800">
          <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          正在后台计算完整结果，完成后自动更新。
        </div>
      )}
      <div aria-hidden="true" className="space-y-3">
        {[0, 1, 2].map((index) => (
          <div key={index} className="animate-pulse rounded-lg border border-gray-200 bg-white p-4">
            <div className="h-3.5 w-40 max-w-full rounded bg-gray-200" />
            <div className="mt-3 grid grid-cols-2 gap-2.5">
              <div className="h-16 rounded-lg bg-gray-100" />
              <div className="h-16 rounded-lg bg-gray-100" />
            </div>
            <div className="mt-3 h-2.5 w-4/5 rounded bg-gray-100" />
            <div className="mt-2 h-2.5 w-3/5 rounded bg-gray-100" />
          </div>
        ))}
      </div>
    </div>
  )
}

function ErrorCard({
  message,
  onRetry,
  onDiagnose,
}: {
  message: string
  onRetry: () => void
  onDiagnose: () => void
}) {
  return (
    <div role="alert" className="rounded-lg border border-red-200 bg-white p-5">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600">
          <AlertTriangle size={20} aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-red-800">无法计算 ROI</h3>
          <p className="mt-1 text-xs leading-6 text-red-900 [overflow-wrap:anywhere]">{message}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={onRetry} className={PRIMARY_BUTTON}>
              <RefreshCw size={13} aria-hidden="true" />
              重试
            </button>
            <button type="button" onClick={onDiagnose} className={SECONDARY_BUTTON}>
              <Activity size={13} aria-hidden="true" />
              打开诊断
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function ErrorBar({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
    >
      <AlertTriangle size={13} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        更新失败，已保留上次成功结果：{message}
      </span>
      <button type="button" onClick={onRetry} className="shrink-0 font-medium underline underline-offset-2">
        重试
      </button>
    </div>
  )
}

function PageUnavailable({
  reason,
  onDashboard,
  onStorage,
  onDiagnose,
}: {
  reason: string
  onDashboard: () => void
  onStorage: () => void
  onDiagnose: () => void
}) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-8 text-center sm:p-10">
      <span className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-red-50 text-red-700">
        <Ban size={24} aria-hidden="true" />
      </span>
      <h3 className="text-base font-semibold text-gray-800">ROI 指标暂不可用</h3>
      <p className="mx-auto mt-1.5 max-w-lg text-xs leading-6 text-gray-500">
        {reason}
        {reason.endsWith('。') ? '' : '。'}
      </p>
      <p className="mx-auto mt-1 max-w-lg text-xs leading-6 text-gray-500">
        混合库（同时含旧表和 v2 表）不受影响，会走 v2 路径。
      </p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        <button type="button" onClick={onDashboard} className={PRIMARY_BUTTON}>
          查看仪表盘
        </button>
        <button type="button" onClick={onStorage} className={SECONDARY_BUTTON}>
          查看存储归因
        </button>
        <button type="button" onClick={onDiagnose} className={SECONDARY_BUTTON}>
          <Activity size={13} aria-hidden="true" />
          诊断
        </button>
      </div>
    </div>
  )
}

function EmptyView({
  scope,
  subagentSessions,
  onConnect,
  onDashboard,
}: {
  scope: RoiScope
  subagentSessions: number
  onConnect: () => void
  onDashboard: () => void
}) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-8 text-center sm:p-10">
      <Inbox size={36} className="mx-auto mb-3 text-gray-300" aria-hidden="true" />
      <h3 className="text-base font-medium text-gray-700">还没有可分析的数据</h3>
      <p className="mx-auto mt-1 max-w-md text-xs leading-6 text-gray-500">
        当前数据库没有可统计的会话或消息。打开会话或连接数据库后，这里会显示结果、延迟、成本与工具可靠性。
      </p>
      {scope === 'root' && subagentSessions > 0 && (
        <p className="mt-1 text-xs text-amber-700">
          当前时间范围只有子代理会话，切换到「含子代理」查看。
        </p>
      )}
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        <button type="button" onClick={onConnect} className={PRIMARY_BUTTON}>
          去连接数据库
        </button>
        <button type="button" onClick={onDashboard} className={SECONDARY_BUTTON}>
          查看仪表盘
        </button>
      </div>
    </div>
  )
}

function RangeLine({ snapshot }: { snapshot: RoiSnapshot }) {
  const scopeLabel = snapshot.scope.mode === 'all' ? '含子代理' : '主会话'
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-gray-500">
      <span className="min-w-0 [overflow-wrap:anywhere]">
        当前范围：<strong className="font-semibold text-gray-700">{scopeLabel}</strong> ·{' '}
        {count(snapshot.scope.countedSessions)} 个会话
        {snapshot.scope.mode === 'all' && (
          <>
            （全库：主会话 {count(snapshot.scope.rootSessions)} + 子代理{' '}
            {count(snapshot.scope.subagentSessions)}）
          </>
        )}{' '}
        · {count(snapshot.scope.messages)} 条消息
      </span>
      <span className="whitespace-nowrap">
        计算于 {localTimestamp(snapshot.generatedAtMs)} · {count(snapshot.elapsedMs)} ms
      </span>
    </div>
  )
}

export default function RoiPage() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const [range, setRange] = useState<RoiRange>(() => initialRange(searchParams.get('range')))
  const [scope, setScope] = useState<RoiScope>(() => initialScope(searchParams.get('scope')))
  const [shareOpen, setShareOpen] = useState(false)
  const [doctorOpen, setDoctorOpen] = useState(false)
  const [slow, setSlow] = useState(false)
  const [liveMessage, setLiveMessage] = useState('')

  const { snapshot, pending, error, refresh } = useRoi(range, scope)

  // 与交互稿一致：ROI 页的 range/scope 独立记忆，但与会话列表芯片互不影响。
  useEffect(() => {
    try {
      localStorage.setItem(RANGE_STORAGE_KEY, range)
      localStorage.setItem(SCOPE_STORAGE_KEY, scope)
    } catch {
      // 隐私模式等场景忽略持久化失败。
    }
  }, [range, scope])

  const rangeLabel = RANGE_OPTIONS.find((option) => option.value === range)?.label ?? range
  const scopeLabel = scope === 'root' ? '主会话' : '含子代理'

  // 慢路径横幅：pending 超过 800ms 才出现，快路径不闪。
  useEffect(() => {
    if (!pending) {
      setSlow(false)
      return
    }
    const timer = setTimeout(() => setSlow(true), 800)
    return () => clearTimeout(timer)
  }, [pending])

  // 读屏播报：加载 / 就绪各一次；错误由 role=alert 承担。
  useEffect(() => {
    if (pending) {
      setLiveMessage('正在计算 ROI…')
    } else if (error) {
      setLiveMessage('')
    } else if (snapshot) {
      setLiveMessage(`已更新：${rangeLabel}，${scopeLabel}`)
    }
  }, [pending, error, snapshot, rangeLabel, scopeLabel])

  // 维度下钻：带上当前时间范围与范围口径，列表页据此请求 `roi:sessions`。
  const drillTo = (dimension: RoiDimension) => {
    const params = new URLSearchParams({ dimension, range, scope })
    navigate(`/roi/sessions?${params.toString()}`)
  }

  // 分享卡窗口文案：范围名 + 已解析的起止日期（全部时间可能没有边界）。
  // 失败切换时 snapshot 可能是上一份结果：窗口名必须以快照自身的 range 为准，
  // 不能拿当前控件文案去拼旧快照的日期。
  const snapshotRange = (snapshot?.window.range as RoiRange | undefined) ?? range
  const snapshotRangeLabel = ROI_RANGE_LABEL[snapshotRange] ?? rangeLabel
  const windowLabel =
    snapshot?.window.startMs != null && snapshot.window.endMs != null
      ? `${snapshotRangeLabel} · ${localDate(snapshot.window.startMs)} – ${localDate(snapshot.window.endMs)}`
      : snapshotRangeLabel

  const pageIssue = snapshot?.unavailable.find((item) => item.metric === 'page') ?? null
  const isEmpty = snapshot != null && !pageIssue && snapshot.scope.countedSessions === 0

  let content: ReactNode
  if (pending) {
    content = <LoadingView slow={slow} />
  } else if (!snapshot && error) {
    content = (
      <ErrorCard
        message={error}
        onRetry={refresh}
        onDiagnose={() => setDoctorOpen(true)}
      />
    )
  } else if (snapshot && pageIssue) {
    content = (
      <PageUnavailable
        reason={pageIssue.reason}
        onDashboard={() => navigate('/')}
        onStorage={() => navigate('/storage')}
        onDiagnose={() => setDoctorOpen(true)}
      />
    )
  } else if (snapshot && isEmpty) {
    content = (
      <EmptyView
        scope={scope}
        subagentSessions={snapshot.scope.subagentSessions}
        onConnect={() => navigate('/settings')}
        onDashboard={() => navigate('/')}
      />
    )
  } else if (snapshot) {
    content = (
      <div className="space-y-3">
        <OutcomeBlock
          outcomes={snapshot.outcomes}
          errors={snapshot.errors}
          unavailable={snapshot.unavailable}
          onDrill={() => drillTo('outcome')}
          onShare={() => setShareOpen(true)}
          onDiagnose={() => setDoctorOpen(true)}
        />
        <LatencyBlock
          latency={snapshot.latency}
          onDrill={() => drillTo('latency')}
        />
        <CostBlock cost={snapshot.cost} onDrill={() => drillTo('cost')} />
        <VariantsBlock
          models={snapshot.models}
          variants={snapshot.variants}
          fallbackSessions={snapshot.latency.fallbackSessions}
          onDrill={() => drillTo('cost')}
        />
        <ToolsBlock tools={snapshot.tools} onDrill={() => drillTo('tool')} />
        <SubagentsBlock
          subagents={snapshot.subagents}
          onDrill={() => drillTo('subagent')}
        />
      </div>
    )
  } else {
    content = <LoadingView slow={slow} />
  }

  return (
    <div className="min-w-0 space-y-4 p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-brand-600">
              <Gauge size={22} aria-hidden="true" />
            </span>
            <h2 className="text-2xl font-semibold text-gray-900">ROI 与质量</h2>
          </div>
          <p className="mt-1 text-sm text-gray-500">
            你的 AI 编程到底值不值：结果、延迟、成本与工具可靠性。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setShareOpen(true)} className={SECONDARY_BUTTON}>
            <Share2 size={13} aria-hidden="true" />
            分享卡
          </button>
          <button type="button" onClick={() => setDoctorOpen(true)} className={SECONDARY_BUTTON}>
            <Activity size={13} aria-hidden="true" />
            诊断
          </button>
          <button
            type="button"
            onClick={refresh}
            disabled={pending}
            aria-label="刷新 ROI"
            className={SECONDARY_BUTTON}
          >
            <RefreshCw size={13} className={pending ? 'animate-spin' : ''} aria-hidden="true" />
            刷新
          </button>
        </div>
      </header>

      <div className="min-w-0 rounded-lg border border-gray-200 bg-white p-4">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-gray-500">时间范围</span>
            <Segmented label="时间范围" options={RANGE_OPTIONS} value={range} onChange={setRange} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-gray-500">范围</span>
            <Segmented label="会话范围" options={SCOPE_OPTIONS} value={scope} onChange={setScope} />
            <span className="inline-flex items-center whitespace-nowrap rounded-full border border-gray-200 bg-gray-50 px-2 py-0.5 text-[11px] text-gray-600">
              当前：{scopeLabel}
            </span>
          </div>
        </div>

        <p className="mt-3 flex items-start gap-2 rounded-lg border border-gray-100 bg-gray-50 px-2.5 py-2 text-xs leading-5 text-gray-600">
          <Info size={13} className="mt-0.5 shrink-0 text-gray-400" aria-hidden="true" />
          <span className="min-w-0">
            本页默认只统计主会话；仪表盘与排行包含子代理，切到“含子代理”可对齐。
            <strong className="font-semibold text-gray-800">
              {scope === 'root' ? '当前仅主会话。' : '当前已含子代理，与仪表盘一致。'}
            </strong>
          </span>
        </p>

        {snapshot && !pending && (
          <div className="mt-2.5">
            <RangeLine snapshot={snapshot} />
            {snapshot.unavailable.some((item) => item.metric === 'scope') && (
              <p className="mt-1 text-xs text-amber-700" role="status">
                当前 OpenCode 版本不记录会话父子关系：范围开关不生效，统计按主会话处理。
              </p>
            )}
          </div>
        )}
      </div>

      <div className="sr-only" role="status" aria-live="polite">
        {liveMessage}
      </div>

      {error && snapshot && !pending && <ErrorBar message={error} onRetry={refresh} />}

      {content}

      <ShareCardDialog
        isOpen={shareOpen}
        onClose={() => setShareOpen(false)}
        snapshot={snapshot}
        windowLabel={windowLabel}
        range={range}
        scope={scope}
      />
      <DoctorDialog
        isOpen={doctorOpen}
        onClose={() => setDoctorOpen(false)}
        range={range}
        scope={scope}
        rangeLabel={rangeLabel}
      />
    </div>
  )
}

/**
 * Doctor 诊断弹窗（C2）。
 *
 * 打开时经 `roi:doctor` 读取 `DoctorReport`，按固定顺序展示四组：
 * 兼容性 / 指标覆盖 / 成本对账 / 原始计数。底部「复制诊断信息（已脱敏）」
 * 只复制后端投影好的 `report.json`（稳定键，无路径、标题、正文或错误原文）。
 *
 * 复用 `Modal`：Esc 关闭、遮罩点击关闭、Tab 焦点循环、关闭后焦点归还。
 * 加载 / 错误重试 / 复制成功（role=status）都有独立表现。
 */

import { useEffect, useId, useState, type ReactNode } from 'react'
import { Copy, Loader2, RefreshCw } from 'lucide-react'
import type {
  CompatSeverity,
  ContentSource,
  DoctorReport,
  MigrationPhase,
  RoiScope,
  SchemaMode,
} from '@shared/types'
import Modal from '@/components/Modal'
import { fetchRoiDoctor, type RoiRange } from './api'
import { count, localTimestamp, money, percentText, roiPercent, signedMoney } from './format'

export interface DoctorDialogProps {
  isOpen: boolean
  onClose: () => void
  range: RoiRange
  scope: RoiScope
  /** 如「近 30 天」。 */
  rangeLabel: string
}

const SCHEMA_MODE_LABEL: Record<SchemaMode, string> = {
  v1: 'v1（旧格式）',
  v2: 'v2（完整）',
  'v2-mixed': 'v2 混合（迁移后）',
  unsupported: '不支持',
}

const MIGRATION_LABEL: Record<MigrationPhase, string> = {
  none: '未迁移',
  running: '迁移中',
  completed: '已完成',
  failed: '失败',
  unknown: '未知',
}

const CONTENT_SOURCE_LABEL: Record<ContentSource, string> = {
  inline: '内联正文',
  sessionPart: 'session_part 新表',
  mixed: '混合',
  unknown: '未知',
}

const SEVERITY_LABEL: Record<CompatSeverity, string> = {
  info: '提示',
  warn: '注意',
  high: '风险',
}

const SECONDARY_BUTTON =
  'inline-flex min-h-9 items-center gap-1.5 rounded-md border border-gray-200 bg-white px-2.5 text-xs font-medium text-gray-600 transition-colors hover:bg-gray-50 disabled:opacity-50'

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-dashed border-gray-100 py-1.5 text-xs last:border-b-0">
      <span className="w-28 shrink-0 text-gray-500">{label}</span>
      <span className="min-w-0 flex-1 text-gray-700 [overflow-wrap:anywhere]">{children}</span>
    </div>
  )
}

function Group({
  index,
  group,
  title,
  children,
}: {
  index: number
  group: string
  title: string
  children: ReactNode
}) {
  const headingId = useId()
  return (
    <section
      aria-labelledby={headingId}
      data-testid="doctor-group"
      data-group={group}
      className="rounded-lg border border-gray-200"
    >
      <h4
        id={headingId}
        className="flex items-center gap-2 border-b border-gray-100 bg-gray-50/60 px-3 py-2 text-xs font-semibold text-gray-700"
      >
        <span
          aria-hidden="true"
          className="flex h-5 w-5 items-center justify-center rounded-full bg-gray-200 text-[10px] font-medium text-gray-600"
        >
          {index}
        </span>
        {title}
      </h4>
      <div className="px-3 py-1">{children}</div>
    </section>
  )
}

function Capability({
  label,
  present,
  note,
}: {
  label: string
  present: boolean
  note?: string
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-px text-[10px] ${
        present
          ? 'border-gray-200 bg-white text-gray-600'
          : 'border-dashed border-gray-300 bg-gray-50 text-gray-400'
      }`}
    >
      {label}
      <span className="font-medium">{present ? '有' : '无'}</span>
      {note && present && <span className="text-gray-400">（{note}）</span>}
    </span>
  )
}


export default function DoctorDialog({
  isOpen,
  onClose,
  range,
  scope,
  rangeLabel,
}: DoctorDialogProps) {
  const [report, setReport] = useState<DoctorReport | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')

  useEffect(() => {
    if (!isOpen) return
    let cancelled = false
    setLoading(true)
    setError(null)
    setReport(null)
    setCopyState('idle')

    fetchRoiDoctor({ range, scope })
      .then((result) => {
        if (cancelled) return
        setReport(result)
        setLoading(false)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : String(err))
        setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [isOpen, range, scope, nonce])

  const handleCopy = async () => {
    if (!report) return
    try {
      await navigator.clipboard.writeText(report.json)
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
  }

  const scopeLabel = scope === 'root' ? '主会话' : '含子代理'
  const reconciled = report ? report.reconciliation.mismatchedSessions === 0 : false

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="诊断" size="md">
      <div className="space-y-3">
        <p className="text-xs text-gray-500">
          当前范围：{rangeLabel} · {scopeLabel}
        </p>

        <div className="max-h-[58vh] space-y-3 overflow-y-auto pr-0.5">
          {loading && (
            <div
              role="status"
              className="flex items-center gap-2 py-6 text-xs text-gray-500"
            >
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              正在读取诊断信息…
            </div>
          )}

          {!loading && error && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50/60 p-3 text-xs leading-6 text-red-800"
            >
              <p className="font-medium">无法读取诊断信息</p>
              <p className="mt-0.5 [overflow-wrap:anywhere]">{error}</p>
              <button
                type="button"
                onClick={() => setNonce((current) => current + 1)}
                className="mt-2 inline-flex min-h-9 items-center gap-1.5 rounded-md border border-red-200 bg-white px-2.5 font-medium text-red-700 hover:bg-red-50"
              >
                <RefreshCw size={12} aria-hidden="true" />
                重试
              </button>
            </div>
          )}

          {!loading && report && (
            <>
              <Group index={1} group="compat" title="兼容性">
                <Row label="数据库格式">
                  <strong className="font-semibold">
                    {SCHEMA_MODE_LABEL[report.schema.mode]}
                  </strong>{' '}
                  · 迁移 {MIGRATION_LABEL[report.schema.migrationPhase]} ·{' '}
                  {count(report.schema.v2SessionCount)} 个 v2 会话
                  {report.schema.hasLegacyTables ? ' · 含旧表' : ''}
                </Row>
                {report.schema.unsupportedReason && (
                  <Row label="不支持原因">{report.schema.unsupportedReason}</Row>
                )}
                <Row label="表与列">
                  <span className="flex flex-wrap gap-1">
                    <Capability label="事件流" present={report.capabilities.hasEvent} note="只读，不参与统计" />
                    <Capability label="工具明细" present={report.capabilities.hasSessionPart} />
                    <Capability label="todo" present={report.capabilities.hasTodo} />
                    <Capability label="project" present={report.capabilities.hasProject} />
                    <Capability label="全文搜索" present={report.capabilities.hasFts} />
                    <Capability label="附件存储" present={report.capabilities.hasBlob} />
                  </span>
                </Row>
                <Row label="内容来源">
                  {CONTENT_SOURCE_LABEL[report.compat.contentSource]}
                  {report.compat.hasSessionPart ? ' · 有工具明细表' : ' · 无工具明细表'}
                </Row>
                <Row label="兼容巡检">
                  {count(report.compat.elapsedMs)} ms · 检查于{' '}
                  {localTimestamp(report.compat.checkedAt)}
                </Row>
                {report.compat.warnings.length > 0 && (
                  <Row label="兼容警告">
                    <ul className="space-y-1">
                      {report.compat.warnings.map((warning) => (
                        <li key={warning.code} className="flex items-start gap-1.5">
                          <span
                            className={`mt-0.5 shrink-0 rounded border px-1 text-[10px] ${
                              warning.severity === 'high'
                                ? 'border-red-200 bg-red-50 text-red-700'
                                : warning.severity === 'warn'
                                  ? 'border-amber-200 bg-amber-50 text-amber-800'
                                  : 'border-gray-200 bg-gray-50 text-gray-600'
                            }`}
                          >
                            {SEVERITY_LABEL[warning.severity]}
                          </span>
                          <span className="min-w-0">
                            {warning.message}
                            {warning.hint && (
                              <span className="block text-[11px] text-gray-500">{warning.hint}</span>
                            )}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </Row>
                )}
              </Group>

              <Group index={2} group="coverage" title="指标覆盖">
                <Row label="结果记录">
                  <strong className="font-semibold">
                    {count(report.coverage.outcomes.measured)} /{' '}
                    {count(report.coverage.outcomes.total)}
                  </strong>{' '}
                  会话（
                  {percentText(
                    roiPercent(
                      report.coverage.outcomes.measured,
                      report.coverage.outcomes.total,
                    ),
                  )}
                  ）
                </Row>
                <Row label="首 token">
                  <strong className="font-semibold">
                    {count(report.coverage.ttft.measured)} / {count(report.coverage.ttft.total)}
                  </strong>{' '}
                  条消息（
                  {percentText(roiPercent(report.coverage.ttft.measured, report.coverage.ttft.total))}
                  ）
                </Row>
                <Row label="variant 回退">
                  {count(report.coverage.variantFallbackSessions)} 个会话（缺失时回退会话级并标注）
                </Row>
                <Row label="工具来源">
                  新表 {count(report.coverage.toolSources.newTable)} · 内联正文{' '}
                  {count(report.coverage.toolSources.inline)}（按会话择一）
                </Row>
              </Group>

              <Group index={3} group="reconciliation" title="成本对账">
                <Row label="会话表合计">{money(report.reconciliation.sessionSum)}</Row>
                <Row label="消息合计">{money(report.reconciliation.messageSum)}</Row>
                <Row label="差异">
                  <strong className="font-semibold">
                    {signedMoney(report.reconciliation.delta)}
                  </strong>{' '}
                  ·{' '}
                  <span className={reconciled ? 'text-green-700' : 'text-red-700'}>
                    {reconciled ? '口径一致' : '存在差异，需核对'}
                  </span>{' '}
                  <span className="text-gray-400">
                    （单会话阈值 max($0.01, 1%)）
                  </span>
                </Row>
                <Row label="涉及会话">
                  {count(report.reconciliation.mismatchedSessions)} 个差异 / 已核对{' '}
                  {count(report.reconciliation.sessionsChecked)} 个
                </Row>
                <Row label="最大单会话差异">
                  {money(report.reconciliation.maxSessionDelta)}
                </Row>
              </Group>

              <Group index={4} group="raw" title="原始计数">
                <Row label="未知 part 类型">{count(report.raw.unknownPartTypes)}</Row>
                <Row label="未知消息类型">{count(report.raw.unknownMessageTypes)}</Row>
                <Row label="扫描耗时">
                  {count(report.raw.scanMs)} ms · {report.raw.cacheHit ? '缓存命中' : '未命中缓存'}
                </Row>
                <Row label="最后计算">{localTimestamp(report.raw.lastComputedMs)}</Row>
              </Group>
            </>
          )}
        </div>

        <div className="space-y-2 border-t border-gray-200 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="max-w-xs text-[11px] leading-5 text-gray-500">
              只包含结构、覆盖率与计数；不含路径、会话标题、提示词、错误原文或 URL。
            </p>
            <button
              type="button"
              onClick={() => void handleCopy()}
              disabled={!report}
              className={SECONDARY_BUTTON}
            >
              <Copy size={12} aria-hidden="true" />
              复制诊断信息（已脱敏）
            </button>
          </div>

          {copyState === 'copied' && (
            <p role="status" className="text-xs text-green-700">
              已复制诊断信息（已脱敏）
            </p>
          )}
          {copyState === 'failed' && (
            <p role="alert" className="text-xs text-red-700">
              复制失败，请展开下方 JSON 手动复制。
            </p>
          )}

          {report && (
            <details className="rounded-lg border border-gray-200 bg-gray-50/60 px-3 py-2">
              <summary className="cursor-pointer text-xs font-medium text-gray-600">
                查看将复制的 JSON（已脱敏）
              </summary>
              <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all text-[11px] leading-5 text-gray-600">
                {report.json}
              </pre>
            </details>
          )}
        </div>
      </div>
    </Modal>
  )
}

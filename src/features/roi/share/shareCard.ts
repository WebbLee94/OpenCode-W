/**
 * 分享卡（B10）的纯逻辑：白名单投影、敏感文本断言与 SVG / PNG 生成。
 *
 * 隐私边界：
 * - `ShareCardModel` 只含白名单字段；会话标题、项目路径、目录、agent 名、
 *   错误原文等一律不进入模型。
 * - 导出前对最终 SVG 文本再断言一次（`assertNoSensitiveText`），命中即抛错，
 *   不生成 PNG。
 * - PNG 走 `SVG 字符串 → Blob → Image → canvas → toBlob('image/png')`，
 *   不引入新依赖。
 */

import type { RoiSnapshot } from '@shared/types'
import {
  count,
  errorKindLabel,
  localTimestamp,
  money,
  percentText,
  roiPercent,
  seconds,
} from '../format'

/** 分享卡画布尺寸（1080 × 1350，竖版）。 */
export const SHARE_CARD_WIDTH = 1080
export const SHARE_CARD_HEIGHT = 1350

/** 失败 Top 3 的一项：只有用户语言类型名与次数。 */
export interface ShareCardFailure {
  kind: string
  count: number
}

/**
 * 分享卡白名单模型。
 *
 * 字段顺序即卡面阅读顺序；除 `windowLabel` 由调用方传入外，其余全部从
 * `RoiSnapshot` 派生。任何展示文案都在这里定稿，SVG 生成器只做排版。
 */
export interface ShareCardModel {
  /** 如「近 30 天 · 2026-11-10 – 2026-12-09」。 */
  windowLabel: string
  /** 「范围：仅主会话」/「范围：含子代理（与仪表盘一致）」。 */
  scopeLabel: string
  /** 本地时间 `YYYY-MM-DD HH:mm`。 */
  generatedAt: string
  sessions: number
  messages: number
  /** 「68 / 68（100%）」。 */
  resultCoverage: string
  /** 「7,204 / 8,574（84%）」。 */
  ttftCoverage: string
  /** 0–1。 */
  successRate: number
  successSource: 'recorded' | 'inferred'
  failedTop3: ShareCardFailure[]
  /** 毫秒。 */
  ttftP50: number
  /** 毫秒。 */
  ttftP90: number
  totalCost: number
  /** 子代理占总成本的比例（0–1）。 */
  subagentShare: number
  failedWaste: number
  /** 「provider · model」，已去掉斜杠。 */
  modelsTop3: string[]
}

/** 覆盖率文本：「已测 / 总数（百分比）」；分母为 0 时百分比为占位符。 */
function coverageText(measured: number, total: number): string {
  return `${count(measured)} / ${count(total)}（${percentText(roiPercent(measured, total))}）`
}

/** 模型名去掉斜杠（含反斜杠），避免与路径混淆。 */
function cleanModelName(name: string): string {
  return name.replace(/[\\/]+/g, '-').replace(/\s+/g, ' ').trim()
}

/**
 * 白名单投影：只读取允许的汇总字段，输入里的其他内容一律丢弃。
 *
 * 成功率主数字：记录值覆盖 ≥ 50% 时用记录值，否则用推断值（与结果区块
 * 的展示规则一致），并标注来源。
 */
export function buildShareCardModel(
  snapshot: RoiSnapshot,
  windowLabel: string,
): ShareCardModel {
  const recorded = snapshot.outcomes.recorded
  const inferred = snapshot.outcomes.inferred
  const recordedShare = recorded.total > 0 ? recorded.measured / recorded.total : 0
  const useRecorded = recorded.total > 0 && recordedShare >= 0.5
  const successCounts = useRecorded
    ? snapshot.outcomes.recordedCounts
    : snapshot.outcomes.inferredCounts
  const successDenominator = useRecorded ? recorded.measured : inferred.total

  // 同一用户语言分类可能由多个原始类型归并而来（如 server + unknown），先合并再排序。
  const failures = new Map<string, number>()
  for (const row of snapshot.errors.byType) {
    const label = errorKindLabel(row.kind)
    failures.set(label, (failures.get(label) ?? 0) + row.count)
  }

  return {
    windowLabel,
    scopeLabel:
      snapshot.scope.mode === 'all'
        ? '范围：含子代理（与仪表盘一致）'
        : '范围：仅主会话',
    generatedAt: localTimestamp(snapshot.generatedAtMs).slice(0, 16),
    sessions: snapshot.scope.countedSessions,
    messages: snapshot.scope.messages,
    resultCoverage: coverageText(recorded.measured, recorded.total),
    ttftCoverage: coverageText(
      snapshot.latency.ttftCoverage.measured,
      snapshot.latency.ttftCoverage.total,
    ),
    successRate:
      successDenominator > 0 ? successCounts.succeeded / successDenominator : 0,
    successSource: useRecorded ? 'recorded' : 'inferred',
    failedTop3: [...failures.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 3)
      .map(([kind, failureCount]) => ({ kind, count: failureCount })),
    ttftP50: snapshot.latency.ttft.p50,
    ttftP90: snapshot.latency.ttft.p90,
    totalCost: snapshot.cost.total,
    subagentShare: snapshot.cost.subagent.shareOfAll,
    failedWaste: snapshot.cost.failedWaste,
    modelsTop3: [...snapshot.models]
      .sort(
        (a, b) =>
          b.messages - a.messages ||
          b.cost - a.cost ||
          a.provider.localeCompare(b.provider) ||
          a.model.localeCompare(b.model),
      )
      .slice(0, 3)
      .map((row) => `${cleanModelName(row.provider)} · ${cleanModelName(row.model)}`),
  }
}

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'

interface SensitivePattern {
  label: string
  pattern: RegExp
}

/**
 * 导出前必须命中的敏感模式。
 *
 * - 路径串正则要求「段/段」且紧邻字符不是 URL 的 `:`/`/` 或单词字符，
 *   因此 `P50 / P90`、`68 / 68` 这类带空格的比值不会误报，
 *   `http://www.w3.org/2000/svg` 也不会被当成路径。
 * - SVG 命名空间常量在扫描前被剥离（它是技术常量，不是用户内容）。
 */
const SENSITIVE_PATTERNS: SensitivePattern[] = [
  { label: '用户主目录路径（/Users/）', pattern: /\/Users\//g },
  { label: 'Windows 盘符路径（C:\\）', pattern: /[A-Za-z]:\\/g },
  { label: '主目录缩写（~/）', pattern: /~\//g },
  { label: '会话 ID 前缀（ses_）', pattern: /ses_/g },
  {
    label: '斜杠构成的路径串',
    pattern: /(?<![:/\w.@+-])(?:[A-Za-z0-9_.@+-]+\/)+[A-Za-z0-9_.@+-]+/g,
  },
  { label: 'URL', pattern: /https?:\/\//gi },
  { label: '疑似凭据', pattern: /\b(?:sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{8,})/g },
  {
    label: '敏感字段名',
    pattern: /"(?:title|message|directory|prompt|agent)"\s*:/gi,
  },
]

/**
 * 断言文本不含敏感内容；命中时抛错并列出命中项（只列模式与次数，不回显原文）。
 */
export function assertNoSensitiveText(text: string): void {
  const scanText = text.split(SVG_NAMESPACE).join('')
  const hits: string[] = []
  for (const { label, pattern } of SENSITIVE_PATTERNS) {
    pattern.lastIndex = 0
    const matches = scanText.match(pattern)
    if (matches && matches.length > 0) hits.push(`${label} ×${matches.length}`)
  }
  if (hits.length > 0) {
    throw new Error(`分享卡包含敏感内容，已阻止导出：${hits.join('、')}`)
  }
}

const INK = '#0F172A'
const MUTED = '#64748B'
const LINE = '#E2E8F0'
const ACCENT = '#6366F1'
const BG = '#F4F6FB'
const DANGER = '#B91C1C'

/** XML 文本转义（模型里的文案也可能由调用方拼入）。 */
function xml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

interface MetricOptions {
  valueSize?: number
  valueFill?: string
  /** 有值时显示来源标签，代替副文案。 */
  tag?: string
}

function metricCard(
  x: number,
  y: number,
  label: string,
  value: string,
  sub: string,
  options: MetricOptions = {},
): string {
  const { valueSize = 52, valueFill = INK, tag } = options
  const footer = tag
    ? `<rect x="${x + 32}" y="${y + 122}" width="86" height="32" rx="16" fill="#EEF2FF"/>
  <text x="${x + 75}" y="${y + 143}" font-size="16" font-weight="600" fill="#4F46E5" text-anchor="middle">${xml(tag)}</text>`
    : `<text x="${x + 32}" y="${y + 148}" font-size="18" fill="${MUTED}">${xml(sub)}</text>`
  return `<rect x="${x}" y="${y}" width="456" height="176" rx="24" fill="#FFFFFF" stroke="${LINE}"/>
  <text x="${x + 32}" y="${y + 42}" font-size="20" font-weight="600" fill="${MUTED}">${xml(label)}</text>
  <text x="${x + 32}" y="${y + 106}" font-size="${valueSize}" font-weight="700" fill="${valueFill}">${xml(value)}</text>
  ${footer}`
}

interface ListEntry {
  label: string
  trailing: string
  trailingFill: string
}

function listRow(x: number, y: number, row: ListEntry): string {
  const trailing = row.trailing
    ? `<text x="${x + 432}" y="${y + 40}" font-size="20" font-weight="600" fill="${row.trailingFill}" text-anchor="end">${xml(row.trailing)}</text>`
    : ''
  return `<rect x="${x}" y="${y}" width="456" height="64" rx="16" fill="#FFFFFF" stroke="${LINE}"/>
  <text x="${x + 24}" y="${y + 40}" font-size="20" fill="${INK}">${xml(row.label)}</text>
  ${trailing}`
}

function listSection(
  x: number,
  heading: string,
  rows: ListEntry[],
  emptyText: string,
): string {
  const entries =
    rows.length > 0
      ? rows
      : [{ label: emptyText, trailing: '', trailingFill: MUTED }]
  const body = entries
    .map((row, index) => listRow(x, 950 + index * 72, row))
    .join('\n  ')
  return `<text x="${x}" y="930" font-size="20" font-weight="600" fill="${MUTED}" letter-spacing="2">${xml(heading)}</text>
  ${body}`
}

/**
 * 生成 1080 × 1350 的纯 SVG 字符串；返回前已通过敏感文本断言。
 */
export function buildShareCardSvg(model: ShareCardModel): string {
  const rateText = `${Math.round(model.successRate * 100)}%`
  const sourceTag = model.successSource === 'recorded' ? '记录值' : '推断值'
  const subagentText = `子代理占 ${Math.round(model.subagentShare * 100)}%`

  const failureRows: ListEntry[] = model.failedTop3.map((row) => ({
    label: row.kind,
    trailing: `${count(row.count)} 次`,
    trailingFill: DANGER,
  }))
  const modelRows: ListEntry[] = model.modelsTop3.map((name) => ({
    label: name,
    trailing: '',
    trailingFill: MUTED,
  }))

  const svg = `<svg width="${SHARE_CARD_WIDTH}" height="${SHARE_CARD_HEIGHT}" viewBox="0 0 ${SHARE_CARD_WIDTH} ${SHARE_CARD_HEIGHT}" xmlns="${SVG_NAMESPACE}" role="img" aria-label="ROI 分享卡">
  <defs>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#6366F1"/>
      <stop offset="1" stop-color="#8B5CF6"/>
    </linearGradient>
  </defs>
  <rect width="${SHARE_CARD_WIDTH}" height="${SHARE_CARD_HEIGHT}" fill="${BG}"/>
  <rect width="${SHARE_CARD_WIDTH}" height="16" fill="url(#accent)"/>
  <circle cx="80" cy="103" r="9" fill="url(#accent)"/>
  <text x="100" y="112" font-size="26" font-weight="700" fill="${ACCENT}" letter-spacing="3">OPENCODE-W</text>
  <text x="72" y="196" font-size="60" font-weight="700" fill="${INK}">ROI 摘要</text>
  <text x="72" y="248" font-size="28" fill="#475569">${xml(model.windowLabel)}</text>
  <text x="72" y="290" font-size="22" fill="${MUTED}">${xml(model.scopeLabel)} · 生成于 ${xml(model.generatedAt)}</text>

  <rect x="72" y="322" width="936" height="140" rx="24" fill="#FFFFFF" stroke="${LINE}"/>
  <text x="104" y="364" font-size="20" font-weight="600" fill="${MUTED}" letter-spacing="2">样本与覆盖</text>
  <text x="104" y="407" font-size="30" font-weight="600" fill="${INK}">${count(model.sessions)} 个会话 · ${count(model.messages)} 条消息</text>
  <text x="104" y="439" font-size="21" fill="${MUTED}">结果 ${xml(model.resultCoverage)} · 首 token ${xml(model.ttftCoverage)}</text>

  ${metricCard(72, 492, '成功率', rateText, '', { tag: sourceTag })}
  ${metricCard(552, 492, '首 token 等待', `${seconds(model.ttftP50)}s / ${seconds(model.ttftP90)}s`, 'P50 / P90', { valueSize: 44 })}
  ${metricCard(72, 692, '总成本', money(model.totalCost), subagentText)}
  ${metricCard(552, 692, '失败浪费', money(model.failedWaste), '失败会话成本', { valueFill: DANGER })}

  ${listSection(72, '失败 TOP 3', failureRows, '本范围没有失败记录')}
  ${listSection(552, '模型 TOP 3（仅名称）', modelRows, '本范围没有模型记录')}

  <line x1="72" y1="1212" x2="1008" y2="1212" stroke="${LINE}"/>
  <text x="72" y="1258" font-size="18" fill="#94A3B8">由 OpenCode-W 生成 · 仅含汇总指标</text>
</svg>`

  assertNoSensitiveText(svg)
  return svg
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('分享卡图像加载失败，请重试'))
    image.src = url
  })
}

/**
 * 把分享卡渲染成 PNG。
 *
 * 失败（图像加载、canvas 不可用、toBlob 返回空）时 reject，由弹窗显示错误条
 * 并提供重试；成功时 resolve 一个 `image/png` Blob。
 */
export async function renderShareCardPng(model: ShareCardModel): Promise<Blob> {
  const svg = buildShareCardSvg(model)
  const objectUrl = URL.createObjectURL(
    new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }),
  )

  try {
    const image = await loadImage(objectUrl)
    const canvas = document.createElement('canvas')
    canvas.width = SHARE_CARD_WIDTH
    canvas.height = SHARE_CARD_HEIGHT
    const context = canvas.getContext('2d')
    if (!context) throw new Error('当前环境不支持 canvas，无法导出 PNG')
    context.drawImage(image, 0, 0, SHARE_CARD_WIDTH, SHARE_CARD_HEIGHT)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob)
        else reject(new Error('PNG 生成失败，请重试'))
      }, 'image/png')
    })
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

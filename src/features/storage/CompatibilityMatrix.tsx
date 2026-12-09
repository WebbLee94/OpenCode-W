import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, ShieldCheck } from 'lucide-react'
import type { CompatReport, SchemaInfoDTO, StorageCapabilities } from '@shared/types'
import { useCompatReport, useDatabaseInfo, useStorageCapabilities } from './useStorage'

type StatusKey = 'supported' | 'readonly' | 'unavailable' | 'unknown'

interface MatrixRow {
  key: string
  capability: string
  status: StatusKey
  statusLabel: string
  note: string
}

const STATUS_STYLES: Record<StatusKey, string> = {
  supported: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  readonly: 'bg-blue-50 text-blue-700 border-blue-200',
  unavailable: 'bg-gray-100 text-gray-600 border-gray-200',
  unknown: 'bg-amber-50 text-amber-700 border-amber-200',
}

const STATUS_DOT: Record<StatusKey, string> = {
  supported: 'bg-emerald-500',
  readonly: 'bg-blue-500',
  unavailable: 'bg-gray-400',
  unknown: 'bg-amber-400',
}

function statusLabel(status: StatusKey): string {
  switch (status) {
    case 'supported':
      return '支持'
    case 'readonly':
      return '只读'
    case 'unavailable':
      return '不可用'
    case 'unknown':
      return '未检测'
  }
}

function makeRow(key: string, capability: string, status: StatusKey, note: string): MatrixRow {
  return { key, capability, status, statusLabel: statusLabel(status), note }
}

function modeSuggestion(mode: SchemaInfoDTO['mode'] | StorageCapabilities['mode'] | undefined): string {
  switch (mode) {
    case 'v1':
      return '升级 OpenCode 可获得完整能力。'
    case 'v2-mixed':
      return '旧表冻结属正常，无需处理。'
    case 'unsupported':
      return '切换数据源，或反馈诊断信息。'
    default:
      return '正常使用无需关注。'
  }
}

function modeLabel(mode: SchemaInfoDTO['mode'] | StorageCapabilities['mode'] | undefined): string {
  switch (mode) {
    case 'v2':
      return '新版库形态'
    case 'v2-mixed':
      return '新旧并存的库形态'
    case 'v1':
      return '旧版库形态'
    case 'unsupported':
      return '不受支持的库形态'
    default:
      return '未检测到库形态'
  }
}

export function buildCompatibilityRows(args: {
  capabilities: StorageCapabilities | null
  schemaInfo: SchemaInfoDTO | null
  compatReport: CompatReport | null
  capabilitiesLoading: boolean
  schemaLoading: boolean
  compatLoading: boolean
}): MatrixRow[] {
  const { capabilities, schemaInfo, compatReport, capabilitiesLoading, schemaLoading, compatLoading } = args
  const mode = schemaInfo?.mode ?? capabilities?.mode
  const detectingMode = schemaLoading && capabilitiesLoading && !mode
  const detectingCaps = capabilitiesLoading && !capabilities

  const modeStatus: StatusKey = detectingMode
    ? 'unknown'
    : mode === 'unsupported'
      ? 'unavailable'
      : mode
        ? 'supported'
        : 'unknown'

  const modeNote = (() => {
    if (detectingMode) return '正在检测当前库形态。'
    if (mode === 'v2') return '新版库形态，可使用完整归因能力。'
    if (mode === 'v2-mixed') return '新旧并存的库形态，按新库口径统计。'
    if (mode === 'v1') return '旧版库形态，部分能力受限。'
    if (mode === 'unsupported') return schemaInfo?.unsupportedReason || '当前库形态不受支持。'
    return '未检测到库形态信息。'
  })()

  const hasCaps = !!capabilities
  const hasReport = !!compatReport

  const messageStatus: StatusKey = (() => {
    if (hasReport) {
      if (compatReport.contentSource === 'inline' || compatReport.contentSource === 'mixed' || compatReport.contentSource === 'sessionPart') {
        return 'supported'
      }
      if (compatReport.contentSource === 'unknown') return hasCaps ? 'supported' : 'unknown'
    }
    if (hasCaps) return 'supported'
    if (compatLoading || detectingCaps) return 'unknown'
    return 'unknown'
  })()

  const messageNote = (() => {
    if (messageStatus === 'unknown') return '正在检测消息内容可用性。'
    if (compatReport?.contentSource === 'mixed') return '检测到多种消息内容来源，可正常查看。'
    if (compatReport?.contentSource === 'sessionPart') return '消息内容来自内容块记录。'
    return '可查看会话消息内容。'
  })()

  const partStatus: StatusKey = (() => {
    if (detectingCaps) return 'unknown'
    if (capabilities?.hasSessionPart) return 'supported'
    if (hasCaps) return 'unavailable'
    return 'unknown'
  })()

  const partNote = (() => {
    if (partStatus === 'unknown') return '正在检测内容块能力。'
    if (partStatus === 'supported') return '可按内容块类型查看体积分布。'
    if (mode === 'v1') return '旧版口径不提供'
    return '当前库不提供内容块明细。'
  })()

  const archiveStatus: StatusKey = (() => {
    if (detectingCaps) return 'unknown'
    if (capabilities?.hasEvent) return 'readonly'
    if (hasCaps) return 'unavailable'
    return 'unknown'
  })()

  const archiveNote = (() => {
    if (archiveStatus === 'unknown') return '正在检测历史归档能力。'
    if (archiveStatus === 'readonly') return '可查看历史归档占用；当前版本不提供清理。'
    return '当前库没有可识别的历史归档数据。'
  })()

  const boolCapStatus = (value: boolean | undefined): StatusKey => {
    if (detectingCaps) return 'unknown'
    if (!hasCaps) return 'unknown'
    return value ? 'supported' : 'unavailable'
  }

  const boolCapNote = (status: StatusKey, supportedNote: string, unavailableNote: string): string => {
    if (status === 'unknown') return '正在检测能力状态。'
    if (status === 'supported') return supportedNote
    return unavailableNote
  }

  const todoStatus = boolCapStatus(capabilities?.hasTodo)
  const projectStatus = boolCapStatus(capabilities?.hasProject)
  const ftsStatus = boolCapStatus(capabilities?.hasFts)
  const blobStatus = boolCapStatus(capabilities?.hasBlob)

  return [
    makeRow('mode', '库形态', modeStatus, modeNote),
    makeRow('messages', '消息正文', messageStatus, messageNote),
    makeRow('content_blocks', '内容块', partStatus, partNote),
    makeRow('archive', '历史归档', archiveStatus, archiveNote),
    makeRow('todo', '待办', todoStatus, boolCapNote(todoStatus, '可识别待办数据。', '当前库不提供待办数据。')),
    makeRow('project', '项目', projectStatus, boolCapNote(projectStatus, '可按项目归类会话。', '当前库不提供项目归类信息。')),
    makeRow('fts', '搜索索引', ftsStatus, boolCapNote(ftsStatus, '可使用搜索索引能力。', '当前库不提供搜索索引。')),
    makeRow('blob', '媒体文件', blobStatus, boolCapNote(blobStatus, '可识别媒体文件数据。', '当前库不提供媒体文件数据。')),
  ]
}

export interface CompatibilityMatrixProps {
  capabilities?: StorageCapabilities | null
  schemaInfo?: SchemaInfoDTO | null
  compatReport?: CompatReport | null
  capabilitiesLoading?: boolean
  schemaLoading?: boolean
  compatLoading?: boolean
  defaultOpen?: boolean
  /** 只渲染矩阵内容（表格 + 状态说明 + 建议），用于弹窗等外层已提供容器的场景 */
  bare?: boolean
}

export default function CompatibilityMatrix(props: CompatibilityMatrixProps) {
  const capsFromProps = props.capabilities !== undefined
  const capsHook = useStorageCapabilities(!capsFromProps)
  const schemaHook = useDatabaseInfo()
  const compatHook = useCompatReport()

  const capabilities = capsFromProps ? props.capabilities ?? null : capsHook.capabilities
  const schemaInfo = props.schemaInfo !== undefined ? props.schemaInfo : schemaHook.info
  const compatReport = props.compatReport !== undefined ? props.compatReport : compatHook.report
  const capabilitiesLoading = capsFromProps ? (props.capabilitiesLoading ?? false) : capsHook.loading
  const schemaLoading = props.schemaLoading ?? schemaHook.loading
  const compatLoading = props.compatLoading ?? compatHook.loading

  const [open, setOpen] = useState(props.defaultOpen ?? false)

  const rows = useMemo(
    () =>
      buildCompatibilityRows({
        capabilities,
        schemaInfo,
        compatReport,
        capabilitiesLoading,
        schemaLoading,
        compatLoading,
      }),
    [capabilities, schemaInfo, compatReport, capabilitiesLoading, schemaLoading, compatLoading],
  )

  const mode = schemaInfo?.mode ?? capabilities?.mode
  const showPanel = props.bare || open

  const panel = showPanel && (
    <div
      id={props.bare ? undefined : 'compatibility-matrix-panel'}
      className={props.bare ? '' : 'border-t border-gray-100 px-5 py-4'}
    >
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-gray-500 border-b border-gray-100">
              <th className="py-2 pr-4 font-medium">能力</th>
              <th className="py-2 pr-4 font-medium">当前状态</th>
              <th className="py-2 font-medium">说明</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="border-b border-gray-50 last:border-b-0 align-top">
                <td className="py-2.5 pr-4 text-gray-800 whitespace-nowrap">{row.capability}</td>
                <td className="py-2.5 pr-4">
                  <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-xs rounded-full border ${STATUS_STYLES[row.status]}`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${STATUS_DOT[row.status]}`} aria-hidden="true" />
                    {row.statusLabel}
                  </span>
                </td>
                <td className="py-2.5 text-gray-600">{row.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-xs text-gray-400">
        状态说明：支持表示可用；只读表示可查看但当前版本不提供清理；不可用表示当前库不提供该能力；未检测表示暂时无法确认。
      </p>
      {props.bare && (
        <p className="mt-2 text-xs text-gray-400">建议：{modeSuggestion(mode)}</p>
      )}
    </div>
  )

  if (props.bare) return panel

  return (
    <section className="bg-white rounded-lg border border-gray-200">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-3 px-5 py-4 text-left hover:bg-gray-50 transition-colors rounded-lg"
        aria-expanded={open}
        aria-controls="compatibility-matrix-panel"
      >
        <div className="flex items-center gap-2 min-w-0">
          {open ? <ChevronDown size={16} className="text-gray-500 shrink-0" /> : <ChevronRight size={16} className="text-gray-500 shrink-0" />}
          <ShieldCheck size={16} className="text-gray-500 shrink-0" />
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-gray-900">兼容性</h3>
            <p className="text-xs text-gray-500 mt-0.5 truncate">
              当前能力矩阵 · {modeLabel(mode)}
            </p>
          </div>
        </div>
        <span className="text-xs text-gray-400 shrink-0">{open ? '收起' : '展开'}</span>
      </button>

      {panel}
    </section>
  )
}

import { ROLE_CONFIG, PART_TYPE_CONFIG } from './badgeConfig'
export { ROLE_CONFIG, PART_TYPE_CONFIG } from './badgeConfig'
import { UNKNOWN_PART_ICON } from '../../lib/partIcons'
import { normalizeStatusValue, TOOL_STATE_META, UNKNOWN_TOOL_STATE, type ToolState } from '../../lib/partPresentation'

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

/** Colored badge for a role */
export function RoleBadge({ role }: { role: string }) {
  const config = ROLE_CONFIG[role] ?? ROLE_CONFIG.system
  const Icon = config.icon
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium ${config.badgeClass}`}>
      <Icon size={12} aria-hidden="true" />
      {config.label}
    </span>
  )
}

/** 中性 Part 类型徽标：图标 + 文本，读屏不会念 emoji */
export function PartTypeBadge({ type }: { type: string }) {
  const config = PART_TYPE_CONFIG[type]
  // 未知类型也要有可读行：显示原始 type，而不是空白
  const label = config?.label ?? `未知 (${type})`
  const Icon = config?.icon ?? UNKNOWN_PART_ICON
  const badgeClass = config?.badgeClass ?? 'bg-gray-100 text-gray-600'
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium ${badgeClass}`}>
      <Icon size={12} aria-hidden="true" />
      {label}
    </span>
  )
}

/** 工具状态徽标：预览与解析共用同一套文字与语义色，未知状态不是红色 */
export function StatusBadge({ status }: { status?: string }) {
  const state: ToolState | null = normalizeStatusValue(status)
  if (!status) return null
  const meta = state ? TOOL_STATE_META[state] : UNKNOWN_TOOL_STATE
  const Icon = meta.Icon
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium ${meta.badgeClass}`}>
      <Icon size={12} className={meta.spin ? 'animate-spin' : undefined} aria-hidden="true" />
      {meta.label}
    </span>
  )
}

import { User, Bot, Wrench, FileText } from 'lucide-react'
import { PART_ICONS } from '../../lib/partIcons'

// ---------------------------------------------------------------------------
// Role helpers
// ---------------------------------------------------------------------------

export interface RoleConfig {
  label: string
  icon: typeof User
  badgeClass: string
  bgClass: string
}

export const ROLE_CONFIG: Record<string, RoleConfig> = {
  user: { label: 'User', icon: User, badgeClass: 'bg-brand-100 text-brand-700', bgClass: 'bg-brand-50' },
  assistant: { label: 'Assistant', icon: Bot, badgeClass: 'bg-green-100 text-green-700', bgClass: 'bg-green-50' },
  tool: { label: 'Tool', icon: Wrench, badgeClass: 'bg-orange-100 text-orange-700', bgClass: 'bg-orange-50' },
  system: { label: 'System', icon: FileText, badgeClass: 'bg-gray-100 text-gray-700', bgClass: 'bg-gray-50' },
}

// ---------------------------------------------------------------------------
// Part type helpers
// ---------------------------------------------------------------------------

export interface PartTypeConfig {
  label: string
  icon: typeof User
  badgeClass: string
}

// 解析 Tab 的 Part 类型徽标统一中性表面：类型不是状态，不需要用七种颜色争抢注意力。
const NEUTRAL_BADGE = 'bg-gray-100 text-gray-600'

export const PART_TYPE_CONFIG: Record<string, PartTypeConfig> = {
  text: { label: 'text', icon: PART_ICONS.text, badgeClass: NEUTRAL_BADGE },
  tool: { label: 'tool', icon: PART_ICONS.tool, badgeClass: NEUTRAL_BADGE },
  reasoning: { label: 'reasoning', icon: PART_ICONS.reasoning, badgeClass: NEUTRAL_BADGE },
  file: { label: 'file', icon: PART_ICONS.file, badgeClass: NEUTRAL_BADGE },
  patch: { label: 'patch', icon: PART_ICONS.patch, badgeClass: NEUTRAL_BADGE },
  snapshot: { label: 'snapshot', icon: PART_ICONS.snapshot, badgeClass: NEUTRAL_BADGE },
  agent: { label: 'agent', icon: PART_ICONS.agent, badgeClass: NEUTRAL_BADGE },
  'step-start': { label: 'step-start', icon: PART_ICONS['step-start'], badgeClass: NEUTRAL_BADGE },
  'step-finish': { label: 'step-finish', icon: PART_ICONS['step-finish'], badgeClass: NEUTRAL_BADGE },
  subtask: { label: 'subtask', icon: PART_ICONS.subtask, badgeClass: NEUTRAL_BADGE },
  retry: { label: 'retry', icon: PART_ICONS.retry, badgeClass: NEUTRAL_BADGE },
  compaction: { label: 'compaction', icon: PART_ICONS.compaction, badgeClass: NEUTRAL_BADGE },
}

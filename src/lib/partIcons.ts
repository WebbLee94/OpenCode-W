import {
  AlignLeft,
  Archive,
  Bot,
  Brain,
  Camera,
  CircleHelp,
  Flag,
  GitBranch,
  GitCommitHorizontal,
  Paperclip,
  PlayCircle,
  RotateCcw,
  Wrench,
  type LucideIcon,
} from 'lucide-react'

/**
 * Part 类型的图标单一来源：
 * 预览 Bubble 与解析 Tab 徽标使用同一套 Lucide 图标，避免一处 emoji、一处线框图标。
 */
export const PART_ICONS: Record<string, LucideIcon> = {
  text: AlignLeft,
  reasoning: Brain,
  tool: Wrench,
  file: Paperclip,
  patch: GitCommitHorizontal,
  snapshot: Camera,
  agent: Bot,
  'step-start': PlayCircle,
  'step-finish': Flag,
  subtask: GitBranch,
  retry: RotateCcw,
  compaction: Archive,
}

export const UNKNOWN_PART_ICON = CircleHelp

import { useId, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'

/**
 * Part 展示原语。
 *
 * 1.5.0 之前每个 Part 都是同一种彩色卡片，导致正文、工具、事件视觉权重相同。
 * 现在拆成三种原语：
 *   - PartRow：中性表面的单行（reasoning/tool/patch/subtask/retry 默认折叠成一行）
 *   - PartChip：消息头/尾的小标签（agent、snapshot）
 *   - TimelineEvent：跨整行的上下文边界线（compaction）
 *
 * 颜色只表达语义（运行中/成功/失败/警告），不再按 Part 类型上色，
 * 这样用户扫读时先看到内容结构，而不是一堆不同颜色的盒子。
 */
export type PartTone = 'neutral' | 'running' | 'success' | 'danger' | 'warning'

export const PART_TONE_TEXT: Record<PartTone, string> = {
  neutral: 'text-gray-500',
  running: 'text-blue-600',
  success: 'text-emerald-600',
  danger: 'text-red-600',
  warning: 'text-amber-600',
}

export interface PartRowProps {
  icon?: ReactNode
  title: ReactNode
  /** 右侧状态（完成/失败等），文字本身要可读，不能只靠颜色 */
  status?: ReactNode
  /** 标题后的弱化元信息（时长、hash、callID 等） */
  meta?: ReactNode
  tone?: PartTone
  children?: ReactNode
  /** 有 children 时是否提供展开按钮，默认折叠以降低噪声 */
  collapsible?: boolean
  defaultExpanded?: boolean
  /** 内容为空但仍有必要提示时的文案（例如“无法预览”） */
  emptyHint?: string
  /** 展开按钮的可访问名（名词短语），生成「展开思考内容 / 收起思考内容」 */
  expandLabel?: string
  className?: string
}

export function PartRow({
  icon,
  title,
  status,
  meta,
  tone = 'neutral',
  children,
  collapsible = true,
  defaultExpanded = false,
  emptyHint,
  expandLabel = '内容',
  className = '',
}: PartRowProps) {
  const [expanded, setExpanded] = useState(defaultExpanded)
  const contentId = useId()
  const hasContent = Boolean(children)
  const canExpand = collapsible && hasContent

  return (
    <div className={`min-w-0 max-w-full ${className}`}>
      <div className="flex min-w-0 items-start gap-2 rounded-md px-1 py-1 hover:bg-gray-50">
        {icon && (
          <span className={`mt-0.5 shrink-0 ${PART_TONE_TEXT[tone]}`} aria-hidden="true">
            {icon}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
            <span className="min-w-0 break-words text-gray-700">{title}</span>
            {meta && <span className="text-xs text-gray-400 break-words">{meta}</span>}
          </div>
          {!hasContent && emptyHint && (
            <div className="mt-0.5 text-xs text-gray-400">{emptyHint}</div>
          )}
        </div>
        {status && <div className="shrink-0 text-xs">{status}</div>}
        {canExpand && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={contentId}
            aria-label={`${expanded ? '收起' : '展开'}${expandLabel}`}
            onClick={() => setExpanded(v => !v)}
            className="shrink-0 rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
        )}
      </div>
      {canExpand && (
        // 容器始终存在，保证 aria-controls 指向有效节点；内容按需挂载，避免长输出一次性进 DOM。
        <div id={contentId} hidden={!expanded} className="mt-1 min-w-0 pl-6">
          {expanded ? children : null}
        </div>
      )}
    </div>
  )
}

export interface PartChipProps {
  icon?: ReactNode
  children: ReactNode
  tone?: PartTone
  title?: string
  className?: string
}

/** 消息头/尾的轻量标签，用于 agent 与 snapshot 这类不应占用整行的信息 */
export function PartChip({ icon, children, tone = 'neutral', title, className = '' }: PartChipProps) {
  return (
    <span
      title={title}
      className={`inline-flex min-w-0 max-w-full items-center gap-1 rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600 ${className}`}
    >
      {icon && (
        <span className={`shrink-0 ${PART_TONE_TEXT[tone]}`} aria-hidden="true">
          {icon}
        </span>
      )}
      <span className="truncate">{children}</span>
    </span>
  )
}

export interface TimelineEventProps {
  icon?: ReactNode
  title: ReactNode
  meta?: ReactNode
  note?: string
  tone?: PartTone
  children?: ReactNode
  collapsible?: boolean
  defaultExpanded?: boolean
  /** 展开按钮的可访问名（名词短语），生成「展开压缩摘要 / 收起压缩摘要」 */
  expandLabel?: string
}

/**
 * 上下文边界线：左右横线把“压缩”从普通内容里分离出来。
 * 没有卡片背景，避免在时间线上形成一个假消息。
 */
export function TimelineEvent({
  icon,
  title,
  meta,
  note,
  tone = 'neutral',
  children,
  collapsible = false,
  defaultExpanded = false,
  expandLabel = '内容',
}: TimelineEventProps) {
  const [expanded, setExpanded] = useState(defaultExpanded)
  const contentId = useId()
  const canExpand = collapsible && Boolean(children)

  return (
    <div className="my-2 min-w-0" role="note">
      <div className="flex min-w-0 items-center gap-2 text-xs">
        <span className="h-px min-w-2 flex-1 bg-gray-200" aria-hidden="true" />
        <span className="flex min-w-0 items-center gap-1.5">
          {icon && (
            <span className={`shrink-0 ${PART_TONE_TEXT[tone]}`} aria-hidden="true">
              {icon}
            </span>
          )}
          <span className="text-gray-600">{title}</span>
          {meta && <span className="text-gray-400">{meta}</span>}
          {canExpand && (
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={contentId}
              aria-label={`${expanded ? '收起' : '展开'}${expandLabel}`}
              onClick={() => setExpanded(v => !v)}
              className="rounded p-0.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
          )}
        </span>
        <span className="h-px min-w-2 flex-1 bg-gray-200" aria-hidden="true" />
      </div>
      {note && <p className="mt-1 text-center text-xs text-gray-400 break-words">{note}</p>}
      {canExpand && (
        <div id={contentId} hidden={!expanded} className="mt-1">
          {expanded ? children : null}
        </div>
      )}
    </div>
  )
}

import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { RoleBadge } from '../messages/badges'
import type { MessageDTO, MessageDetailDTO } from '../../../shared/types'
import { IPC_CHANNELS } from '../../../shared/ipc-channels'
import { invokeSafe } from '../../lib/ipc'
import { formatRelativeTime } from '../../lib/format'
import { mayContainCompactionBoundary } from '../../lib/partPresentation'
import { ExpandableMarkdown } from '../../components/MarkdownBlock'
import { renderPart } from './PartBubbles/registry'
import PartTimeline from './PartBubbles/PartTimeline'

/**
 * 预览流只把“正文/工具/事件”放进时间线；
 * 附件、agent、快照有各自的落点（附件带 / 消息头 chip / 消息尾微标签），
 * 这样时间线不会因为一条消息附了图就被拆成多个卡片。
 */
const HEADER_PART_TYPES = new Set(['agent'])
const FOOTER_PART_TYPES = new Set(['snapshot'])
const BOUNDARY_PART_TYPES = new Set(['compaction'])
const ATTACHMENT_PART_TYPES = new Set(['file'])

interface ConversationViewProps {
  messages: MessageDTO[]
  loading?: boolean
}

interface MessageItemProps {
  msg: MessageDTO
  detail?: MessageDetailDTO
  loadingDetail: boolean
  onNeedDetail: (id: string) => void
}

/**
 * 单条消息独立成组件：
 *   1. 懒加载详情（进入视口附近才发 IPC，浏览器 E2E/测试环境没有 IntersectionObserver 时立即加载）
 *   2. 消息之间互不重渲染，50 条消息的页面滚动更稳
 */
const MessageItem = memo(function MessageItem({ msg, detail, loadingDetail, onNeedDetail }: MessageItemProps) {
  const ref = useRef<HTMLDivElement>(null)
  // system/synthetic 真库有近 3 千条，普通提示不需要 Part 详情；
  // 只有内容像压缩摘要时才拉详情来画边界线，避免一页多几十次 IPC。
  const canLoadDetail = msg.role !== 'system' || mayContainCompactionBoundary(msg)

  useEffect(() => {
    if (detail || !canLoadDetail) return
    const el = ref.current
    if (!el) return
    if (typeof IntersectionObserver === 'undefined') {
      onNeedDetail(msg.id)
      return
    }
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          observer.disconnect()
          onNeedDetail(msg.id)
        }
      },
      { rootMargin: '200px 0px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [detail, canLoadDetail, msg.id, onNeedDetail])

  const parts = detail?.parts ?? []
  const agentParts = parts.filter(p => HEADER_PART_TYPES.has(p.type))
  const snapshotParts = parts.filter(p => FOOTER_PART_TYPES.has(p.type))
  const boundaryParts = parts.filter(p => BOUNDARY_PART_TYPES.has(p.type))
  const attachmentParts = parts.filter(p => ATTACHMENT_PART_TYPES.has(p.type))
  const flowParts = parts.filter(
    p => !HEADER_PART_TYPES.has(p.type)
      && !FOOTER_PART_TYPES.has(p.type)
      && !BOUNDARY_PART_TYPES.has(p.type)
      && !ATTACHMENT_PART_TYPES.has(p.type),
  )

  // 压缩消息在 v2 里是 type='compaction'，后端归一成 system 角色。
  // 这类消息不能套 system 的灰色小字：它必须显示为上下文边界线。
  if (msg.role === 'system') {
    return (
      <div ref={ref} data-message-id={msg.id} className="conversation-message min-w-0 max-w-full">
        {boundaryParts.length > 0 ? (
          <div className="min-w-0 space-y-1">
            {boundaryParts.map(part => renderPart(part, { role: msg.role }))}
          </div>
        ) : (
          <div className="py-1 text-center text-xs text-gray-500">
            <span className="break-words">{msg.content || 'system'}</span>
            <span className="ml-2 text-gray-400">{formatRelativeTime(msg.time_created)}</span>
          </div>
        )}
      </div>
    )
  }

  const isUser = msg.role === 'user'
  const hasTextPart = flowParts.some(p => p.type === 'text' && Boolean(p.text))
  const hasParts = parts.length > 0
  // 用户消息用详情的完整正文；assistant/tool 的列表预览已足够，
  // 且后端在没有文本块时会把 data JSON 当作 content 兜底，不能拿来当正文展示。
  const contentText = isUser ? (detail?.content || msg.content || '') : (msg.content || '')
  // 有 text part 时以 part 为准，避免同一条正文在预览里出现两次。
  const showContent = !hasTextPart && Boolean(contentText) && !(msg.role === 'tool' && hasParts)
  const showWaiting = !detail && !loadingDetail && !contentText && msg.role !== 'user'
  const showLoading = loadingDetail && !detail && !contentText

  return (
    <article
      ref={ref}
      data-message-id={msg.id}
      className={`conversation-message min-w-0 max-w-full rounded-lg px-2 py-1.5 ${
        isUser ? 'ml-auto w-4/5 border border-brand-100 bg-brand-50/50' : ''
      }`}
    >
      <header className="mb-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <RoleBadge role={msg.role} />
        {agentParts.map(part => renderPart(part, { role: msg.role }))}
        <span className="text-xs text-gray-400">{formatRelativeTime(msg.time_created)}</span>
      </header>

      <div className="min-w-0 space-y-1.5">
        {/* 压缩边界放在正文之前：用户先知道“下面看到的是摘要” */}
        {boundaryParts.map(part => renderPart(part, { role: msg.role }))}

        {showContent && (
          <ExpandableMarkdown content={contentText} plain={isUser} />
        )}

        {flowParts.length > 0 && <PartTimeline parts={flowParts} role={msg.role} />}

        {attachmentParts.length > 0 && (
          <div className="grid min-w-0 grid-cols-1 gap-1.5 sm:grid-cols-2">
            {attachmentParts.map(part => renderPart(part, { role: msg.role }))}
          </div>
        )}

        {snapshotParts.length > 0 && (
          <div className="flex min-w-0 flex-wrap gap-1.5">
            {snapshotParts.map(part => renderPart(part, { role: msg.role }))}
          </div>
        )}

        {showLoading && <div className="text-xs italic text-gray-400">加载详情…</div>}
        {showWaiting && <div className="text-xs italic text-gray-400">（执行中…）</div>}
      </div>
    </article>
  )
})

export default function ConversationView({ messages, loading }: ConversationViewProps) {
  const [details, setDetails] = useState<Map<string, MessageDetailDTO>>(new Map())
  const [loadingIds, setLoadingIds] = useState<Set<string>>(new Set())
  // 用 ref 做去重与最新值判断，保证 onNeedDetail 引用稳定（IntersectionObserver 不会因父组件重渲染反复重建）
  const detailsRef = useRef(details)
  detailsRef.current = details
  const loadingRef = useRef<Set<string>>(new Set())

  const loadDetail = useCallback(async (msgId: string) => {
    if (detailsRef.current.has(msgId) || loadingRef.current.has(msgId)) return
    loadingRef.current.add(msgId)
    setLoadingIds(prev => new Set(prev).add(msgId))
    try {
      const d = await invokeSafe<MessageDetailDTO | null>(IPC_CHANNELS.MESSAGES_DETAIL, msgId)
      if (d) {
        setDetails(prev => {
          const next = new Map(prev)
          // 重新插入：最新读取的消息排到最后，超限时淘汰最旧的详情缓存
          next.delete(msgId)
          next.set(msgId, d)
          if (next.size > 100) {
            const oldest = next.keys().next().value
            if (oldest !== undefined) next.delete(oldest)
          }
          return next
        })
      }
    } catch {
      // 详情失败不应打断预览：保留消息预览内容即可
    } finally {
      loadingRef.current.delete(msgId)
      setLoadingIds(prev => {
        const next = new Set(prev)
        next.delete(msgId)
        return next
      })
    }
  }, [])

  if (loading && messages.length === 0) {
    return <div className="flex items-center justify-center py-20 text-sm text-gray-400">加载中...</div>
  }
  if (messages.length === 0) {
    return <div className="flex items-center justify-center py-20 text-sm text-gray-400">暂无消息</div>
  }

  return (
    <div className="w-full min-w-0 space-y-3">
      {messages.map(msg => (
        <MessageItem
          key={msg.id}
          msg={msg}
          detail={details.get(msg.id)}
          loadingDetail={loadingIds.has(msg.id)}
          onNeedDetail={loadDetail}
        />
      ))}
    </div>
  )
}

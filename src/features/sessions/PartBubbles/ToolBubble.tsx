import { Wrench } from 'lucide-react'
import { useId, useState } from 'react'
import { formatBytes } from '../../../lib/format'
import { dataUrlByteSize, isDataUrl, MAX_INLINE_IMAGE_BYTES, normalizeToolState, TOOL_STATE_META, UNKNOWN_TOOL_STATE } from '../../../lib/partPresentation'
import { PartRow } from './PartBubbleShell'
import type { PartBubbleProps } from './partProps'

const ERROR_PREVIEW_LINES = 12

type Attachment = NonNullable<PartBubbleProps['part']['attachments']>[number]

/** 内联附件与 FileBubble 同策略：图片 ≤4MB 内联缩略图，其余只给可读降级 */
function AttachmentItem({ attachment }: { attachment: Attachment }) {
  const [imageFailed, setImageFailed] = useState(false)

  const inline = isDataUrl(attachment.url)
  const mime = attachment.mime || /^data:([^;,]+)/.exec(attachment.url)?.[1] || ''
  const isImage = mime.startsWith('image/')
  const bytes = inline ? dataUrlByteSize(attachment.url) : undefined
  const canInlineImage = inline && isImage && bytes !== undefined && bytes <= MAX_INLINE_IMAGE_BYTES
  const name = attachment.filename || (inline ? '内联附件' : mime || '附件')
  const meta = [mime, bytes !== undefined ? formatBytes(bytes) : undefined].filter(Boolean).join(' · ')

  if (inline && !canInlineImage) {
    return (
      <li className="min-w-0 break-words text-gray-600">
        <span className="break-all">{name}</span>
        {meta && <span className="ml-1 text-gray-400">{meta}</span>}
        <span className="ml-1 text-gray-400">无法预览</span>
      </li>
    )
  }

  if (canInlineImage) {
    if (imageFailed) {
      return (
        <li className="min-w-0 break-words text-gray-600">
          <span className="break-all">{name}</span>
          <span className="ml-1 text-gray-400">图片加载失败</span>
        </li>
      )
    }
    return (
      <li className="flex min-w-0 items-center gap-2">
        <img
          src={attachment.url}
          alt={name}
          loading="lazy"
          onError={() => setImageFailed(true)}
          className="h-10 w-10 shrink-0 rounded border border-gray-200 object-cover"
        />
        <span className="min-w-0">
          <span className="block truncate text-gray-600">{name}</span>
          {meta && <span className="block text-gray-400">{meta}</span>}
        </span>
      </li>
    )
  }

  return (
    <li className="min-w-0 break-words text-gray-600">
      {name}：
      <a
        href={attachment.url}
        target="_blank"
        rel="noreferrer"
        className="text-brand-600 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        {attachment.url.slice(0, 60)}
      </a>
    </li>
  )
}

export default function ToolBubble({ part }: PartBubbleProps) {
  // 与解析 Tab 共用同一套状态归一化与文案
  const state = normalizeToolState(part)
  const meta = state ? TOOL_STATE_META[state] : UNKNOWN_TOOL_STATE
  const [errorExpanded, setErrorExpanded] = useState(false)
  const errorId = useId()

  const toolName = part.toolName || part.summary || 'tool'
  const description = part.title && part.title !== toolName ? part.title : undefined
  const hasInput = Boolean(part.input)
  const hasOutput = Boolean(part.output)
  const hasError = Boolean(part.error)
  const attachments = part.attachments && part.attachments.length > 0 ? part.attachments : null
  const hasDetail = hasInput || hasOutput || hasError || Boolean(attachments)

  const errorLines = part.error ? part.error.split('\n') : []
  const errorTruncated = errorLines.length > ERROR_PREVIEW_LINES
  const errorDisplay = errorExpanded
    ? part.error || ''
    : errorLines.slice(0, ERROR_PREVIEW_LINES).join('\n')

  const StatusIcon = meta.Icon

  return (
    <PartRow
      icon={<Wrench size={14} />}
      title={
        // callID 只在 title 里保留，默认行不占空间
        <span className="min-w-0" title={part.callID ? `call ${part.callID}` : undefined}>
          <span className="font-mono text-gray-800">{toolName}</span>
          {description && <span className="ml-1.5 text-gray-500">{description}</span>}
        </span>
      }
      status={
        // 图标 + 文字同时存在，读屏和色盲用户都不依赖颜色
        <span className={`inline-flex items-center gap-1 text-xs ${meta.textClass}`}>
          <StatusIcon size={13} className={meta.spin ? 'animate-spin' : undefined} aria-hidden="true" />
          {meta.label}
        </span>
      }
      // 失败默认展开，用户不需要再点一次才能看到原因
      collapsible={hasDetail}
      defaultExpanded={state === 'error' && hasError}
      expandLabel={` ${toolName} 详情`}
    >
      <div className="min-w-0 max-w-full space-y-2 text-xs">
        {hasInput && (
          <div className="min-w-0">
            <div className="mb-1 text-gray-500">输入</div>
            <pre className="max-h-48 max-w-full overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-all rounded bg-gray-800 p-2 text-gray-100">
              {part.input}
            </pre>
          </div>
        )}
        {hasOutput && (
          <div className="min-w-0">
            <div className="mb-1 text-gray-500">输出</div>
            <pre className="max-h-64 max-w-full overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-all rounded bg-gray-800 p-2 text-gray-100">
              {part.output}
            </pre>
          </div>
        )}
        {hasError && part.error && (
          <div className="min-w-0">
            <div className="mb-1 text-red-600">错误</div>
            <pre id={errorId} className="max-h-64 max-w-full overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-all rounded border border-red-200 bg-red-50 p-2 text-red-800">
              {errorDisplay}
            </pre>
            {errorTruncated && (
              <button
                type="button"
                aria-expanded={errorExpanded}
                aria-controls={errorId}
                onClick={() => setErrorExpanded(v => !v)}
                className="mt-1 text-xs text-brand-600 hover:text-brand-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                {errorExpanded ? '收起错误' : `展开完整错误（共 ${errorLines.length} 行）`}
              </button>
            )}
          </div>
        )}
        {attachments && (
          <div className="min-w-0">
            <div className="mb-1 text-gray-500">附件（{attachments.length}）</div>
            <ul className="space-y-1">
              {attachments.map((attachment, i) => (
                <AttachmentItem key={`${attachment.url.slice(0, 32)}-${i}`} attachment={attachment} />
              ))}
            </ul>
          </div>
        )}
      </div>
    </PartRow>
  )
}

import { FileText, Paperclip } from 'lucide-react'
import { useState } from 'react'
import { formatBytes } from '../../../lib/format'
import { dataUrlByteSize, isDataUrl, MAX_INLINE_IMAGE_BYTES } from '../../../lib/partPresentation'
import { PartRow } from './PartBubbleShell'
import type { PartBubbleProps } from './partProps'

const IMAGE_MIME_PREFIX = 'image/'

function fileNameOf(url: string): string {
  try {
    const cleaned = url.split('?')[0].split('#')[0]
    return decodeURIComponent(cleaned.split('/').pop() || '') || '附件'
  } catch {
    return '附件'
  }
}

/**
 * 附件呈现策略：
 *   - 普通 URL：图片缩略图 / 文件行，可打开原文件
 *   - `data:image/*` 且估算 ≤ 4MB：直接内联缩略图（真库 36/36 file 均为这种）
 *   - 其他 data URI（非图片或过大）：文件名 + MIME + 体积 + “无法预览”，绝不渲染链接
 *   - 图片加载失败：显示文件名 + “图片加载失败”，不展示破图
 * base64 不得进入 alt / title / href / 摘要。
 */
export default function FileBubble({ part, role }: PartBubbleProps) {
  const [imageFailed, setImageFailed] = useState(false)

  const mime = part.fileMime || /^data:([^;,]+)/.exec(part.fileUrl || '')?.[1] || ''
  const isImage = mime.startsWith(IMAGE_MIME_PREFIX)
  const inline = isDataUrl(part.fileUrl)
  const inlineBytes = inline ? dataUrlByteSize(part.fileUrl) : undefined
  const canInlineImage = inline
    && isImage
    && inlineBytes !== undefined
    && inlineBytes <= MAX_INLINE_IMAGE_BYTES
  const fileName = part.fileName || (inline ? '内联附件' : part.fileUrl ? fileNameOf(part.fileUrl) : '附件')
  // 用户主动附加的文件和工具产物语义不同，标签要区分
  const sourceLabel = role === 'user' ? '用户附件' : '工具产物'
  const meta = [sourceLabel, mime, inlineBytes !== undefined ? formatBytes(inlineBytes) : undefined]
    .filter(Boolean).join(' · ')

  if (!part.fileUrl) {
    return (
      <PartRow
        icon={<Paperclip size={14} />}
        title={fileName}
        meta={meta}
        status={<span className="text-gray-400">无法预览</span>}
        collapsible={false}
      />
    )
  }

  // 图片加载失败：普通 URL 和内联 data URI 都不展示破图
  if (imageFailed) {
    return (
      <PartRow
        icon={<Paperclip size={14} />}
        title={fileName}
        meta={meta}
        status={<span className="text-gray-400">图片加载失败</span>}
        collapsible={false}
      />
    )
  }

  // data URI 非图片 / 超限：可读降级，不产生包含 base64 的链接
  if (inline && !canInlineImage) {
    return (
      <PartRow
        icon={<Paperclip size={14} />}
        title={fileName}
        meta={meta}
        status={<span className="text-gray-400">无法预览</span>}
        collapsible={false}
      />
    )
  }

  if (canInlineImage) {
    return (
      <div className="flex min-w-0 max-w-full items-start gap-2 rounded-md p-1" title={fileName}>
        <img
          src={part.fileUrl}
          alt={fileName}
          loading="lazy"
          onError={() => setImageFailed(true)}
          className="h-14 w-14 shrink-0 rounded border border-gray-200 object-cover md:h-[72px] md:w-[72px]"
        />
        <span className="min-w-0 py-0.5">
          <span className="block truncate text-xs text-gray-700">{fileName}</span>
          <span className="mt-0.5 block text-[11px] text-gray-400">{meta}</span>
        </span>
      </div>
    )
  }

  if (isImage) {
    return (
      <a
        href={part.fileUrl}
        target="_blank"
        rel="noreferrer"
        title={`${fileName}（${sourceLabel}）`}
        className="flex min-w-0 max-w-full items-start gap-2 rounded-md p-1 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        <img
          src={part.fileUrl}
          alt={fileName}
          loading="lazy"
          onError={() => setImageFailed(true)}
          className="h-14 w-14 shrink-0 rounded border border-gray-200 object-cover md:h-[72px] md:w-[72px]"
        />
        <span className="min-w-0 py-0.5">
          <span className="block truncate text-xs text-gray-700">{fileName}</span>
          <span className="mt-0.5 block text-[11px] text-gray-400">
            {sourceLabel}
            {mime ? ` · ${mime}` : ''}
          </span>
        </span>
      </a>
    )
  }

  return (
    <PartRow
      icon={<FileText size={14} />}
      title={
        <a
          href={part.fileUrl}
          target="_blank"
          rel="noreferrer"
          className="break-all text-brand-600 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          {fileName}
        </a>
      }
      meta={[sourceLabel, mime, part.fileSource?.path].filter(Boolean).join(' · ')}
      status={<span className="text-gray-400">打开</span>}
      collapsible={false}
    />
  )
}

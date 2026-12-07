import { ExpandableMarkdown } from '../../../components/MarkdownBlock'
import type { PartBubbleProps } from './partProps'

/**
 * 正文是阅读流本身，不再套卡片：没有标题行、没有边框。
 * synthetic / ignored 是给排查用的标记，保持弱化但不能丢（用户需要知道这段不是模型原生输出）。
 */
export default function TextBubble({ part, role }: PartBubbleProps) {
  if (!part.text) return null
  const isUser = role === 'user'
  return (
    <div className="min-w-0 max-w-full">
      {(part.synthetic || part.ignored) && (
        <div className="mb-1 flex flex-wrap gap-2 text-[11px] text-gray-400">
          {part.synthetic && <span>合成内容</span>}
          {part.ignored && <span>已忽略</span>}
        </div>
      )}
      <ExpandableMarkdown content={part.text} plain={isUser} />
    </div>
  )
}

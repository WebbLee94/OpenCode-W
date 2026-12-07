import { useId, useMemo, useState, type ComponentPropsWithoutRef } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import hljs from 'highlight.js/lib/core'
import ts from 'highlight.js/lib/languages/typescript'
import js from 'highlight.js/lib/languages/javascript'
import python from 'highlight.js/lib/languages/python'
import json from 'highlight.js/lib/languages/json'
import bash from 'highlight.js/lib/languages/bash'
import sql from 'highlight.js/lib/languages/sql'
import css from 'highlight.js/lib/languages/css'
import html from 'highlight.js/lib/languages/xml'

// 预览（时间线）和解析（卡片）共用同一份 Markdown 渲染，避免两处高亮规则漂移。
hljs.registerLanguage('typescript', ts)
hljs.registerLanguage('javascript', js)
hljs.registerLanguage('python', python)
hljs.registerLanguage('json', json)
hljs.registerLanguage('bash', bash)
hljs.registerLanguage('sql', sql)
hljs.registerLanguage('css', css)
hljs.registerLanguage('html', html)

export function MarkdownBlock({ content }: { content: string }) {
  const components = useMemo(() => ({
    code({ inline, className, children, ...props }: ComponentPropsWithoutRef<'code'> & { inline?: boolean }) {
      if (inline) return <code className="rounded bg-gray-100 px-1 text-sm" {...props}>{children}</code>
      const match = /language-(\w+)/.exec(className || '')
      const code = String(children).replace(/\n$/, '')
      if (match && hljs.getLanguage(match[1])) {
        try {
          const highlighted = hljs.highlight(code, { language: match[1] }).value
          return <pre className="hljs max-w-full rounded bg-gray-900 p-3 text-sm text-gray-100 whitespace-pre-wrap break-all !overflow-hidden"><code dangerouslySetInnerHTML={{ __html: highlighted }} /></pre>
        } catch { /* 高亮失败时退回纯文本 */ }
      }
      return <pre className="max-w-full rounded bg-gray-100 p-3 text-sm whitespace-pre-wrap break-all !overflow-hidden"><code>{code}</code></pre>
    }
  }), [])
  return (
    <div className="prose prose-sm min-w-0 max-w-full break-words text-gray-800 markdown-content [&_pre]:!overflow-hidden [&_pre]:max-w-full [&_table]:!overflow-hidden">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{content}</ReactMarkdown>
    </div>
  )
}

export const CONTENT_PREVIEW_THRESHOLD = 800

/**
 * 截断时尽量落在段落边界：直接切 800 字经常把代码块/表格从中间劈开，
 * Markdown 渲染后会变成一段乱码。回退距离不足时仍按原长度截断。
 */
function previewSlice(content: string, threshold: number): string {
  const limit = Math.min(content.length, threshold)
  const paragraphBreak = content.lastIndexOf('\n\n', limit)
  if (paragraphBreak >= Math.floor(threshold * 0.6)) {
    return content.slice(0, paragraphBreak) + '\n\n…'
  }
  return content.slice(0, limit) + '…'
}

interface ExpandableMarkdownProps {
  content: string
  threshold?: number
  /** 用户消息是纯文本，不要按 Markdown 改写排版 */
  plain?: boolean
}

export function ExpandableMarkdown({ content, threshold = CONTENT_PREVIEW_THRESHOLD, plain = false }: ExpandableMarkdownProps) {
  const [expanded, setExpanded] = useState(false)
  const contentId = useId()
  if (!content) return null
  if (content.length <= threshold) {
    return plain
      ? <div className="whitespace-pre-wrap text-sm text-gray-800 break-words">{content}</div>
      : <MarkdownBlock content={content} />
  }
  const display = expanded ? content : previewSlice(content, threshold)
  return (
    <div className="min-w-0">
      <div id={contentId}>
        {plain
          ? <div className="whitespace-pre-wrap text-sm text-gray-800 break-words">{display}</div>
          : <MarkdownBlock content={display} />}
      </div>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={contentId}
        onClick={() => setExpanded(v => !v)}
        className="mt-1 inline-flex items-center gap-1 text-xs text-brand-600 hover:text-brand-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        {expanded
          ? <><ChevronUp size={12} aria-hidden="true" /> 收起</>
          : <><ChevronDown size={12} aria-hidden="true" /> 展开全部 ({content.length} 字符)</>}
      </button>
    </div>
  )
}

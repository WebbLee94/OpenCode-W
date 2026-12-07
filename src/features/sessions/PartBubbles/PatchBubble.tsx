import { GitCommitHorizontal } from 'lucide-react'
import { PartRow } from './PartBubbleShell'
import type { PartBubbleProps } from './partProps'

/**
 * 补丁只保留动作摘要：用户先知道“改了几个文件”，需要时再列出路径。
 * 没有 files 时不渲染（避免出现没有信息的空行）；hash 仍在 meta 中可追踪。
 */
export default function PatchBubble({ part }: PartBubbleProps) {
  const files = part.patchFiles ?? []
  if (files.length === 0) return null

  return (
    <PartRow
      icon={<GitCommitHorizontal size={14} />}
      title={`修改 ${files.length} 个文件`}
      meta={part.patchHash ? part.patchHash.slice(0, 12) : undefined}
      collapsible
      defaultExpanded={false}
      expandLabel={`修改的 ${files.length} 个文件`}
    >
      <ul className="space-y-0.5 text-xs">
        {files.map((file, i) => (
          <li key={`${file}-${i}`} className="truncate text-gray-600" title={file}>
            {file}
          </li>
        ))}
      </ul>
    </PartRow>
  )
}

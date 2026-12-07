import { GitBranch } from 'lucide-react'
import { PartRow } from './PartBubbleShell'
import type { PartBubbleProps } from './partProps'

/** 子任务先给一行分支摘要，prompt/model 等细节折叠；缺描述时保留“子任务”字样 */
export default function SubtaskBubble({ part }: PartBubbleProps) {
  const title = part.subtaskDescription || part.subtaskAgent || '子任务'
  const model = part.subtaskModel
    ? `${part.subtaskModel.providerID}/${part.subtaskModel.modelID}`
    : undefined
  const hasDetail = Boolean(part.subtaskPrompt || part.subtaskCommand || model)

  return (
    <PartRow
      icon={<GitBranch size={14} />}
      title={title}
      meta={[part.subtaskAgent && part.subtaskDescription ? part.subtaskAgent : undefined, model].filter(Boolean).join(' · ') || undefined}
      collapsible={hasDetail}
      defaultExpanded={false}
      expandLabel="子任务详情"
    >
      <div className="min-w-0 space-y-1 text-xs">
        {part.subtaskPrompt && (
          <pre className="max-h-64 max-w-full overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-all rounded bg-gray-50 p-2 text-gray-700">
            {part.subtaskPrompt}
          </pre>
        )}
        {part.subtaskCommand && (
          <div className="break-all font-mono text-gray-600">$ {part.subtaskCommand}</div>
        )}
        {model && <div className="text-gray-400">模型：{model}</div>}
      </div>
    </PartRow>
  )
}

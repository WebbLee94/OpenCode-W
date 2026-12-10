/**
 * 区块统一骨架：标题 + 覆盖芯片 + 下钻 / 分享 + 内容 + 口径脚注。
 *
 * 顺序与交互稿 §3.2 一致；窄屏时标题与操作换行，不压住标题。
 */

import type { ReactNode } from 'react'
import { Share2 } from 'lucide-react'

export interface SectionCardProps {
  /** 区块标识，用于 `aria-labelledby`（`h-${id}`）。 */
  id: string
  title: string
  /** 覆盖芯片文案（样本 / 覆盖率 / 合计）。 */
  coverage?: ReactNode
  /** 下钻入口；不传则不显示。 */
  drill?: { label?: string; onClick: () => void }
  /** 结果区块的分享图标入口。 */
  share?: { onClick: () => void }
  /** 口径脚注：样本、覆盖率、数据起始、推断规则。 */
  footnote?: ReactNode
  children: ReactNode
}

export function SectionCard({
  id,
  title,
  coverage,
  drill,
  share,
  footnote,
  children,
}: SectionCardProps) {
  return (
    <section
      aria-labelledby={`h-${id}`}
      className="min-w-0 overflow-hidden rounded-lg border border-gray-200 bg-white"
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 px-4 pt-3.5 sm:px-[18px]">
        <h3 id={`h-${id}`} className="min-w-0 text-[15px] font-semibold tracking-tight text-gray-900">
          {title}
        </h3>
        {coverage && (
          <span className="inline-flex max-w-full items-center gap-1 rounded-md border border-gray-200 bg-gray-50 px-2 py-0.5 text-[11px] text-gray-600">
            <span className="min-w-0 [overflow-wrap:anywhere]">{coverage}</span>
          </span>
        )}
        {(drill || share) && (
          <div className="ml-auto flex shrink-0 flex-wrap items-center gap-1.5">
            {share && (
              <button
                type="button"
                onClick={share.onClick}
                aria-label="打开分享卡预览"
                title="分享卡预览"
                className="inline-flex h-9 w-9 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 hover:text-gray-700"
              >
                <Share2 size={15} aria-hidden="true" />
              </button>
            )}
            {drill && (
              <button
                type="button"
                onClick={drill.onClick}
                className="inline-flex min-h-9 items-center rounded-md px-2 text-xs font-medium text-brand-600 hover:bg-brand-50 hover:underline underline-offset-2"
              >
                {drill.label ?? '查看会话列表 →'}
              </button>
            )}
          </div>
        )}
      </div>
      <div className="min-w-0 space-y-3 px-4 pb-4 pt-2.5 sm:px-[18px]">{children}</div>
      {footnote && (
        <div className="border-t border-dashed border-gray-200 px-4 py-2.5 text-xs leading-6 text-gray-500 sm:px-[18px]">
          {footnote}
        </div>
      )}
    </section>
  )
}

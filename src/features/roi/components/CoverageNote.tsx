/**
 * 覆盖说明行：样本量 / 覆盖率 / 数据起始。
 *
 * 每个区块都必须有；禁止裸比例。调用方负责把「X / Y」和百分比写进
 * children（口径不同，措辞也不同），本组件只统一图标、排版与起始日期。
 */

import type { ReactNode } from 'react'
import { Info } from 'lucide-react'
import { localDate } from '../format'

export interface CoverageNoteProps {
  children: ReactNode
  /** 最早的数据时间（毫秒）：渲染为「（本机数据自 YYYY-MM-DD 起）」。 */
  sinceMs?: number | null
}

export function CoverageNote({ children, sinceMs }: CoverageNoteProps) {
  return (
    <p className="flex items-start gap-1.5 text-xs leading-5 text-gray-500">
      <Info size={13} className="mt-0.5 shrink-0 text-gray-400" aria-hidden="true" />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {children}
        {sinceMs != null && <>（本机数据自 {localDate(sinceMs)} 起）</>}
      </span>
    </p>
  )
}

/**
 * 区块不可用（缺表 / 缺列 / 旧版本）。
 *
 * 显示「当前 OpenCode 版本不提供此数据」+ 原因 + 诊断入口；
 * 绝不显示 0 冒充数据。
 */

import type { ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'

export interface UnavailableProps {
  reason: string
  /** 额外的用户说明（可选）。 */
  children?: ReactNode
  /** 诊断入口；不传则不显示链接。 */
  onDiagnose?: () => void
}

export function Unavailable({ reason, children, onDiagnose }: UnavailableProps) {
  return (
    <div className="flex items-start gap-2.5 rounded-lg border border-dashed border-gray-300 bg-gray-50/60 p-3.5 text-xs leading-6 text-gray-600">
      <AlertTriangle size={15} className="mt-0.5 shrink-0 text-gray-500" aria-hidden="true" />
      <div className="min-w-0">
        <p className="font-medium text-gray-700">当前 OpenCode 版本不提供此数据</p>
        <p className="mt-0.5 [overflow-wrap:anywhere]">原因：{reason}</p>
        {children}
        {onDiagnose && (
          <button
            type="button"
            onClick={onDiagnose}
            className="mt-1 text-brand-600 hover:underline underline-offset-2"
          >
            诊断 →
          </button>
        )}
      </div>
    </div>
  )
}

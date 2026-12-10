/**
 * ROI 页的 IPC 封装（`roi:snapshot` / `roi:sessions` / `roi:doctor`）。
 *
 * 所有调用都经 `@/lib/ipc`，不在组件里直接 `invoke()`；浏览器（无 Tauri）
 * 环境下 `invoke` 会返回失败结果，`invokeSafe` 抛错后由页面展示错误态，
 * 不会让 E2E 预览崩溃。
 */

import { IPC_CHANNELS } from '@shared/ipc-channels'
import type { DoctorReport, RoiScope, RoiSessionPage, RoiSnapshot } from '@shared/types'
import { invokeSafe } from '@/lib/ipc'

/** 时间范围：与后端 `roi_snapshot(range)` 的取值一致。 */
export type RoiRange = '7d' | '30d' | '90d' | 'all'

/** 下钻维度：与后端 `roi_sessions(dimension)` 的取值一致。 */
export type RoiDimension = 'outcome' | 'latency' | 'cost' | 'tool' | 'subagent'

export const ROI_RANGES: readonly RoiRange[] = ['7d', '30d', '90d', 'all']

export const ROI_RANGE_LABEL: Record<RoiRange, string> = {
  '7d': '近 7 天',
  '30d': '近 30 天',
  '90d': '近 90 天',
  all: '全部时间',
}

/** URL / 控件里的 range 解析：非法值回退到默认的近 30 天。 */
export function parseRoiRange(raw: string | null | undefined): RoiRange {
  return raw === '7d' || raw === '90d' || raw === 'all' ? raw : '30d'
}

/** URL / 控件里的 scope 解析：非法值回退到默认的主会话。 */
export function parseRoiScope(raw: string | null | undefined): RoiScope {
  return raw === 'all' ? 'all' : 'root'
}

export interface RoiQuery {
  range: RoiRange
  scope: RoiScope
  /** 跳过后端 TTL 缓存（手动刷新）。 */
  force?: boolean
}

/** 读取 ROI 快照（一次扫描产出全部区块）。 */
export async function fetchRoiSnapshot({ range, scope, force }: RoiQuery): Promise<RoiSnapshot> {
  return invokeSafe<RoiSnapshot>(IPC_CHANNELS.ROI_SNAPSHOT, force ? { range, scope, force: true } : { range, scope })
}

export interface RoiSessionsQuery extends RoiQuery {
  dimension: RoiDimension
  /** 为空表示该维度全部。 */
  value?: string | null
  limit?: number
  offset?: number
}

/** 读取某一维度的下钻会话列表。 */
export async function fetchRoiSessions({
  range,
  scope,
  dimension,
  value,
  limit,
  offset,
}: RoiSessionsQuery): Promise<RoiSessionPage> {
  return invokeSafe<RoiSessionPage>(IPC_CHANNELS.ROI_SESSIONS, {
    range,
    scope,
    dimension,
    value: value ?? null,
    limit,
    offset,
  })
}

/** 读取 Doctor 诊断报告（脱敏 JSON 已由后端投影好）。 */
export async function fetchRoiDoctor({ range, scope }: RoiQuery): Promise<DoctorReport> {
  return invokeSafe<DoctorReport>(IPC_CHANNELS.ROI_DOCTOR, { range, scope })
}

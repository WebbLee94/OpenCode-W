/**
 * ROI 快照的加载、轮询与缓存。
 *
 * 约定：
 * - 慢路径（后端返回 `measurement === 'computing'`）不展示半聚合数字：
 *   保持骨架，每 600ms 轮询一次，最长 30s，完成后整体替换。
 * - 切换时间范围 / 范围口径时先进入 pending（骨架），不闪旧值也不闪空；
 *   请求失败时保留上一次成功结果并给出错误。
 * - 用 generation 丢弃过期响应，避免快速切换时旧请求覆盖新结果。
 * - 模块级缓存按 (range, scope) 记住已完成的快照，切回时不闪骨架；
 *   `refresh()` 强制绕过缓存。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { RoiScope, RoiSnapshot } from '@shared/types'
import { fetchRoiSnapshot, type RoiRange } from './api'

export const POLL_INTERVAL_MS = 600
export const POLL_TIMEOUT_MS = 30_000

export interface UseRoiOptions {
  /** 轮询间隔（测试可缩短）。 */
  pollIntervalMs?: number
  /** 轮询超时（测试可缩短）。 */
  pollTimeoutMs?: number
}

export interface UseRoiResult {
  snapshot: RoiSnapshot | null
  /** 正在加载 / 轮询：UI 显示骨架，不显示旧值。 */
  pending: boolean
  error: string | null
  refresh: () => void
}

interface RoiState {
  key: string
  snapshot: RoiSnapshot | null
  pending: boolean
  error: string | null
}

/**
 * 模块级缓存：key 为 `${range}:${scope}`，只存已完成（ready）的快照。
 *
 * 切换数据库时应用会 `window.location.reload()`，模块状态随之清空，
 * 因此不需要把库身份放进键里。
 */
const snapshotCache = new Map<string, RoiSnapshot>()

/** 清空模块级缓存（测试用）。 */
export function clearRoiSnapshotCache(): void {
  snapshotCache.clear()
}

function cacheKey(range: RoiRange, scope: RoiScope): string {
  return `${range}:${scope}`
}

export function useRoi(
  range: RoiRange,
  scope: RoiScope,
  options: UseRoiOptions = {},
): UseRoiResult {
  const pollIntervalMs = options.pollIntervalMs ?? POLL_INTERVAL_MS
  const pollTimeoutMs = options.pollTimeoutMs ?? POLL_TIMEOUT_MS
  const key = cacheKey(range, scope)

  const [state, setState] = useState<RoiState>(() => {
    const cached = snapshotCache.get(key)
    return { key, snapshot: cached ?? null, pending: !cached, error: null }
  })
  const [nonce, setNonce] = useState(0)

  const generationRef = useRef(0)
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pollStartedAtRef = useRef<number | null>(null)
  const bypassCacheRef = useRef(false)

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current !== null) {
      clearTimeout(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    const generation = ++generationRef.current
    let cancelled = false
    const isCurrent = () => !cancelled && generation === generationRef.current

    clearPollTimer()
    pollStartedAtRef.current = null

    const bypassCache = bypassCacheRef.current
    bypassCacheRef.current = false
    const cached = bypassCache ? undefined : snapshotCache.get(key)
    if (cached) {
      setState({ key, snapshot: cached, pending: false, error: null })
      return () => {
        cancelled = true
      }
    }

    // 先给骨架：保留上一份快照在 state 里（切换失败时要能还原），
    // 但对外只在 pending=false 时暴露它。
    setState((prev) => ({ key, snapshot: prev.snapshot, pending: true, error: null }))

    // 手动刷新时只对第一次请求强制绕过后端缓存；轮询后续请求继续用缓存。
    let forceOnce = bypassCacheRef.current
    bypassCacheRef.current = false

    const poll = async () => {
      try {
        const force = forceOnce
        forceOnce = false
        const data = await fetchRoiSnapshot({ range, scope, force })
        if (!isCurrent()) return
        if (data.measurement === 'ready') {
          snapshotCache.set(key, data)
          pollStartedAtRef.current = null
          setState({ key, snapshot: data, pending: false, error: null })
          return
        }
        // computing：不展示半聚合数字，继续轮询直到 ready 或超时。
        if (pollStartedAtRef.current === null) pollStartedAtRef.current = Date.now()
        if (Date.now() - pollStartedAtRef.current >= pollTimeoutMs) {
          setState((prev) => ({
            key,
            snapshot: prev.snapshot,
            pending: false,
            error: `计算超时：${Math.round(pollTimeoutMs / 1000)} 秒内未完成，请稍后重试`,
          }))
          return
        }
        pollTimerRef.current = setTimeout(() => {
          void poll()
        }, pollIntervalMs)
      } catch (err) {
        if (!isCurrent()) return
        const message = err instanceof Error ? err.message : String(err)
        setState((prev) => ({ key, snapshot: prev.snapshot, pending: false, error: message }))
      }
    }
    void poll()

    return () => {
      cancelled = true
      clearPollTimer()
    }
  }, [key, range, scope, nonce, pollIntervalMs, pollTimeoutMs, clearPollTimer])

  const refresh = useCallback(() => {
    bypassCacheRef.current = true
    snapshotCache.delete(key)
    // 立即进入骨架：不等 effect 跑完再切，避免刷新时旧值闪一帧。
    setState((prev) => ({
      key,
      snapshot: prev.key === key ? prev.snapshot : null,
      pending: true,
      error: null,
    }))
    setNonce((value) => value + 1)
  }, [key])

  // 切换 key 的同一帧里 state 还属于旧 key：不把旧数字当成新范围的结果。
  // 若新 key 已在模块缓存中，直接读缓存，连一帧骨架都不闪。
  const active = state.key === key ? state : null
  const cachedForCurrent = active ? null : snapshotCache.get(key) ?? null
  return {
    snapshot: active ? active.snapshot : cachedForCurrent,
    pending: active ? active.pending : cachedForCurrent == null,
    error: active?.error ?? null,
    refresh,
  }
}

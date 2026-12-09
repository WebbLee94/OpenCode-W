import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  CompatReport,
  SchemaInfoDTO,
  StorageCapabilities,
  StorageOverview,
  StoragePartTypeRow,
  StorageProjectRow,
  StorageSessionPage,
} from '@shared/types'
import { IPC_CHANNELS } from '@shared/ipc-channels'
import { invokeSafe } from '@/lib/ipc'

const POLL_INTERVAL_MS = 1000
const POLL_TIMEOUT_MS = 30_000

export type StorageOverviewStatus =
  | 'loading'
  | 'fast'
  | 'computing'
  | 'exact'
  | 'error'
  | 'empty'

export interface UseStorageOverviewResult {
  overview: StorageOverview | null
  status: StorageOverviewStatus
  error: string | null
  refresh: (force?: boolean) => Promise<void>
  isRefreshing: boolean
  /** 30s 轮询超时后为 true：UI 应停止「更新中…」动画，但保留最后一次数据 */
  pollTimedOut: boolean
}

function isEmptyOverview(data: StorageOverview): boolean {
  return data.totalBytes === 0 && data.fileBytes === 0 && data.categories.length === 0
}

export function useStorageOverview(): UseStorageOverviewResult {
  const [overview, setOverview] = useState<StorageOverview | null>(null)
  const [status, setStatus] = useState<StorageOverviewStatus>('loading')
  const [error, setError] = useState<string | null>(null)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [pollTimedOut, setPollTimedOut] = useState(false)

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pollStartedAtRef = useRef<number | null>(null)
  const mountedRef = useRef(true)
  const inFlightRef = useRef(false)
  const pendingForceRef = useRef(false)
  const hasOverviewRef = useRef(false)

  const clearPoll = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }, [])

  const fetchOverview = useCallback(async (force = false) => {
    if (inFlightRef.current) {
      if (force) {
        pendingForceRef.current = true
        setPollTimedOut(false)
        if (mountedRef.current) setIsRefreshing(true)
      }
      return
    }
    inFlightRef.current = true
    if (force) {
      setPollTimedOut(false)
      setIsRefreshing(true)
    }
    try {
      const data = await invokeSafe<StorageOverview>(IPC_CHANNELS.STORAGE_OVERVIEW, { force })
      if (!mountedRef.current) return
      setOverview(data)
      setError(null)
      hasOverviewRef.current = true

      if (isEmptyOverview(data)) {
        setStatus('empty')
        clearPoll()
        pollStartedAtRef.current = null
        return
      }

      if (data.measurement === 'exact' && !data.refreshing) {
        setStatus('exact')
        clearPoll()
        pollStartedAtRef.current = null
        return
      }

      // fast/computing/refreshing (stale-while-revalidate)
      setStatus(data.refreshing || data.measurement === 'computing' ? 'computing' : 'fast')

      // Start/continue polling until exact+fresh or timeout (30s)
      if (pollStartedAtRef.current === null) {
        pollStartedAtRef.current = Date.now()
      }
      const elapsed = Date.now() - pollStartedAtRef.current
      if (elapsed < POLL_TIMEOUT_MS) {
        setPollTimedOut(false)
        clearPoll()
        pollTimerRef.current = setTimeout(() => {
          void fetchOverview(false)
        }, POLL_INTERVAL_MS)
      } else {
        // Stop polling after 30s; keep showing last state but stop the
        // "更新中…" badge so it does not spin forever. Manual refresh restarts.
        setPollTimedOut(true)
        clearPoll()
        pollStartedAtRef.current = null
      }
    } catch (err) {
      if (!mountedRef.current) return
      const message = err instanceof Error ? err.message : String(err)
      setError(message)
      if (!hasOverviewRef.current) {
        setStatus('error')
      }
      clearPoll()
      pollStartedAtRef.current = null
    } finally {
      inFlightRef.current = false
      const shouldRunPendingForce = pendingForceRef.current && mountedRef.current
      if (shouldRunPendingForce) {
        pendingForceRef.current = false
        // Run queued forced refresh after current request settles.
        void fetchOverview(true)
      } else if (mountedRef.current) {
        setIsRefreshing(false)
      }
    }
  }, [clearPoll])

  useEffect(() => {
    mountedRef.current = true
    void fetchOverview(false)
    return () => {
      mountedRef.current = false
      pendingForceRef.current = false
      clearPoll()
    }
  }, [fetchOverview, clearPoll])

  const refresh = useCallback(async (force = true) => {
    pollStartedAtRef.current = null
    clearPoll()
    await fetchOverview(force)
  }, [fetchOverview, clearPoll])

  return { overview, status, error, refresh, isRefreshing, pollTimedOut }
}

export interface UseStorageProjectsResult {
  projects: StorageProjectRow[]
  loading: boolean
  refreshing: boolean
  error: string | null
  refresh: () => Promise<void>
}

export function useStorageProjects(): UseStorageProjectsResult {
  const [projects, setProjects] = useState<StorageProjectRow[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const hasDataRef = useRef(false)
  const requestIdRef = useRef(0)

  const fetchProjects = useCallback(async () => {
    const requestId = ++requestIdRef.current
    const isRefresh = hasDataRef.current
    if (isRefresh) {
      setRefreshing(true)
    } else {
      setLoading(true)
    }
    try {
      const data = await invokeSafe<StorageProjectRow[]>(IPC_CHANNELS.STORAGE_PROJECTS)
      if (!mountedRef.current || requestId !== requestIdRef.current) return
      setProjects(data ?? [])
      setError(null)
      hasDataRef.current = true
    } catch (err) {
      if (!mountedRef.current || requestId !== requestIdRef.current) return
      setError(err instanceof Error ? err.message : String(err))
      if (!isRefresh) {
        setProjects([])
      }
    } finally {
      if (mountedRef.current && requestId === requestIdRef.current) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    void fetchProjects()
    return () => {
      mountedRef.current = false
      requestIdRef.current += 1
    }
  }, [fetchProjects])

  return { projects, loading, refreshing, error, refresh: fetchProjects }
}

export interface UseStorageSessionsResult {
  page: StorageSessionPage | null
  loading: boolean
  refreshing: boolean
  error: string | null
}

export function useStorageSessions(
  projectId: string | null,
  limit = 50,
  offset = 0,
): UseStorageSessionsResult {
  const [page, setPage] = useState<StorageSessionPage | null>(null)
  const [loading, setLoading] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const hasDataRef = useRef(false)
  const keyRef = useRef<string>('')

  useEffect(() => {
    const key = `${projectId ?? ''}|${limit}|${offset}`
    const keyChanged = keyRef.current !== key
    keyRef.current = key

    if (!projectId) {
      setPage(null)
      setLoading(false)
      setRefreshing(false)
      setError(null)
      hasDataRef.current = false
      return
    }

    let cancelled = false
    const isRefresh = hasDataRef.current && !keyChanged
    if (isRefresh) {
      setRefreshing(true)
    } else {
      setLoading(true)
      if (keyChanged) {
        // different query context: do not show stale rows from previous project/page
        setPage(null)
        hasDataRef.current = false
      }
    }
    setError(null)

    void (async () => {
      try {
        const data = await invokeSafe<StorageSessionPage>(IPC_CHANNELS.STORAGE_SESSIONS, {
          projectId,
          limit,
          offset,
        })
        if (cancelled) return
        setPage(data ?? { rows: [], total: 0 })
        setError(null)
        hasDataRef.current = true
      } catch (err) {
        if (cancelled) return
        setError(err instanceof Error ? err.message : String(err))
        if (!hasDataRef.current) {
          setPage(null)
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    })()
    return () => { cancelled = true }
  }, [projectId, limit, offset])

  return { page, loading, refreshing, error }
}

export interface UseStoragePartTypesResult {
  rows: StoragePartTypeRow[]
  loading: boolean
  refreshing: boolean
  error: string | null
}

export function useStoragePartTypes(sessionId: string | null, enabled = true): UseStoragePartTypesResult {
  const [rows, setRows] = useState<StoragePartTypeRow[]>([])
  const [loading, setLoading] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const hasDataRef = useRef(false)
  const keyRef = useRef<string>('')

  useEffect(() => {
    const key = `${sessionId ?? ''}|${enabled ? '1' : '0'}`
    const keyChanged = keyRef.current !== key
    keyRef.current = key

    if (!sessionId || !enabled) {
      setRows([])
      setLoading(false)
      setRefreshing(false)
      setError(null)
      hasDataRef.current = false
      return
    }

    let cancelled = false
    const isRefresh = hasDataRef.current && !keyChanged
    if (isRefresh) {
      setRefreshing(true)
    } else {
      setLoading(true)
      if (keyChanged) {
        setRows([])
        hasDataRef.current = false
      }
    }
    setError(null)

    void (async () => {
      try {
        const data = await invokeSafe<StoragePartTypeRow[]>(IPC_CHANNELS.STORAGE_PART_TYPES, { sessionId })
        if (cancelled) return
        setRows(data ?? [])
        setError(null)
        hasDataRef.current = true
      } catch (err) {
        if (cancelled) return
        setError(err instanceof Error ? err.message : String(err))
        if (!hasDataRef.current) {
          setRows([])
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    })()
    return () => { cancelled = true }
  }, [sessionId, enabled])

  return { rows, loading, refreshing, error }
}

export interface UseStorageCapabilitiesResult {
  capabilities: StorageCapabilities | null
  loading: boolean
}

export function useStorageCapabilities(enabled = true): UseStorageCapabilitiesResult {
  const [capabilities, setCapabilities] = useState<StorageCapabilities | null>(null)
  const [loading, setLoading] = useState(enabled)

  useEffect(() => {
    if (!enabled) {
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    void (async () => {
      try {
        const data = await invokeSafe<StorageCapabilities>(IPC_CHANNELS.STORAGE_CAPABILITIES)
        if (!cancelled) setCapabilities(data ?? null)
      } catch {
        if (!cancelled) setCapabilities(null)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [enabled])

  return { capabilities, loading }
}

export interface UseDatabaseInfoResult {
  info: SchemaInfoDTO | null
  loading: boolean
}

export function useDatabaseInfo(): UseDatabaseInfoResult {
  const [info, setInfo] = useState<SchemaInfoDTO | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const data = await invokeSafe<SchemaInfoDTO>(IPC_CHANNELS.DATABASE_INFO)
        if (!cancelled) setInfo(data ?? null)
      } catch {
        if (!cancelled) setInfo(null)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [])

  return { info, loading }
}

export interface UseCompatReportResult {
  report: CompatReport | null
  loading: boolean
}

export function useCompatReport(): UseCompatReportResult {
  const [report, setReport] = useState<CompatReport | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const data = await invokeSafe<CompatReport>(IPC_CHANNELS.DATABASE_COMPAT_REPORT)
        if (!cancelled) setReport(data ?? null)
      } catch {
        if (!cancelled) setReport(null)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [])

  return { report, loading }
}

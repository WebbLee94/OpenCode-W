import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import StoragePage from './StoragePage'
import { IPC_CHANNELS } from '@shared/ipc-channels'
import { useStorageProjects } from './useStorage'

const { invokeSafe } = vi.hoisted(() => ({
  invokeSafe: vi.fn(),
}))

vi.mock('@/lib/ipc', () => ({
  invokeSafe,
  isTauri: () => true,
}))

vi.mock('@tauri-apps/api/path', () => ({
  homeDir: () => Promise.resolve('/Users/tester'),
}))

const GB = 1024 ** 3
const MB = 1024 ** 2

const baseOverview = {
  fileBytes: 10 * GB,
  walBytes: 0,
  totalBytes: 10 * GB,
  freelistBytes: 0,
  pageBytes: 10 * GB,
  measurement: 'exact' as const,
  computedAt: 0,
  partial: false,
  categories: [
    { key: 'messages', label: '消息', bytes: 2 * GB, sharePercent: 20, available: true, detail: null },
    { key: 'content_blocks', label: '内容块', bytes: 1 * GB, sharePercent: 10, available: true, detail: null },
  ],
}

const baseCapabilities = {
  mode: 'v2',
  hasEvent: false,
  hasSessionPart: true,
  hasTodo: false,
  hasProject: true,
  hasFts: false,
  hasBlob: false,
}

function setupInvoke(options?: {
  projects?: unknown[]
  sessions?: unknown | ((params: Record<string, unknown> | undefined) => unknown)
  partTypes?: unknown[]
  capabilities?: unknown
}) {
  invokeSafe.mockImplementation(async (channel: string, params?: unknown) => {
    switch (channel) {
      case IPC_CHANNELS.STORAGE_OVERVIEW:
        return baseOverview
      case IPC_CHANNELS.STORAGE_CAPABILITIES:
        return options?.capabilities ?? baseCapabilities
      case IPC_CHANNELS.STORAGE_PROJECTS:
        return options?.projects ?? []
      case IPC_CHANNELS.STORAGE_SESSIONS:
        if (typeof options?.sessions === 'function') return options.sessions(params)
        return options?.sessions ?? { rows: [], total: 0 }
      case IPC_CHANNELS.STORAGE_PART_TYPES:
        return options?.partTypes ?? []
      default:
        return null
    }
  })
}

beforeEach(() => {
  invokeSafe.mockReset()
})

afterEach(() => {
  cleanup()
})

describe('StoragePage', () => {
  it('renders project paths with ~ instead of the raw home prefix', async () => {
    setupInvoke({
      projects: [
        {
          projectId: 'p1',
          projectName: '/Users/tester/dev/demo',
          sessionCount: 1,
          messageBytes: 1024,
          partBytes: 0,
          archiveBytes: 0,
          totalBytes: 1024,
          drillable: true,
        },
      ],
    })

    render(
      <MemoryRouter>
        <StoragePage />
      </MemoryRouter>,
    )

    expect(await screen.findByText('~/dev/demo')).toBeTruthy()
    expect(screen.queryByText('/Users/tester/dev/demo')).toBeNull()
    // aria-label 同样脱敏
    expect(screen.getByRole('button', { name: '查看项目 ~/dev/demo' })).toBeTruthy()
  })

  it('renders reclaim and archive columns with a cleanup wizard entry, without session selection', async () => {
    setupInvoke({
      projects: [
        {
          projectId: 'p1',
          projectName: '示例项目 A',
          sessionCount: 3,
          messageBytes: 1.7 * GB,
          partBytes: 0.1 * GB,
          archiveBytes: 420 * MB,
          totalBytes: 2.22 * GB,
          drillable: true,
        },
      ],
      sessions: {
        rows: [
          {
            sessionId: 's1',
            title: '会话 1',
            projectId: 'p1',
            messageCount: 12,
            messageBytes: 1.2 * GB,
            partBytes: 0.1 * GB,
            reclaimableBytes: 1.3 * GB,
            archiveBytes: 420 * MB,
            lastActive: Date.now(),
          },
          {
            sessionId: 's2',
            title: '会话 2',
            projectId: 'p1',
            messageCount: 8,
            messageBytes: 0.5 * GB,
            partBytes: 0,
            reclaimableBytes: 0.5 * GB,
            archiveBytes: 0,
            lastActive: Date.now(),
          },
        ],
        total: 2,
      },
    })

    render(
      <MemoryRouter>
        <StoragePage />
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByRole('button', { name: '查看项目 示例项目 A' }))
    expect(await screen.findByText('会话 1')).toBeTruthy()

    // 每行的可回收 / 历史归档列仍然存在
    expect(screen.getByText('可回收')).toBeTruthy()
    expect(screen.getByText('历史归档')).toBeTruthy()
    expect(screen.getByText('约 1.3 GB')).toBeTruthy()
    expect(screen.getByText('约 420.0 MB')).toBeTruthy()

    // 多选已移除：没有 checkbox、没有选择 aria-label、没有底部汇总
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
    expect(screen.queryByLabelText(/^选择 /)).toBeNull()
    expect(screen.queryByText(/已选/)).toBeNull()
    expect(screen.queryByText(/预计回收/)).toBeNull()

    // 清理入口与说明
    const cleanupLink = screen.getByRole('link', { name: '去清理向导' })
    expect(cleanupLink.getAttribute('href')).toBe('/cleanup')
    expect(screen.getByText(/在清理向导中选择要删除的会话/)).toBeTruthy()
  })

  it('does not drill into non-drillable project rows', async () => {
    setupInvoke({
      projects: [
        {
          projectId: '__orphan__',
          projectName: '未归属会话',
          sessionCount: 2,
          messageBytes: 100 * MB,
          partBytes: 10 * MB,
          archiveBytes: 0,
          totalBytes: 110 * MB,
          drillable: false,
        },
      ],
    })

    render(
      <MemoryRouter>
        <StoragePage />
      </MemoryRouter>,
    )

    expect(await screen.findByText('未归属会话')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '查看项目 未归属会话' })).toBeNull()
    expect(screen.getByText('不可下钻')).toBeTruthy()

    // Clicking the row should not trigger session fetch
    fireEvent.click(screen.getByText('未归属会话'))
    const sessionCalls = invokeSafe.mock.calls.filter((c: unknown[]) => c[0] === IPC_CHANNELS.STORAGE_SESSIONS)
    expect(sessionCalls.length).toBe(0)
  })

  it('paginates sessions and requests next offset', async () => {
    const makeRows = (offset: number) =>
      Array.from({ length: 50 }, (_, i) => {
        const n = offset + i + 1
        return {
          sessionId: `s${n}`,
          title: `会话 ${n}`,
          projectId: 'p1',
          messageCount: 1,
          messageBytes: 1024,
          partBytes: 0,
          reclaimableBytes: 1024,
          archiveBytes: 0,
          lastActive: Date.now(),
        }
      })

    setupInvoke({
      projects: [
        {
          projectId: 'p1',
          projectName: '示例项目 A',
          sessionCount: 120,
          messageBytes: 1024,
          partBytes: 0,
          archiveBytes: 0,
          totalBytes: 1024,
          drillable: true,
        },
      ],
      sessions: (params: Record<string, unknown> | undefined) => {
        const offset = typeof params?.offset === 'number' ? params.offset : 0
        return { rows: makeRows(offset), total: 120 }
      },
    })

    render(
      <MemoryRouter>
        <StoragePage />
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByRole('button', { name: '查看项目 示例项目 A' }))
    expect(await screen.findByText('第 1–50 条 / 共 120 条')).toBeTruthy()
    expect(screen.getByText('会话 1')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '下一页' }))

    expect(await screen.findByText('第 51–100 条 / 共 120 条')).toBeTruthy()
    expect(screen.getByText('会话 51')).toBeTruthy()

    const sessionCalls = invokeSafe.mock.calls.filter((c: unknown[]) => c[0] === IPC_CHANNELS.STORAGE_SESSIONS)
    expect(
      sessionCalls.some((c: unknown[]) => {
        const p = c[1] as { offset?: number; projectId?: string } | undefined
        return p?.offset === 50 && p?.projectId === 'p1'
      }),
    ).toBe(true)
  })

  it('does not render compatibility section on storage page', async () => {
    setupInvoke({ projects: [] })

    render(
      <MemoryRouter>
        <StoragePage />
      </MemoryRouter>,
    )

    await screen.findByText('总览')
    expect(screen.queryByText('兼容性诊断')).toBeNull()
    expect(screen.queryByRole('button', { name: /兼容性/ })).toBeNull()

    const capCalls = invokeSafe.mock.calls.filter((c: unknown[]) => c[0] === IPC_CHANNELS.STORAGE_CAPABILITIES)
    expect(capCalls.length).toBe(1)
  })

  it('does not fetch part types for v1 and shows legacy notice', async () => {
    setupInvoke({
      capabilities: {
        mode: 'v1',
        hasEvent: false,
        hasSessionPart: false,
        hasTodo: false,
        hasProject: true,
        hasFts: false,
        hasBlob: false,
      },
      projects: [
        {
          projectId: 'p1',
          projectName: '示例项目 A',
          sessionCount: 1,
          messageBytes: 1024,
          partBytes: 0,
          archiveBytes: 0,
          totalBytes: 1024,
          drillable: true,
        },
      ],
      sessions: {
        rows: [
          {
            sessionId: 's1',
            title: '会话 1',
            projectId: 'p1',
            messageCount: 1,
            messageBytes: 1024,
            partBytes: 0,
            reclaimableBytes: 1024,
            archiveBytes: 0,
            lastActive: Date.now(),
          },
        ],
        total: 1,
      },
    })

    render(
      <MemoryRouter>
        <StoragePage />
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByRole('button', { name: '查看项目 示例项目 A' }))
    fireEvent.click(await screen.findByRole('button', { name: '会话 1' }))

    expect(await screen.findByText('旧版口径不提供')).toBeTruthy()
    const partTypeCalls = invokeSafe.mock.calls.filter((c: unknown[]) => c[0] === IPC_CHANNELS.STORAGE_PART_TYPES)
    expect(partTypeCalls.length).toBe(0)
  })

  it('keeps overview visible while projects load slowly and shows project skeleton until data arrives', async () => {
    let resolveProjects!: (value: unknown) => void
    const projectsPromise = new Promise((resolve) => { resolveProjects = resolve })

    invokeSafe.mockImplementation(async (channel: string) => {
      switch (channel) {
        case IPC_CHANNELS.STORAGE_OVERVIEW:
          return baseOverview
        case IPC_CHANNELS.STORAGE_CAPABILITIES:
          return baseCapabilities
        case IPC_CHANNELS.STORAGE_PROJECTS:
          return projectsPromise
        case IPC_CHANNELS.STORAGE_SESSIONS:
          return { rows: [], total: 0 }
        case IPC_CHANNELS.STORAGE_PART_TYPES:
          return []
        default:
          return null
      }
    })

    const { container } = render(
      <MemoryRouter>
        <StoragePage />
      </MemoryRouter>,
    )

    // Overview renders first (its own request resolved)
    expect(await screen.findByText('总览')).toBeTruthy()
    // Projects still loading: skeleton shown, table not yet rendered
    expect(container.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0)
    expect(screen.queryByText('按项目查看')).toBeNull()

    resolveProjects([
      {
        projectId: 'p1',
        projectName: '示例项目 A',
        sessionCount: 1,
        messageBytes: 1024,
        partBytes: 0,
        archiveBytes: 0,
        totalBytes: 1024,
        drillable: true,
      },
    ])

    expect(await screen.findByText('按项目查看')).toBeTruthy()
    expect(screen.getByText('示例项目 A')).toBeTruthy()
    expect(screen.getByText('总览')).toBeTruthy()
  })

  it('keeps old project rows visible while refreshing then updates', async () => {
    let resolveRefresh!: (value: unknown) => void

    function Harness() {
      const { projects, loading, refreshing, refresh, error } = useStorageProjects()
      return (
        <div>
          <button onClick={() => void refresh()}>refresh</button>
          <div data-testid="loading">{String(loading)}</div>
          <div data-testid="refreshing">{String(refreshing)}</div>
          <div data-testid="error">{error ?? ''}</div>
          <ul>
            {projects.map((p) => (
              <li key={p.projectName}>{p.projectName}</li>
            ))}
          </ul>
        </div>
      )
    }

    invokeSafe.mockImplementation(async (channel: string) => {
      if (channel === IPC_CHANNELS.STORAGE_PROJECTS) {
        return [
          {
            projectId: 'p1',
            projectName: '旧项目',
            sessionCount: 1,
            messageBytes: 1,
            partBytes: 0,
            archiveBytes: 0,
            totalBytes: 1,
            drillable: true,
          },
        ]
      }
      return null
    })

    render(<Harness />)

    expect(await screen.findByText('旧项目')).toBeTruthy()
    expect(screen.getByTestId('loading').textContent).toBe('false')

    // next fetch hangs (refresh in flight)
    invokeSafe.mockImplementation((channel: string) => {
      if (channel === IPC_CHANNELS.STORAGE_PROJECTS) {
        return new Promise((resolve) => { resolveRefresh = resolve })
      }
      return Promise.resolve(null)
    })

    fireEvent.click(screen.getByText('refresh'))

    await waitFor(() => {
      expect(screen.getByTestId('refreshing').textContent).toBe('true')
    })
    // old rows still visible during refresh
    expect(screen.getByText('旧项目')).toBeTruthy()
    expect(screen.getByTestId('loading').textContent).toBe('false')

    await act(async () => {
      resolveRefresh([
        {
          projectId: 'p2',
          projectName: '新项目',
          sessionCount: 2,
          messageBytes: 2,
          partBytes: 0,
          archiveBytes: 0,
          totalBytes: 2,
          drillable: true,
        },
      ])
    })

    expect(await screen.findByText('新项目')).toBeTruthy()
    expect(screen.queryByText('旧项目')).toBeNull()
    expect(screen.getByTestId('refreshing').textContent).toBe('false')
  })

  it('ignores stale project responses when refreshes overlap out of order', async () => {
    let resolveFirst!: (value: unknown) => void
    let resolveSecond!: (value: unknown) => void
    let callCount = 0

    function Harness() {
      const { projects, loading, refreshing, refresh } = useStorageProjects()
      return (
        <div>
          <button onClick={() => void refresh()}>refresh</button>
          <div data-testid="loading">{String(loading)}</div>
          <div data-testid="refreshing">{String(refreshing)}</div>
          <ul>{projects.map((p) => <li key={p.projectName}>{p.projectName}</li>)}</ul>
        </div>
      )
    }

    invokeSafe.mockImplementation((channel: string) => {
      if (channel !== IPC_CHANNELS.STORAGE_PROJECTS) return Promise.resolve(null)
      callCount += 1
      if (callCount === 1) return new Promise((resolve) => { resolveFirst = resolve })
      if (callCount === 2) return new Promise((resolve) => { resolveSecond = resolve })
      return Promise.resolve([])
    })

    render(<Harness />)
    expect(screen.getByTestId('loading').textContent).toBe('true')

    // start second request while first is in flight
    fireEvent.click(screen.getByText('refresh'))
    expect(callCount).toBe(2)

    // resolve newer request first
    await act(async () => {
      resolveSecond([
        { projectId: 'p2', projectName: '新结果', sessionCount: 1, messageBytes: 1, partBytes: 0, archiveBytes: 0, totalBytes: 1, drillable: true },
      ])
    })
    expect(await screen.findByText('新结果')).toBeTruthy()
    expect(screen.getByTestId('refreshing').textContent).toBe('false')

    // resolve stale first request later - must be ignored
    await act(async () => {
      resolveFirst([
        { projectId: 'p1', projectName: '旧结果', sessionCount: 1, messageBytes: 1, partBytes: 0, archiveBytes: 0, totalBytes: 1, drillable: true },
      ])
    })
    expect(screen.getByText('新结果')).toBeTruthy()
    expect(screen.queryByText('旧结果')).toBeNull()
    expect(screen.getByTestId('refreshing').textContent).toBe('false')
  })

  it('clears old session rows and shows loading when switching project context', async () => {
    let resolveProjectB!: (value: unknown) => void

    const projects = [
      { projectId: 'p1', projectName: '项目A', sessionCount: 1, messageBytes: 1, partBytes: 0, archiveBytes: 0, totalBytes: 1, drillable: true },
      { projectId: 'p2', projectName: '项目B', sessionCount: 1, messageBytes: 1, partBytes: 0, archiveBytes: 0, totalBytes: 1, drillable: true },
    ]

    invokeSafe.mockImplementation(async (channel: string, params?: unknown) => {
      switch (channel) {
        case IPC_CHANNELS.STORAGE_OVERVIEW:
          return baseOverview
        case IPC_CHANNELS.STORAGE_CAPABILITIES:
          return baseCapabilities
        case IPC_CHANNELS.STORAGE_PROJECTS:
          return projects
        case IPC_CHANNELS.STORAGE_SESSIONS: {
          const p = params as { projectId?: string }
          if (p?.projectId === 'p1') {
            return { rows: [{ sessionId: 's-a', title: '会话A', projectId: 'p1', messageCount: 1, messageBytes: 1, partBytes: 0, reclaimableBytes: 1, archiveBytes: 0, lastActive: Date.now() }], total: 1 }
          }
          if (p?.projectId === 'p2') {
            return new Promise((resolve) => { resolveProjectB = resolve })
          }
          return { rows: [], total: 0 }
        }
        case IPC_CHANNELS.STORAGE_PART_TYPES:
          return []
        default:
          return null
      }
    })

    const { container } = render(
      <MemoryRouter>
        <StoragePage />
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByRole('button', { name: '查看项目 项目A' }))
    expect(await screen.findByText('会话A')).toBeTruthy()

    // go back and open project B (delayed)
    fireEvent.click(screen.getByRole('button', { name: '存储归因' }))
    fireEvent.click(await screen.findByRole('button', { name: '查看项目 项目B' }))

    // old project A rows must not be visible; loading skeleton should show
    await waitFor(() => {
      expect(screen.queryByText('会话A')).toBeNull()
    })
    expect(container.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0)
    expect(screen.queryByText('会话B')).toBeNull()

    await act(async () => {
      resolveProjectB({
        rows: [{ sessionId: 's-b', title: '会话B', projectId: 'p2', messageCount: 1, messageBytes: 1, partBytes: 0, reclaimableBytes: 1, archiveBytes: 0, lastActive: Date.now() }],
        total: 1,
      })
    })

    expect(await screen.findByText('会话B')).toBeTruthy()
    expect(screen.queryByText('会话A')).toBeNull()
  })

  it('keeps old rows and shows inline error when refresh fails', async () => {
    let rejectRefresh!: (reason?: unknown) => void

    function Harness() {
      const { projects, loading, refreshing, error, refresh } = useStorageProjects()
      return (
        <div>
          <button onClick={() => void refresh()}>refresh</button>
          <div data-testid="loading">{String(loading)}</div>
          <div data-testid="refreshing">{String(refreshing)}</div>
          {loading ? <div>loading-skeleton</div> : null}
          {error && projects.length === 0 ? <div>error-block:{error}</div> : null}
          {error && projects.length > 0 ? <div>inline-error:{error}</div> : null}
          <ul>{projects.map((p) => <li key={p.projectName}>{p.projectName}</li>)}</ul>
        </div>
      )
    }

    let callCount = 0
    invokeSafe.mockImplementation((channel: string) => {
      if (channel !== IPC_CHANNELS.STORAGE_PROJECTS) return Promise.resolve(null)
      callCount += 1
      if (callCount === 1) {
        return Promise.resolve([
          { projectId: 'p1', projectName: '旧项目', sessionCount: 1, messageBytes: 1, partBytes: 0, archiveBytes: 0, totalBytes: 1, drillable: true },
        ])
      }
      return new Promise((_, reject) => { rejectRefresh = reject })
    })

    render(<Harness />)
    expect(await screen.findByText('旧项目')).toBeTruthy()

    fireEvent.click(screen.getByText('refresh'))
    await waitFor(() => {
      expect(screen.getByTestId('refreshing').textContent).toBe('true')
    })
    expect(screen.getByText('旧项目')).toBeTruthy()
    expect(screen.queryByText('loading-skeleton')).toBeNull()

    await act(async () => {
      rejectRefresh(new Error('网络失败'))
    })

    expect(await screen.findByText('inline-error:网络失败')).toBeTruthy()
    expect(screen.getByText('旧项目')).toBeTruthy()
    expect(screen.queryByText(/error-block/)).toBeNull()
    expect(screen.queryByText('loading-skeleton')).toBeNull()
  })
})

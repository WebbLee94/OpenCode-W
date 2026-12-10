/**
 * 会话列表的子代理过滤芯片：
 * - 默认「全部」，且请求**显式**带 `parentFilter: 'all'`（后端缺省是仅主会话）；
 * - 切「仅主会话」后请求参数为 `root`；
 * - 与 ROI 页的范围开关互不同步：存储键分别是 `sessions.parentFilter` / `roi.scope`；
 * - 列表行按 `parentId` 标注「主会话 / 子代理」。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import type { SessionDTO, SessionFilter, SchemaInfoDTO } from '@shared/types'
import { IPC_CHANNELS } from '@shared/ipc-channels'
import Sessions from '../Sessions'
import { DataSourceContext, type DataSourceState } from '@/features/datasource/DataSourceContext'
import { ToastProvider } from '@/components/ToastProvider'
import type { SchemaUiState } from '@/features/datasource/useSchemaInfo'

const { invokeSafe } = vi.hoisted(() => ({ invokeSafe: vi.fn() }))

vi.mock('@/lib/ipc', () => ({
  invokeSafe,
  isTauri: () => true,
  openExternal: vi.fn(),
}))

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(),
}))

vi.mock('recharts', () => ({
  PieChart: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Pie: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Cell: () => null,
  Tooltip: () => null,
  ResponsiveContainer: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  BarChart: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Bar: () => null,
  XAxis: () => null,
  YAxis: () => null,
}))

function info(overrides: Partial<SchemaInfoDTO> = {}): SchemaInfoDTO {
  return {
    mode: 'v2',
    migrationPhase: 'completed',
    hasLegacyTables: false,
    v2SessionCount: 3,
    unsupportedReason: null,
    ...overrides,
  }
}

function renderSessions() {
  const schema: SchemaUiState = { kind: 'ready', info: info() }
  const value: DataSourceState = {
    connected: true,
    dbPath: '/tmp/opencode.db',
    dbSize: 1024,
    schema,
    schemaRefreshing: false,
    schemaRefreshError: null,
    refreshSchema: vi.fn().mockResolvedValue(undefined),
  }
  return render(
    <MemoryRouter initialEntries={['/sessions']}>
      <ToastProvider>
        <DataSourceContext.Provider value={value}>
          <Sessions />
        </DataSourceContext.Provider>
      </ToastProvider>
    </MemoryRouter>,
  )
}

function session(overrides: Partial<SessionDTO> = {}): SessionDTO {
  return {
    id: 'ses_root',
    title: '示例会话',
    msg_count: 1,
    total_tokens: 10,
    data_size: 100,
    tokens_input: 5,
    tokens_output: 5,
    tokens_reasoning: 0,
    tokens_cache_read: 0,
    tokens_cache_write: 0,
    time_created: Date.UTC(2026, 11, 9, 6),
    time_updated: Date.UTC(2026, 11, 9, 6),
    ...overrides,
  }
}

/** 最近一次会话列表请求的过滤参数。 */
function lastFilter(): SessionFilter {
  const calls = invokeSafe.mock.calls.filter(([channel]) => channel === IPC_CHANNELS.SESSIONS_LIST)
  return (calls[calls.length - 1]?.[1] ?? {}) as SessionFilter
}

function listRows(): SessionDTO[] {
  return [session()]
}

beforeEach(() => {
  localStorage.clear()
  invokeSafe.mockReset()
  invokeSafe.mockImplementation((channel: string) => {
    if (channel === IPC_CHANNELS.SESSIONS_LIST) {
      return Promise.resolve({ data: listRows(), total: 1, page: 1, pageSize: 10 })
    }
    return Promise.resolve([])
  })
})

afterEach(() => {
  cleanup()
})

describe('Sessions 子代理过滤芯片', () => {
  it('defaults to 全部 and explicitly sends parentFilter=all', async () => {
    renderSessions()

    const chip = await screen.findByRole('button', { name: '全部' })
    expect(chip.getAttribute('aria-pressed')).toBe('true')
    await waitFor(() => expect(lastFilter().parentFilter).toBe('all'))
  })

  it('sends parentFilter=root after switching to 仅主会话', async () => {
    renderSessions()
    await waitFor(() => expect(lastFilter().parentFilter).toBe('all'))

    fireEvent.click(screen.getByRole('button', { name: '仅主会话' }))

    await waitFor(() => expect(lastFilter().parentFilter).toBe('root'))
    expect(screen.getByRole('button', { name: '仅主会话' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: '全部' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('sends parentFilter=children for 仅子代理', async () => {
    renderSessions()
    await waitFor(() => expect(lastFilter().parentFilter).toBe('all'))

    fireEvent.click(screen.getByRole('button', { name: '仅子代理' }))

    await waitFor(() => expect(lastFilter().parentFilter).toBe('children'))
  })

  it('keeps its saved choice under sessions.parentFilter and ignores roi.scope', async () => {
    localStorage.setItem('roi.scope', 'all')
    renderSessions()

    // ROI 页存的是「仅子代理」，会话列表仍默认「全部」。
    expect((await screen.findByRole('button', { name: '全部' })).getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: '仅主会话' }))

    expect(localStorage.getItem('sessions.parentFilter')).toBe('root')
    expect(localStorage.getItem('roi.scope')).toBe('all')
  })

  it('restores its own saved choice on mount', async () => {
    localStorage.setItem('sessions.parentFilter', 'children')
    localStorage.setItem('roi.scope', 'root')
    renderSessions()

    expect((await screen.findByRole('button', { name: '仅子代理' })).getAttribute('aria-pressed')).toBe('true')
    await waitFor(() => expect(lastFilter().parentFilter).toBe('children'))
  })

  it('labels rows 主会话 / 子代理 from parentId', async () => {
    invokeSafe.mockImplementation((channel: string) => {
      if (channel === IPC_CHANNELS.SESSIONS_LIST) {
        return Promise.resolve({
          data: [
            session({ id: 'ses_root', title: '根会话' }),
            session({ id: 'ses_child', title: '任务子会话', parentId: 'ses_root' }),
          ],
          total: 2,
          page: 1,
          pageSize: 10,
        })
      }
      return Promise.resolve([])
    })
    renderSessions()

    const rootRow = (await screen.findByText('根会话')).closest('tr')
    const childRow = screen.getByText('任务子会话').closest('tr')
    expect(rootRow?.textContent).toContain('主会话')
    expect(rootRow?.textContent).not.toContain('子代理')
    expect(childRow?.textContent).toContain('子代理')
  })

  it('shows the hint that the ROI switch is remembered independently', async () => {
    renderSessions()

    expect(
      await screen.findByText('只影响本列表；ROI 页的范围开关独立记忆。'),
    ).toBeTruthy()
  })
})

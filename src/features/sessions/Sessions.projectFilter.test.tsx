/**
 * Sessions 项目筛选的 Windows 路径回归：
 * 排序、当前项目标签、下拉项都必须走 pathBasename（识别 `\`），
 * 不能再用 split('/')。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import Sessions from './Sessions'
import { DataSourceContext, type DataSourceState } from '@/features/datasource/DataSourceContext'
import { ToastProvider } from '@/components/ToastProvider'
import { IPC_CHANNELS } from '@shared/ipc-channels'
import type { SchemaInfoDTO } from '@shared/types'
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

afterEach(() => {
  cleanup()
  invokeSafe.mockReset()
})

function info(overrides: Partial<SchemaInfoDTO> = {}): SchemaInfoDTO {
  return {
    mode: 'v1',
    migrationPhase: 'none',
    hasLegacyTables: false,
    v2SessionCount: 0,
    unsupportedReason: null,
    ...overrides,
  }
}

const READY: SchemaUiState = { kind: 'ready', info: info({ mode: 'v1' }) }

function renderSessions() {
  const value: DataSourceState = {
    connected: true,
    dbPath: '/tmp/opencode.db',
    dbSize: 1024,
    schema: READY,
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

describe('Sessions 项目筛选的 Windows 路径', () => {
  beforeEach(() => {
    invokeSafe.mockImplementation((channel: string) => {
      if (channel === IPC_CHANNELS.SESSIONS_LIST) {
        return Promise.resolve({ data: [], total: 0, page: 1, pageSize: 10 })
      }
      if (channel === IPC_CHANNELS.SESSIONS_PROJECTS) {
        // 原始路径排序会得到 zeta 在前；按 basename 应为 alpha 在前
        return Promise.resolve(['C:\\aaa\\zeta', 'C:\\zzz\\alpha'])
      }
      return Promise.resolve([])
    })
  })

  it('按 basename 排序并只显示最后一段，选中后标签也是 basename', async () => {
    renderSessions()

    const trigger = await screen.findByRole('button', { name: '全部项目' })
    fireEvent.click(trigger)

    const items = await screen.findAllByRole('listitem')
    expect(items.map((item) => item.textContent)).toEqual(['全部项目', 'alpha', 'zeta'])
    expect(screen.queryByText('C:\\aaa\\zeta')).toBeNull()
    expect(screen.queryByText('C:\\zzz\\alpha')).toBeNull()

    fireEvent.click(screen.getByText('alpha'))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'alpha' })).toBeTruthy()
    })
  })
})

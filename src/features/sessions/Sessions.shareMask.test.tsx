/**
 * Sessions 分享信息 secret 脱敏单测 —— v1.4 遗留交付：
 *   - maskSecret 纯函数：空 / 短 / 长 三分支
 *   - 组件交互：默认脱敏 → 点击「显示」出明文 → 点击「隐藏」再脱敏
 *   - 边界：secret 为空时不渲染 secret 行
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import Sessions from './Sessions'
import { maskSecret } from './shareMask'
import { DataSourceContext, type DataSourceState } from '@/features/datasource/DataSourceContext'
import { ToastProvider } from '@/components/ToastProvider'
import { IPC_CHANNELS } from '@shared/ipc-channels'
import type { SchemaInfoDTO, SessionDetailDTO, SessionShareDTO } from '@shared/types'
import type { SchemaUiState } from '@/features/datasource/useSchemaInfo'

const { invokeSafe, openExternal } = vi.hoisted(() => ({
  invokeSafe: vi.fn(),
  openExternal: vi.fn(),
}))

vi.mock('@/lib/ipc', () => ({
  invokeSafe,
  isTauri: () => true,
  openExternal,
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
  openExternal.mockReset()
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

const SESSION = {
  id: 's1',
  title: '分享脱敏测试会话',
  directory: '/tmp',
  msg_count: 3,
  total_tokens: 100,
  data_size: 2048,
  tokens_input: 10,
  tokens_output: 20,
  tokens_reasoning: 0,
  tokens_cache_read: 0,
  tokens_cache_write: 0,
  time_created: 1_700_000_000_000,
  time_updated: 1_700_000_000_000,
  childCount: 0,
}

const DETAIL: SessionDetailDTO = {
  ...SESSION,
  tokenStats: {
    inputTokens: 10,
    outputTokens: 20,
    reasoningTokens: 0,
    cacheRead: 0,
    cacheWrite: 0,
    estimatedCost: 0,
    cacheHitRate: 0,
  },
  toolRanking: [],
  skillRanking: [],
}

const SECRET = 'abcdefghijkl' // 长度 12，脱敏后 abcd••••ijkl
const MASKED = 'abcd••••ijkl'

const SHARE: SessionShareDTO = {
  session_id: 's1',
  id: 'share-1',
  secret: SECRET,
  url: 'https://example.com/share/abc',
  time_created: 1_700_000_000_000,
}

const V1: SchemaUiState = { kind: 'ready', info: info({ mode: 'v1' }) }

function renderSessions() {
  const value: DataSourceState = {
    connected: true,
    dbPath: '/tmp/opencode.db',
    dbSize: 1024,
    schema: V1,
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

function mockIpc(share: SessionShareDTO) {
  invokeSafe.mockImplementation((channel: string) => {
    if (channel === IPC_CHANNELS.SESSIONS_LIST) {
      return Promise.resolve({ data: [SESSION], total: 1, page: 1, pageSize: 10 })
    }
    if (channel === IPC_CHANNELS.SESSIONS_DETAIL) return Promise.resolve(DETAIL)
    if (channel === IPC_CHANNELS.SESSION_SHARE_GET) return Promise.resolve(share)
    return Promise.resolve([])
  })
}

async function openDetail() {
  const title = await waitFor(() => screen.getByText(SESSION.title))
  fireEvent.click(title)
  await waitFor(() => expect(screen.getByText('🔗 分享信息')).toBeTruthy())
}

describe('maskSecret 纯函数', () => {
  it('null / undefined / 空串返回 null', () => {
    expect(maskSecret(null)).toBeNull()
    expect(maskSecret(undefined)).toBeNull()
    expect(maskSecret('')).toBeNull()
  })

  it('长度 1..8 全掩码，不泄露明文', () => {
    expect(maskSecret('a')).toBe('••••••••')
    expect(maskSecret('12345678')).toBe('••••••••')
  })

  it('长度 > 8 保留前 4 与后 4', () => {
    expect(maskSecret('123456789')).toBe('1234••••6789')
    expect(maskSecret(SECRET)).toBe(MASKED)
  })
})

describe('Sessions 分享信息 secret 脱敏交互', () => {
  beforeEach(() => {
    mockIpc(SHARE)
  })

  it('默认脱敏 → 点击显示明文 → 再点击切回脱敏', async () => {
    renderSessions()
    await openDetail()

    // 默认脱敏：只出掩码，不出明文
    expect(screen.getByText(MASKED)).toBeTruthy()
    expect(screen.queryByText(SECRET)).toBeNull()

    // 点击「显示」：出明文，掩码消失
    fireEvent.click(screen.getByRole('button', { name: '显示 secret' }))
    expect(screen.getByText(SECRET)).toBeTruthy()
    expect(screen.queryByText(MASKED)).toBeNull()

    // 再点击「隐藏」：回到脱敏
    fireEvent.click(screen.getByRole('button', { name: '隐藏 secret' }))
    expect(screen.getByText(MASKED)).toBeTruthy()
    expect(screen.queryByText(SECRET)).toBeNull()
  })

  it('secret 为空时不渲染 secret 行', async () => {
    mockIpc({ ...SHARE, secret: '' })
    renderSessions()
    await openDetail()

    expect(screen.getByText('🔗 分享信息')).toBeTruthy()
    expect(screen.getByText(SHARE.url)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /secret/ })).toBeNull()
    expect(screen.queryByText('••••••••')).toBeNull()
  })
})

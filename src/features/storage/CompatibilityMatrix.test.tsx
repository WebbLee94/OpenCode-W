import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import CompatibilityMatrix from './CompatibilityMatrix'
import { IPC_CHANNELS } from '@shared/ipc-channels'

const { invokeSafe } = vi.hoisted(() => ({
  invokeSafe: vi.fn(),
}))

vi.mock('@/lib/ipc', () => ({
  invokeSafe,
  isTauri: () => true,
}))

const v1Capabilities = {
  mode: 'v1' as const,
  hasEvent: true,
  hasSessionPart: false,
  hasTodo: true,
  hasProject: true,
  hasFts: false,
  hasBlob: false,
}

function mockReports(mode: 'v1' | 'v2' | 'v2-mixed' = 'v2') {
  invokeSafe.mockImplementation(async (channel: string) => {
    switch (channel) {
      case IPC_CHANNELS.DATABASE_INFO:
        return {
          mode,
          migrationPhase: 'none',
          hasLegacyTables: mode === 'v2-mixed',
          v2SessionCount: 0,
          unsupportedReason: null,
        }
      case IPC_CHANNELS.DATABASE_COMPAT_REPORT:
        return {
          mode,
          hasSessionPart: mode !== 'v1',
          contentSource: 'inline',
          warnings: [],
          elapsedMs: 1,
          checkedAt: 0,
        }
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

describe('CompatibilityMatrix', () => {
  it('shows v1 degradation for part types', async () => {
    mockReports('v1')

    render(<CompatibilityMatrix capabilities={v1Capabilities} capabilitiesLoading={false} />)
    fireEvent.click(screen.getByRole('button', { name: /兼容性/ }))

    expect(await screen.findByText('旧版口径不提供')).toBeTruthy()
    expect(screen.getByText('历史归档')).toBeTruthy()

    const capCalls = invokeSafe.mock.calls.filter((c: unknown[]) => c[0] === IPC_CHANNELS.STORAGE_CAPABILITIES)
    expect(capCalls.length).toBe(0)
  })

  it('shows capability statuses from storage capabilities', async () => {
    mockReports('v2')

    render(
      <CompatibilityMatrix
        capabilities={{ mode: 'v2', hasEvent: false, hasSessionPart: true, hasTodo: true, hasProject: true, hasFts: false, hasBlob: false }}
        capabilitiesLoading={false}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /兼容性/ }))

    expect(await screen.findByText('内容块')).toBeTruthy()
    expect(screen.getAllByText('支持').length).toBeGreaterThan(0)
    expect(screen.getAllByText('不可用').length).toBeGreaterThan(0)
    expect(screen.getByText('可按内容块类型查看体积分布。')).toBeTruthy()
    expect(screen.getByText('当前库没有可识别的历史归档数据。')).toBeTruthy()
  })

  it('shows mode and compat report info', async () => {
    mockReports('v2-mixed')

    render(
      <CompatibilityMatrix
        capabilities={{ mode: 'v2-mixed', hasEvent: true, hasSessionPart: true, hasTodo: true, hasProject: true, hasFts: true, hasBlob: true }}
        capabilitiesLoading={false}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /兼容性/ }))

    expect(await screen.findByText('库形态')).toBeTruthy()
    expect(screen.getByText('新旧并存的库形态，按新库口径统计。')).toBeTruthy()
    expect(screen.getByText('消息正文')).toBeTruthy()
  })

  it('bare 模式直接渲染表格与建议，不渲染折叠标题', async () => {
    mockReports('v1')

    render(<CompatibilityMatrix bare capabilities={v1Capabilities} capabilitiesLoading={false} />)

    expect(screen.queryByRole('button', { name: /兼容性/ })).toBeNull()
    expect(await screen.findByText('库形态')).toBeTruthy()
    expect(screen.getByText(/状态说明：/)).toBeTruthy()
    expect(screen.getByText('建议：升级 OpenCode 可获得完整能力。')).toBeTruthy()
    expect(screen.getByText('旧版口径不提供')).toBeTruthy()
  })
})

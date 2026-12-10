/**
 * 仪表盘 ROI 摘要卡：
 * - 口径必须与仪表盘一致（含子代理），并在卡上明示；
 * - 三个数字（成功率 / P90 首次响应 / 失败浪费）与副文案；
 * - 「查看完整 ROI」跳转；
 * - 低覆盖并列推断值；自定义范围不冒充预设区间。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import SummaryCard from '../SummaryCard'
import { coverage, makeCost, makeLatency, makeOutcomes, makeSnapshot, percentiles } from './fixtures'

const { useRoiMock } = vi.hoisted(() => ({ useRoiMock: vi.fn() }))

vi.mock('../useRoi', () => ({ useRoi: useRoiMock }))

function readySnapshot(overrides: Parameters<typeof makeSnapshot>[0] = {}) {
  return makeSnapshot(overrides)
}

function mockReady(overrides: Parameters<typeof makeSnapshot>[0] = {}) {
  useRoiMock.mockReturnValue({
    snapshot: readySnapshot(overrides),
    pending: false,
    error: null,
    refresh: vi.fn(),
  })
}

function renderCard(range: '7d' | '30d' | '90d' | 'all' | null = '30d') {
  return render(
    <MemoryRouter>
      <SummaryCard range={range} rangeLabel="近 30 天" />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  useRoiMock.mockReset()
})

afterEach(() => {
  cleanup()
})

describe('SummaryCard', () => {
  it('is labeled as including subagents and queries scope=all', () => {
    mockReady()
    renderCard()

    expect(screen.getByText('含子代理')).toBeTruthy()
    expect(screen.getByText(/跟随仪表盘时间范围/)).toBeTruthy()
    // 仪表盘口径：含子代理（不是 ROI 页默认的仅主会话）。
    expect(useRoiMock).toHaveBeenCalledWith('30d', 'all')
  })

  it('renders the three numbers with their sample and coverage copy', () => {
    mockReady({
      outcomes: makeOutcomes({
        recorded: coverage(68, 68),
        inferred: coverage(68, 68),
        recordedCounts: { succeeded: 66, failed: 1, interrupted: 1, unfinished: 0 },
      }),
      latency: makeLatency({
        ttft: percentiles({ p90: 4600, sample: 7204 }),
        ttftCoverage: coverage(7204, 8574),
      }),
      cost: makeCost({ total: 36.5, failedWaste: 2.05 }),
    })
    renderCard()

    // 成功率 66/68、P90 4.6s、失败浪费 $2.05 占总成本 6%。
    expect(screen.getByText('97%')).toBeTruthy()
    expect(screen.getByText('样本 68 / 68 会话')).toBeTruthy()
    expect(screen.getByText('4.6s')).toBeTruthy()
    expect(screen.getByText('首 token 覆盖 84%')).toBeTruthy()
    expect(screen.getByText('$2.05')).toBeTruthy()
    expect(screen.getByText('失败会话成本 · 占总成本 6%')).toBeTruthy()
  })

  it('links to the full ROI page', () => {
    mockReady()
    renderCard()

    const link = screen.getByRole('link', { name: /查看完整 ROI/ })
    expect(link.getAttribute('href')).toBe('/roi')
  })

  it('shows the inferred success rate next to the recorded one only when coverage is low', () => {
    mockReady({
      outcomes: makeOutcomes({
        recorded: coverage(98, 367),
        inferred: coverage(367, 367),
        recordedCounts: { succeeded: 84, failed: 11, interrupted: 3, unfinished: 0 },
        inferredCounts: { succeeded: 334, failed: 12, interrupted: 3, unfinished: 18 },
      }),
    })
    renderCard()

    expect(screen.getByText(/推断补齐后 91% · 样本 98 \/ 367 会话/)).toBeTruthy()
  })

  it('keeps the last numbers visible with a retry when refresh fails', () => {
    const refresh = vi.fn()
    useRoiMock.mockReturnValue({
      snapshot: makeSnapshot(),
      pending: false,
      error: 'database is locked',
      refresh,
    })
    renderCard()

    expect(screen.getByText('97%')).toBeTruthy()
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('更新失败，已保留上次结果')
    expect(alert.textContent).toContain('database is locked')
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy()
  })

  it('does not query a preset range for a custom dashboard range', () => {
    renderCard(null)

    expect(screen.getByText(/自定义时间范围暂不支持 ROI 摘要/)).toBeTruthy()
    expect(useRoiMock).not.toHaveBeenCalled()
  })
})

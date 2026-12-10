/**
 * `RoiPage`：页头口径说明、控件默认值、纯 v1 整页不可用与加载/错误态。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { makeSnapshot } from './fixtures'
import RoiPage from '../RoiPage'

const { useRoiMock } = vi.hoisted(() => ({ useRoiMock: vi.fn() }))

vi.mock('../useRoi', () => ({ useRoi: useRoiMock }))

function renderPage() {
  return render(
    <MemoryRouter>
      <RoiPage />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  localStorage.clear()
  useRoiMock.mockReset()
})

afterEach(() => {
  cleanup()
})

describe('RoiPage', () => {
  it('defaults to 近 30 天 + 主会话 and shows the fixed scope explanation', () => {
    useRoiMock.mockReturnValue({
      snapshot: makeSnapshot(),
      pending: false,
      error: null,
      refresh: vi.fn(),
    })
    renderPage()

    expect(screen.getByRole('button', { name: '近 30 天' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: '主会话' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: '含子代理' }).getAttribute('aria-pressed')).toBe('false')

    expect(
      screen.getByText(/本页默认只统计主会话；仪表盘与排行包含子代理，切到“含子代理”可对齐。/),
    ).toBeTruthy()
    expect(screen.getByText('当前仅主会话。')).toBeTruthy()
  })

  it('switches the scope state sentence and re-queries with the new scope', () => {
    useRoiMock.mockReturnValue({
      snapshot: makeSnapshot(),
      pending: false,
      error: null,
      refresh: vi.fn(),
    })
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: '含子代理' }))

    expect(screen.getByText('当前已含子代理，与仪表盘一致。')).toBeTruthy()
    expect(useRoiMock).toHaveBeenLastCalledWith('30d', 'all')
  })

  it('renders the whole page as unavailable for a pure v1 database', () => {
    useRoiMock.mockReturnValue({
      snapshot: makeSnapshot({
        unavailable: [
          {
            metric: 'page',
            reason: 'ROI 指标依赖 OpenCode v2 数据（结果、首 token、variant、错误分类）；当前库为旧版格式',
          },
        ],
      }),
      pending: false,
      error: null,
      refresh: vi.fn(),
    })
    renderPage()

    expect(screen.getByText('ROI 指标暂不可用')).toBeTruthy()
    expect(screen.getByText(/当前库为旧版格式/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '查看仪表盘' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '查看存储归因' })).toBeTruthy()
    // 不渲染任何区块，也不显示 0。
    expect(screen.queryByRole('heading', { name: '结果与失败原因' })).toBeNull()
  })

  it('shows a loading skeleton with a live status while pending', () => {
    useRoiMock.mockReturnValue({
      snapshot: null,
      pending: true,
      error: null,
      refresh: vi.fn(),
    })
    renderPage()

    expect(screen.getByTestId('roi-loading')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('正在计算 ROI…')
    expect(screen.queryByRole('heading', { name: '结果与失败原因' })).toBeNull()
  })

  it('shows an error card with retry when the first load fails', () => {
    useRoiMock.mockReturnValue({
      snapshot: null,
      pending: false,
      error: 'database is locked',
      refresh: vi.fn(),
    })
    renderPage()

    expect(screen.getByRole('alert').textContent).toContain('无法计算 ROI')
    expect(screen.getByText(/database is locked/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy()
  })

  it('keeps the last result visible with an error bar when a refresh fails', () => {
    useRoiMock.mockReturnValue({
      snapshot: makeSnapshot(),
      pending: false,
      error: 'database is locked',
      refresh: vi.fn(),
    })
    renderPage()

    expect(screen.getByRole('alert').textContent).toContain('已保留上次成功结果')
    expect(screen.getByRole('heading', { name: '结果与失败原因' })).toBeTruthy()
  })

  it('renders an empty state instead of zeros when the range has no data', () => {
    useRoiMock.mockReturnValue({
      snapshot: makeSnapshot({
        scope: {
          mode: 'root',
          rootSessions: 0,
          subagentSessions: 12,
          countedSessions: 0,
          messages: 0,
        },
      }),
      pending: false,
      error: null,
      refresh: vi.fn(),
    })
    renderPage()

    expect(screen.getByText('还没有可分析的数据')).toBeTruthy()
    expect(screen.getByText(/只有子代理会话/)).toBeTruthy()
    expect(screen.queryByRole('heading', { name: '结果与失败原因' })).toBeNull()
  })

  it('renders the six sections in order when the snapshot is ready', () => {
    useRoiMock.mockReturnValue({
      snapshot: makeSnapshot(),
      pending: false,
      error: null,
      refresh: vi.fn(),
    })
    renderPage()

    const headings = screen.getAllByRole('heading', { level: 3 }).map((node) => node.textContent)
    expect(headings).toEqual([
      '结果与失败原因',
      '延迟',
      '成本构成',
      '模型与 variant 对比',
      '工具可靠性',
      '子代理',
    ])
  })
})

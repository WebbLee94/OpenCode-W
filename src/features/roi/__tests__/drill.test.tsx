/**
 * 下钻会话列表：URL → 请求参数映射、列随维度变化、分页、空态与窄屏卡片结构。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import type { RoiSessionPage, RoiSessionRow } from '@shared/types'
import DrillList from '../DrillList'

const { fetchRoiSessions } = vi.hoisted(() => ({ fetchRoiSessions: vi.fn() }))

vi.mock('../api', () => ({ fetchRoiSessions }))

function makeRow(overrides: Partial<RoiSessionRow> = {}): RoiSessionRow {
  return {
    sessionId: 'ses_0123456789abcdef',
    title: '重构下钻列表的响应式布局',
    lastActiveMs: Date.UTC(2026, 11, 8, 10, 30),
    outcome: 'succeeded',
    outcomeSource: 'recorded',
    ttftMs: 2100,
    totalMs: 38000,
    cost: 0.42,
    messages: 120,
    errors: 2,
    toolCalls: 14,
    ...overrides,
  }
}

function makePage(overrides: Partial<RoiSessionPage> = {}): RoiSessionPage {
  return { rows: [makeRow()], total: 1, ...overrides }
}

function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <DrillList />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  fetchRoiSessions.mockReset()
})

afterEach(() => {
  cleanup()
})

describe('DrillList', () => {
  it('maps the URL to the roi:sessions request', async () => {
    fetchRoiSessions.mockResolvedValue(makePage())

    renderAt('/roi/sessions?dimension=cost&value=failed&range=7d&scope=all&page=3')

    await waitFor(() => expect(fetchRoiSessions).toHaveBeenCalled())
    expect(fetchRoiSessions).toHaveBeenCalledWith({
      range: '7d',
      scope: 'all',
      dimension: 'cost',
      value: 'failed',
      limit: 50,
      offset: 100,
    })
  })

  it('falls back to defaults for missing or invalid parameters', async () => {
    fetchRoiSessions.mockResolvedValue(makePage())

    renderAt('/roi/sessions?dimension=bogus&range=forever&scope=wat&page=-4')

    await waitFor(() => expect(fetchRoiSessions).toHaveBeenCalled())
    expect(fetchRoiSessions).toHaveBeenCalledWith({
      range: '30d',
      scope: 'root',
      dimension: 'outcome',
      value: null,
      limit: 50,
      offset: 0,
    })
  })

  it('changes the columns with the dimension', async () => {
    fetchRoiSessions.mockResolvedValue(makePage())

    const first = renderAt('/roi/sessions?dimension=outcome')
    const outcomeTable = await screen.findByTestId('drill-table-wrap')
    expect(within(outcomeTable).getByText('结果（记录·推断）')).toBeTruthy()
    expect(within(outcomeTable).getByText('首 token')).toBeTruthy()
    expect(within(outcomeTable).getByText('成本')).toBeTruthy()
    first.unmount()

    renderAt('/roi/sessions?dimension=latency')
    await waitFor(() => expect(fetchRoiSessions).toHaveBeenCalledTimes(2))
    const latencyTable = screen.getByTestId('drill-table-wrap')
    expect(within(latencyTable).getByText('总时长')).toBeTruthy()
    expect(within(latencyTable).getByText('消息数')).toBeTruthy()
    expect(within(latencyTable).queryByText('结果（记录·推断）')).toBeNull()
  })

  it('paginates using the backend total', async () => {
    fetchRoiSessions.mockResolvedValue(makePage({ total: 120 }))

    renderAt('/roi/sessions?dimension=outcome')

    expect(await screen.findByText('1/3 · 共 120 条')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '下一页' }))

    await waitFor(() =>
      expect(fetchRoiSessions).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 50 })),
    )
    expect(await screen.findByText('2/3 · 共 120 条')).toBeTruthy()
  })

  it('shows the empty state and clears the active filter', async () => {
    fetchRoiSessions.mockResolvedValue({ rows: [], total: 0 })

    renderAt('/roi/sessions?dimension=outcome&value=failed')

    expect(await screen.findByText('当前筛选没有会话')).toBeTruthy()
    expect(screen.getByText(/没有匹配「结果：失败」/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }))
    await waitFor(() =>
      expect(fetchRoiSessions).toHaveBeenLastCalledWith(
        expect.objectContaining({ value: null, offset: 0 }),
      ),
    )
  })

  it('renders one field/value card per row for narrow screens', async () => {
    fetchRoiSessions.mockResolvedValue(
      makePage({
        rows: [makeRow(), makeRow({ sessionId: 'ses_other', title: '另一个会话' })],
        total: 2,
      }),
    )

    renderAt('/roi/sessions?dimension=cost')

    const cards = await screen.findByTestId('drill-cards')
    const items = within(cards).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(items[0].textContent).toContain('重构下钻列表的响应式布局')

    // 卡片 = 字段名 + 值；表头只存在于桌面表格里。
    const firstCard = within(items[0])
    expect(firstCard.getByText('最近活跃')).toBeTruthy()
    expect(firstCard.getByText('结果')).toBeTruthy()
    expect(firstCard.getByText('成本')).toBeTruthy()
    expect(firstCard.getByText('消息数')).toBeTruthy()

    // ≤768px 显示卡片，≥769px 显示表格，两者互斥，不横向滚动。
    expect(cards.className).toContain('min-[769px]:hidden')
    expect(screen.getByTestId('drill-table-wrap').className).toContain('hidden')
  })

  it('shows an error card with retry when the request fails', async () => {
    fetchRoiSessions
      .mockRejectedValueOnce(new Error('database is locked'))
      .mockResolvedValue(makePage())

    renderAt('/roi/sessions')

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('无法加载会话列表')
    expect(alert.textContent).toContain('database is locked')

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByTestId('drill-table-wrap')).toBeTruthy()
    expect(fetchRoiSessions).toHaveBeenCalledTimes(2)
  })

  it('announces loading while the request is pending', () => {
    fetchRoiSessions.mockReturnValue(new Promise(() => {}))

    renderAt('/roi/sessions')

    const statuses = screen.getAllByRole('status').map((node) => node.textContent)
    expect(statuses.some((text) => text?.includes('正在加载会话列表'))).toBe(true)
    expect(screen.queryByTestId('drill-table-wrap')).toBeNull()
  })
})

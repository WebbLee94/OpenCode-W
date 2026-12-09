import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import Overview from './Overview'
import { useStorageOverview } from './useStorage'

const { invokeSafe } = vi.hoisted(() => ({
  invokeSafe: vi.fn(),
}))

vi.mock('@/lib/ipc', () => ({
  invokeSafe,
  isTauri: () => true,
}))

beforeEach(() => {
  invokeSafe.mockReset()
})

afterEach(() => {
  cleanup()
})

describe('Storage Overview', () => {
  it('shows fast measurement badge and four categories', async () => {
    invokeSafe.mockResolvedValue({
      fileBytes: 9.7e9,
      walBytes: 0,
      totalBytes: 9.7e9,
      freelistBytes: 1.2e8,
      pageBytes: 9.7e9,
      measurement: 'fast',
      computedAt: 0,
      partial: false,
      refreshing: false,
      categories: [
        { key: 'messages', label: '消息', bytes: 5.9e9, sharePercent: 60.8, available: true, detail: null },
        { key: 'archive', label: '归档事件', bytes: 3.2e9, sharePercent: 33.0, available: true, detail: null },
        { key: 'index_overhead', label: '索引/元数据开销', bytes: 4e8, sharePercent: 4.1, available: true, detail: null },
        { key: 'freelist', label: '空闲页', bytes: 1.2e8, sharePercent: 1.2, available: true, detail: null },
      ],
    })

    render(
      <MemoryRouter>
        <Overview />
      </MemoryRouter>,
    )

    expect(await screen.findByText('约 · 快速估算')).toBeTruthy()
    expect(screen.getAllByText('历史归档（旧版过程记录）').length).toBeGreaterThan(0)
    expect(screen.getByText('删除会话不会删除旧版过程记录')).toBeTruthy()
  })

  it('shows error state when loading fails', async () => {
    invokeSafe.mockRejectedValue(new Error('数据库未连接'))

    render(
      <MemoryRouter>
        <Overview />
      </MemoryRouter>,
    )

    expect(await screen.findByText('加载存储构成失败')).toBeTruthy()
    expect(screen.getByText('数据库未连接')).toBeTruthy()
  })

  it('shows empty state when there is no data', async () => {
    invokeSafe.mockResolvedValue({
      fileBytes: 0,
      walBytes: 0,
      totalBytes: 0,
      freelistBytes: 0,
      pageBytes: 0,
      measurement: 'exact',
      computedAt: 0,
      partial: false,
      refreshing: false,
      categories: [],
    })

    render(
      <MemoryRouter>
        <Overview />
      </MemoryRouter>,
    )

    expect(await screen.findByText('还没有可归因的数据')).toBeTruthy()
  })

  it('shows loading skeleton for computing shell and renders categories after fast data arrives', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      invokeSafe
        .mockResolvedValueOnce({
          fileBytes: 2048,
          walBytes: 128,
          totalBytes: 2176,
          freelistBytes: 512,
          pageBytes: 2048,
          measurement: 'computing',
          computedAt: 0,
          partial: false,
          refreshing: false,
          categories: [],
        })
        .mockResolvedValueOnce({
          fileBytes: 2048,
          walBytes: 128,
          totalBytes: 2176,
          freelistBytes: 512,
          pageBytes: 2048,
          measurement: 'fast',
          computedAt: 0,
          partial: false,
          refreshing: false,
          categories: [
            { key: 'messages', label: '消息', bytes: 1024, sharePercent: 47.1, available: true, detail: null },
            { key: 'archive', label: '归档事件', bytes: 512, sharePercent: 23.5, available: true, detail: null },
          ],
        })

      render(
        <MemoryRouter>
          <Overview />
        </MemoryRouter>,
      )

      expect((await screen.findAllByText('正在统计分类…')).length).toBeGreaterThan(0)
      expect(screen.getByText(/文件总大小/)).toBeTruthy()
      expect(screen.getAllByText(/空闲空间/).length).toBeGreaterThan(0)
      expect(screen.getAllByText(/写入日志/).length).toBeGreaterThan(0)
      expect(screen.queryByText('可回收空间')).toBeNull()
      expect(screen.queryByText('0 B')).toBeNull()

      await vi.advanceTimersByTimeAsync(1100)

      expect(await screen.findByText('约 · 快速估算')).toBeTruthy()
      expect(screen.getAllByText('历史归档（旧版过程记录）').length).toBeGreaterThan(0)
      expect(screen.getByText('可回收空间')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps cards visible and shows 更新中 when refreshing with existing categories (SWR)', async () => {
    invokeSafe.mockResolvedValue({
      fileBytes: 2048,
      walBytes: 128,
      totalBytes: 2176,
      freelistBytes: 512,
      pageBytes: 2048,
      measurement: 'fast',
      computedAt: 0,
      partial: false,
      refreshing: true,
      categories: [
        { key: 'messages', label: '消息', bytes: 1024, sharePercent: 47.1, available: true, detail: null },
        { key: 'archive', label: '归档事件', bytes: 512, sharePercent: 23.5, available: true, detail: null },
      ],
    })

    render(
      <MemoryRouter>
        <Overview />
      </MemoryRouter>,
    )

    expect(await screen.findByText('更新中…')).toBeTruthy()
    // cards/data remain visible
    expect(screen.getAllByText('历史归档（旧版过程记录）').length).toBeGreaterThan(0)
    expect(screen.getByText('可回收空间')).toBeTruthy()
    // no skeleton placeholders
    expect(screen.queryByLabelText('存储构成加载中')).toBeNull()
    expect(screen.queryByLabelText('洞察加载中')).toBeNull()
    expect(screen.queryByLabelText('分类加载中')).toBeNull()
    expect(screen.queryByText('正在统计分类…')).toBeNull()
  })

  it('clears the refreshing badge after the 30s poll timeout, keeps data, and restarts on manual refresh', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      invokeSafe.mockResolvedValue({
        fileBytes: 2048,
        walBytes: 0,
        totalBytes: 2048,
        freelistBytes: 0,
        pageBytes: 2048,
        measurement: 'fast',
        computedAt: 0,
        partial: false,
        refreshing: true,
        categories: [
          { key: 'messages', label: '消息', bytes: 1024, sharePercent: 50, available: true, detail: null },
          { key: 'archive', label: '归档事件', bytes: 1024, sharePercent: 50, available: true, detail: null },
        ],
      })

      render(
        <MemoryRouter>
          <Overview />
        </MemoryRouter>,
      )

      expect(await screen.findByText('更新中…')).toBeTruthy()

      // 30s 超时：停止轮询与「更新中…」徽标，但保留最后一次数据
      await vi.advanceTimersByTimeAsync(31_000)

      await waitFor(() => {
        expect(screen.queryByText('更新中…')).toBeNull()
      })
      expect(screen.getByText('可回收空间')).toBeTruthy()
      expect(screen.getAllByText('历史归档（旧版过程记录）').length).toBeGreaterThan(0)
      expect(screen.getByText('约 · 快速估算')).toBeTruthy()

      // 手动刷新重新开始轮询状态
      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
      await waitFor(() => {
        expect(screen.getByText('更新中…')).toBeTruthy()
      })
      expect(
        invokeSafe.mock.calls.some((call) => (call[1] as { force?: boolean } | undefined)?.force === true),
      ).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('queues forced refresh when a request is already in flight', async () => {
    let resolveFirst!: (value: unknown) => void
    const first = new Promise((resolve) => { resolveFirst = resolve })
    const second = Promise.resolve({
      fileBytes: 100,
      walBytes: 0,
      totalBytes: 100,
      freelistBytes: 0,
      pageBytes: 100,
      measurement: 'exact',
      computedAt: 0,
      partial: false,
      refreshing: false,
      categories: [
        { key: 'messages', label: '消息', bytes: 100, sharePercent: 100, available: true, detail: null },
      ],
    })

    invokeSafe.mockImplementationOnce(() => first).mockImplementationOnce(() => second)

    function Harness() {
      const { refresh } = useStorageOverview()
      return <button onClick={() => void refresh(true)}>force</button>
    }

    render(
      <MemoryRouter>
        <Harness />
      </MemoryRouter>,
    )

    // initial request is in flight; trigger forced refresh
    fireEvent.click(screen.getByText('force'))
    expect(invokeSafe).toHaveBeenCalledTimes(1)

    resolveFirst({
      fileBytes: 50,
      walBytes: 0,
      totalBytes: 50,
      freelistBytes: 0,
      pageBytes: 50,
      measurement: 'fast',
      computedAt: 0,
      partial: false,
      refreshing: false,
      categories: [
        { key: 'messages', label: '消息', bytes: 50, sharePercent: 100, available: true, detail: null },
      ],
    })

    await waitFor(() => {
      expect(invokeSafe).toHaveBeenCalledTimes(2)
    })

    const secondCall = invokeSafe.mock.calls[1]
    expect(secondCall[1]).toEqual({ force: true })
  })
})

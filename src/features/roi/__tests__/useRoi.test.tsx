/**
 * `useRoi`：轮询、竞态丢弃与模块级缓存。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { RoiSnapshot } from '@shared/types'
import { clearRoiSnapshotCache, useRoi } from '../useRoi'
import { makeSnapshot } from './fixtures'

const { fetchRoiSnapshot } = vi.hoisted(() => ({ fetchRoiSnapshot: vi.fn() }))

vi.mock('../api', () => ({ fetchRoiSnapshot }))

function ready(range: '7d' | '30d' | '90d' | 'all'): RoiSnapshot {
  return makeSnapshot({ window: { range, startMs: null, endMs: null } })
}

function computing(range: '7d' | '30d' | '90d' | 'all'): RoiSnapshot {
  return makeSnapshot({ measurement: 'computing', window: { range, startMs: null, endMs: null } })
}

function Probe({
  range = '30d',
  scope = 'root',
}: {
  range?: '7d' | '30d' | '90d' | 'all'
  scope?: 'root' | 'all'
}) {
  const { snapshot, pending, error, refresh } = useRoi(range, scope, {
    pollIntervalMs: 10,
    pollTimeoutMs: 300,
  })
  const state = pending
    ? 'pending'
    : error
      ? `error:${error}:${snapshot ? snapshot.window.range : 'none'}`
      : snapshot?.window.range ?? 'none'
  return (
    <div>
      <div data-testid="state">{state}</div>
      <button type="button" onClick={refresh}>
        refresh
      </button>
    </div>
  )
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function stateText(): string {
  return screen.getByTestId('state').textContent ?? ''
}

beforeEach(() => {
  fetchRoiSnapshot.mockReset()
  clearRoiSnapshotCache()
})

afterEach(() => {
  cleanup()
})

describe('useRoi', () => {
  it('polls while computing then stops when ready', async () => {
    fetchRoiSnapshot
      .mockResolvedValueOnce(computing('30d'))
      .mockResolvedValueOnce(ready('30d'))

    render(<Probe />)

    await waitFor(() => expect(stateText()).toBe('30d'))
    expect(fetchRoiSnapshot).toHaveBeenCalledTimes(2)

    // ready 之后不再轮询。
    await act(() => new Promise((resolve) => setTimeout(resolve, 60)))
    expect(fetchRoiSnapshot).toHaveBeenCalledTimes(2)
  })

  it('does not show a computing snapshot: keeps pending until ready', async () => {
    const first = deferred<RoiSnapshot>()
    fetchRoiSnapshot.mockImplementationOnce(() => first.promise)

    render(<Probe />)
    await waitFor(() => expect(fetchRoiSnapshot).toHaveBeenCalledTimes(1))

    await act(async () => {
      first.resolve(computing('30d'))
    })
    expect(stateText()).toBe('pending')
  })

  it('discards the stale response after switching range', async () => {
    const stale = deferred<RoiSnapshot>()
    const fresh = deferred<RoiSnapshot>()
    fetchRoiSnapshot
      .mockImplementationOnce(() => stale.promise)
      .mockImplementationOnce(() => fresh.promise)

    const { rerender } = render(<Probe range="30d" />)
    rerender(<Probe range="7d" />)

    await act(async () => {
      fresh.resolve(ready('7d'))
    })
    expect(stateText()).toBe('7d')

    // 旧请求后到：必须被 generation 丢弃。
    await act(async () => {
      stale.resolve(ready('30d'))
    })
    expect(stateText()).toBe('7d')
  })

  it('serves a cached (range, scope) without a new request', async () => {
    fetchRoiSnapshot.mockResolvedValue(ready('30d'))

    const first = render(<Probe />)
    await waitFor(() => expect(stateText()).toBe('30d'))
    expect(fetchRoiSnapshot).toHaveBeenCalledTimes(1)
    first.unmount()

    render(<Probe />)
    expect(stateText()).toBe('30d')
    expect(fetchRoiSnapshot).toHaveBeenCalledTimes(1)
  })

  it('refresh bypasses the cache and refetches', async () => {
    fetchRoiSnapshot.mockResolvedValue(ready('30d'))

    render(<Probe />)
    await waitFor(() => expect(stateText()).toBe('30d'))
    expect(fetchRoiSnapshot).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'refresh' }))
    await waitFor(() => expect(fetchRoiSnapshot).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(stateText()).toBe('30d'))
  })

  it('reports a timeout error when computing never finishes', async () => {
    fetchRoiSnapshot.mockResolvedValue(computing('30d'))

    render(<Probe />)

    await waitFor(() => expect(stateText()).toContain('error:计算超时'), { timeout: 2000 })
  })

  it('keeps the previous snapshot when a switch fails', async () => {
    fetchRoiSnapshot
      .mockResolvedValueOnce(ready('30d'))
      .mockRejectedValueOnce(new Error('database is locked'))

    const { rerender } = render(<Probe range="30d" />)
    await waitFor(() => expect(stateText()).toBe('30d'))

    rerender(<Probe range="7d" />)
    await waitFor(() => expect(stateText()).toBe('error:database is locked:30d'))
  })
})

/**
 * useHomePath：homeDir 读取失败时不缓存空值，后续挂载可以重试。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { useHomePath } from './useHomePath'

const { homeDirMock } = vi.hoisted(() => ({ homeDirMock: vi.fn() }))

vi.mock('@tauri-apps/api/path', () => ({ homeDir: () => homeDirMock() }))
vi.mock('@/lib/ipc', () => ({ isTauri: () => true }))

afterEach(() => {
  cleanup()
})

describe('useHomePath', () => {
  it('读取失败后不缓存空值，下一次挂载会重试', async () => {
    homeDirMock.mockRejectedValueOnce(new Error('boom'))
    const first = renderHook(() => useHomePath())
    await waitFor(() => expect(first.result.current).toBe(''))
    first.unmount()

    homeDirMock.mockResolvedValueOnce('/Users/webb')
    const second = renderHook(() => useHomePath())
    await waitFor(() => expect(second.result.current).toBe('/Users/webb'))
  })
})

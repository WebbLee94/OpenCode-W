/**
 * 分享卡弹窗：预览、「即将导出」态、7 项中性核对清单、下载文件名、
 * 敏感断言失败与无数据禁用。
 *
 * `renderShareCardPng` / `assertNoSensitiveText` 被替换为 spy；
 * `buildShareCardModel` / `buildShareCardSvg` 保持真实实现（预览即最终内容）。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { RoiSnapshot } from '@shared/types'

const { renderShareCardPng, assertNoSensitiveText } = vi.hoisted(() => ({
  renderShareCardPng: vi.fn(),
  assertNoSensitiveText: vi.fn(),
}))

vi.mock('../share/shareCard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../share/shareCard')>()
  return { ...actual, renderShareCardPng, assertNoSensitiveText }
})

import ShareCardDialog, { type ShareCardDialogProps } from '../share/ShareCardDialog'
import { makeSnapshot } from './fixtures'

function renderDialog(overrides: Partial<ShareCardDialogProps> = {}) {
  const onClose = vi.fn()
  render(
    <ShareCardDialog
      isOpen
      onClose={onClose}
      snapshot={makeSnapshot()}
      windowLabel="近 30 天 · 2026-11-10 – 2026-12-09"
      range="30d"
      scope="root"
      {...overrides}
    />,
  )
  return { onClose }
}

const originalCreateObjectURL = URL.createObjectURL
const originalRevokeObjectURL = URL.revokeObjectURL

beforeEach(() => {
  renderShareCardPng.mockReset()
  assertNoSensitiveText.mockReset()
  assertNoSensitiveText.mockImplementation(() => {})
  renderShareCardPng.mockResolvedValue(new Blob(['png'], { type: 'image/png' }))
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  const statics = URL as unknown as Record<string, unknown>
  if (originalCreateObjectURL) statics.createObjectURL = originalCreateObjectURL
  else delete statics.createObjectURL
  if (originalRevokeObjectURL) statics.revokeObjectURL = originalRevokeObjectURL
  else delete statics.revokeObjectURL
})

describe('ShareCardDialog', () => {
  it('renders the SVG preview with an 即将导出 badge and a 7-item neutral checklist', () => {
    renderDialog()

    expect(screen.getByText('即将导出')).toBeTruthy()
    const image = screen.getByRole('img', { name: '分享卡预览（即将导出）' })
    expect(image.getAttribute('src')).toContain('data:image/svg+xml')

    const checklist = screen.getByTestId('share-checklist')
    expect(within(checklist).getAllByRole('listitem')).toHaveLength(7)
    expect(within(checklist).getAllByText('已核对')).toHaveLength(7)
    // 中性方框，不是会被误读为「已包含」的绿色对勾，也不用原生勾选框。
    expect(checklist.textContent).not.toContain('✓')
    expect(checklist.textContent).not.toContain('✔')
    expect(within(checklist).queryByRole('checkbox')).toBeNull()
  })

  it('exports a PNG named by range and scope', async () => {
    const clicks: HTMLAnchorElement[] = []
    const click = vi
      .spyOn(HTMLElement.prototype, 'click')
      .mockImplementation(function (this: HTMLElement) {
        if (this instanceof HTMLAnchorElement) clicks.push(this)
      })
    const createObjectURL = vi.fn(() => 'blob:share')
    const revokeObjectURL = vi.fn()
    Object.assign(URL, { createObjectURL, revokeObjectURL })

    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: '下载 PNG' }))

    await waitFor(() => expect(renderShareCardPng).toHaveBeenCalledTimes(1))
    expect(assertNoSensitiveText).toHaveBeenCalledTimes(1)
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    // blob URL 采用延迟释放（WebKit 兼容），不在点击当下撤销。
    expect(revokeObjectURL).not.toHaveBeenCalled()
    expect(clicks).toHaveLength(1)
    expect(clicks[0]?.download).toBe('opencode-w-roi-30d-root.png')
    expect(await screen.findByText('已生成 PNG，开始下载。')).toBeTruthy()

    click.mockRestore()
  })

  it('shows an error bar, keeps the preview and skips the download when the sensitive assertion fails', async () => {
    assertNoSensitiveText.mockImplementation(() => {
      throw new Error('分享卡包含敏感内容，已阻止导出：会话 ID 前缀（ses_） ×1')
    })
    const click = vi.spyOn(HTMLElement.prototype, 'click').mockImplementation(() => {})

    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: '下载 PNG' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('PNG 导出失败')
    expect(alert.textContent).toContain('敏感内容')
    expect(renderShareCardPng).not.toHaveBeenCalled()
    expect(click).not.toHaveBeenCalled()
    // 卡面预览必须保留，方便核对后重试。
    expect(screen.getByRole('img', { name: '分享卡预览（即将导出）' })).toBeTruthy()

    click.mockRestore()
  })

  it('shows the retryable error bar when PNG rendering fails', async () => {
    renderShareCardPng.mockRejectedValue(new Error('PNG 生成失败，请重试'))
    Object.assign(URL, { createObjectURL: vi.fn(), revokeObjectURL: vi.fn() })

    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: '下载 PNG' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('PNG 生成失败，请重试')
    expect(screen.getByRole('button', { name: '下载 PNG' })).toBeTruthy()
    expect(screen.getByRole('img', { name: '分享卡预览（即将导出）' })).toBeTruthy()
  })

  it('disables download and explains when the range has no data', () => {
    renderDialog({
      snapshot: makeSnapshot({
        scope: {
          mode: 'root',
          rootSessions: 0,
          subagentSessions: 3,
          countedSessions: 0,
          messages: 0,
        },
      }),
    })

    expect(screen.getByText('当前范围没有可汇总的数据')).toBeTruthy()
    const download = screen.getByRole('button', { name: '下载 PNG' }) as HTMLButtonElement
    expect(download.disabled).toBe(true)
    expect(screen.queryByTestId('share-checklist')).toBeNull()
  })

  it('disables download when there is no snapshot at all', () => {
    renderDialog({ snapshot: null as RoiSnapshot | null })

    expect(screen.getByText('当前范围没有可汇总的数据')).toBeTruthy()
    const download = screen.getByRole('button', { name: '下载 PNG' }) as HTMLButtonElement
    expect(download.disabled).toBe(true)
  })
})

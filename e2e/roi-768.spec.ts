import { test, expect } from '@playwright/test'
import { installTauriStub } from './helpers/tauri-stub'
import { IPC_CHANNELS as CH } from '../shared/ipc-channels'
import { roiSnapshotAllRangeRoot } from './helpers/roi-fixtures'

const SCHEMA = {
  mode: 'v2',
  migrationPhase: 'none',
  hasLegacyTables: false,
  v2SessionCount: 3,
  unsupportedReason: null,
}

test.use({ viewport: { width: 768, height: 1000 } })

test('768px：ROI 页与分享卡预览无横向溢出', async ({ page }) => {
  await installTauriStub(page, {
    respond: {
      [CH.DATABASE_INFO]: SCHEMA,
      [CH.ROI_SNAPSHOT]: roiSnapshotAllRangeRoot(),
    },
  })
  await page.goto('/#/roi')
  await expect(page.getByRole('heading', { name: 'ROI 与质量', exact: true })).toBeVisible()

  const pageWidth = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    inner: window.innerWidth,
  }))
  expect(pageWidth.scroll).toBe(pageWidth.inner)
  expect(pageWidth.inner).toBe(768)

  await page.getByRole('button', { name: '分享卡' }).first().click()
  const dialog = page.locator('[role="dialog"]')
  await expect(dialog).toBeVisible()

  const dialogBox = await dialog.boundingBox()
  expect(dialogBox).not.toBeNull()
  expect(dialogBox!.x).toBeGreaterThanOrEqual(0)
  expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(768)

  const afterWidth = await page.evaluate(() => document.documentElement.scrollWidth)
  expect(afterWidth).toBe(768)
})

import { test, expect } from '@playwright/test'
import { installTauriStub } from './helpers/tauri-stub'
import { IPC_CHANNELS as CH } from '../shared/ipc-channels'
import { roiSnapshot } from './helpers/roi-fixtures'

const SCHEMA = {
  mode: 'v2',
  migrationPhase: 'none',
  hasLegacyTables: false,
  v2SessionCount: 3,
  unsupportedReason: null,
}

test('分享卡：预览、脱敏核对与 PNG 下载', async ({ page }) => {
  await installTauriStub(page, {
    respond: {
      [CH.DATABASE_INFO]: SCHEMA,
      [CH.ROI_SNAPSHOT]: roiSnapshot(),
    },
  })
  await page.goto('/#/roi')
  await expect(page.getByRole('heading', { name: 'ROI 与质量', exact: true })).toBeVisible()

  await page.getByRole('button', { name: '分享卡' }).first().click()

  const checklist = page.getByTestId('share-checklist')
  await expect(checklist).toBeVisible()
  // 中性核对：7 项「已核对」，不得出现绿色对勾。
  await expect(checklist.getByText('已核对')).toHaveCount(7)
  await expect(checklist.getByText('✓')).toHaveCount(0)

  // 卡面是内联 SVG 的 data URL：解码后核对样本、覆盖率与敏感内容。
  const previewSrc = await page.locator('[role="dialog"] img').first().getAttribute('src')
  expect(previewSrc).toBeTruthy()
  const svgText = decodeURIComponent(previewSrc ?? '')
  expect(svgText).toContain('68 个会话')
  expect(svgText).toContain('97%')
  expect(svgText).not.toContain('/Users/')
  expect(svgText).not.toContain('ses_')
  // 弹窗正文的脱敏核对清单也不应泄露路径。
  const dialogText = await page.locator('[role="dialog"]').evaluate((el) => el.textContent ?? '')
  expect(dialogText).not.toContain('/Users/')

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '下载 PNG' }).click(),
  ])
  expect(download.suggestedFilename()).toMatch(/^opencode-w-roi-30d-root.*\.png$/)
})

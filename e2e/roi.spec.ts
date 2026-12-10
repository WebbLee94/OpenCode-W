import { test, expect, type Page } from '@playwright/test'
import { installTauriStub } from './helpers/tauri-stub'
import { IPC_CHANNELS as CH } from '../shared/ipc-channels'
import {
  roiSnapshot,
  roiSnapshotAllRangeRoot,
  roiSnapshotAllScope,
  roiSnapshotUnavailable,
} from './helpers/roi-fixtures'

/** 与 v1.6 E2E 一致的 v2 schema 响应，避免 ROI 页进入 unsupported 占位。 */
const SCHEMA = {
  mode: 'v2',
  migrationPhase: 'none',
  hasLegacyTables: false,
  v2SessionCount: 3,
  unsupportedReason: null,
}

async function openRoi(page: Page, snapshot: unknown) {
  const stub = await installTauriStub(page, {
    respond: {
      [CH.DATABASE_INFO]: SCHEMA,
      [CH.ROI_SNAPSHOT]: snapshot,
    },
  })
  await page.goto('/#/roi')
  await expect(page.getByRole('heading', { name: 'ROI 与质量', exact: true })).toBeVisible()
  return stub
}

test.describe('ROI 与质量', () => {
  test('默认口径与固定说明', async ({ page }) => {
    await openRoi(page, roiSnapshot())

    // 固定口径说明必须常显。
    await expect(page.getByText('本页默认只统计主会话；仪表盘与排行包含子代理，切到“含子代理”可对齐。')).toBeVisible()
    // 默认时间范围与范围开关。
    await expect(page.getByRole('button', { name: '近 30 天' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('button', { name: '主会话' })).toHaveAttribute('aria-pressed', 'true')
    // 结果：记录值 66/68，样本可追溯。
    await expect(page.getByText('97%').first()).toBeVisible()
    await expect(page.getByText(/66 \/ 68/).first()).toBeVisible()
  })

  test('切到含子代理：数字变化且子代理成本变为“其中”', async ({ page }) => {
    const stub = await openRoi(page, roiSnapshot())
    await stub.respond(CH.ROI_SNAPSHOT, roiSnapshotAllScope())

    await page.getByRole('button', { name: '含子代理' }).click()

    await expect(page.getByText(/全部 6,719|6,719 个会话|6,719/).first()).toBeVisible()
    await expect(page.getByText(/其中子代理/).first()).toBeVisible()
    await expect(page.getByText(/\$244\.49/).first()).toBeVisible()
    await expect(page.getByText('当前已含子代理，与仪表盘一致。')).toBeVisible()
  })

  test('全部时间 + 主会话：低覆盖并列推断值', async ({ page }) => {
    const stub = await openRoi(page, roiSnapshot())
    await stub.respond(CH.ROI_SNAPSHOT, roiSnapshotAllRangeRoot())

    await page.getByRole('button', { name: '全部时间' }).click()

    await expect(page.getByText(/98 \/ 367/).first()).toBeVisible()
    await expect(page.getByText(/推断值/).first()).toBeVisible()
    await expect(page.getByText(/27%/).first()).toBeVisible()
  })

  test('纯 v1 库：整页不可用并给出出口', async ({ page }) => {
    const stub = await openRoi(page, roiSnapshot())
    await stub.respond(CH.ROI_SNAPSHOT, roiSnapshotUnavailable())

    await page.getByRole('button', { name: '刷新' }).click()

    await expect(page.getByText(/旧版格式/).first()).toBeVisible()
    await expect(page.getByRole('button', { name: /查看仪表盘/ }).first()).toBeVisible()
    await expect(page.getByRole('button', { name: /查看存储/ }).first()).toBeVisible()
  })

  test('Doctor：四组信息与脱敏诊断 JSON', async ({ page, context }) => {
    const stub = await openRoi(page, roiSnapshot())
    const doctor = {
      schema: SCHEMA,
      capabilities: {
        mode: 'v2',
        hasEvent: true,
        hasSessionPart: true,
        hasTodo: true,
        hasProject: true,
        hasFts: false,
        hasBlob: false,
      },
      compat: {
        mode: 'v2',
        hasSessionPart: true,
        contentSource: 'session_part',
        warnings: [],
        elapsedMs: 12,
        checkedAt: 1_796_800_000_000,
      },
      coverage: {
        outcomes: { measured: 68, total: 68 },
        ttft: { measured: 7204, total: 8574 },
        variantFallbackSessions: 12,
        toolSources: { newTable: 1120, inline: 11360 },
      },
      reconciliation: {
        sessionSum: 28.66,
        messageSum: 28.64,
        delta: 0.02,
        sessionsChecked: 68,
        mismatchedSessions: 1,
        maxSessionDelta: 0.02,
      },
      raw: {
        unknownPartTypes: 0,
        unknownMessageTypes: 0,
        scanMs: 291,
        cacheHit: true,
        lastComputedMs: 1_796_800_000_000,
      },
      json: '{"schemaId":"opencode.v2+session_part","mode":"v2"}',
    }
    await stub.respond(CH.ROI_DOCTOR, doctor)
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])

    await page.getByRole('button', { name: '诊断' }).first().click()
    const groups = page.getByTestId('doctor-group')
    await expect(groups).toHaveCount(4)
    const groupText = await groups.evaluateAll((els) => els.map((el) => el.textContent ?? ''))
    expect(groupText[0]).toContain('兼容性')
    expect(groupText[1]).toContain('指标覆盖')
    expect(groupText[2]).toContain('成本对账')
    expect(groupText[3]).toContain('原始计数')
    expect(groupText[2]).toContain('0.02')

    await page.getByRole('button', { name: /复制诊断信息/ }).click()
    const copied = await page.evaluate(() => navigator.clipboard.readText())
    expect(copied).toContain('schemaId')
    expect(copied).not.toContain('/Users/')
    expect(copied).not.toContain('ses_')
  })
})

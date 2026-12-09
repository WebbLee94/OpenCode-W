import { test, expect } from '@playwright/test'
import { installTauriStub, type StubPlan } from './helpers/tauri-stub'
import { IPC_CHANNELS as CH } from '../shared/ipc-channels'

const SCHEMA = { mode: 'v2', migrationPhase: 'none', hasLegacyTables: false, v2SessionCount: 3, unsupportedReason: null }
const HEALTH = { ok: true, pageCount: 1, freelistPages: 0, walSize: 0, dbSize: 4096, currentPath: '/Users/tester/.local/share/opencode/opencode.db' }

const OVERVIEW = {
  fileBytes: 9_700_000_000,
  walBytes: 80_000_000,
  totalBytes: 9_780_000_000,
  freelistBytes: 120_000_000,
  pageBytes: 9_700_000_000,
  measurement: 'exact',
  computedAt: 1,
  partial: false,
  refreshing: false,
  categories: [
    { key: 'messages', label: '消息正文', bytes: 5_900_000_000, sharePercent: 60, available: true },
    { key: 'content_blocks', label: '内容块', bytes: 150_000_000, sharePercent: 2, available: true },
    { key: 'archive', label: '历史归档', bytes: 3_200_000_000, sharePercent: 33, available: true },
    { key: 'index_overhead', label: '查询索引/存储开销', bytes: 246_000_000, sharePercent: 3, available: true },
    { key: 'freelist', label: '空闲空间', bytes: 120_000_000, sharePercent: 1, available: true },
    { key: 'wal', label: '写入日志', bytes: 80_000_000, sharePercent: 1, available: true },
  ],
}

const PROJECT = {
  projectId: 'p1',
  projectName: '/Users/tester/dev/demo',
  sessionCount: 1,
  messageBytes: 1_300_000_000,
  partBytes: 0,
  archiveBytes: 420_000_000,
  totalBytes: 1_720_000_000,
  drillable: true,
}

const SESSION = {
  sessionId: 's1',
  title: '示例会话',
  projectId: 'p1',
  messageCount: 10,
  messageBytes: 1_300_000_000,
  partBytes: 0,
  reclaimableBytes: 1_300_000_000,
  archiveBytes: 420_000_000,
  lastActive: 1,
}

function plan(): StubPlan {
  return {
    respond: {
      [CH.DATABASE_INFO]: SCHEMA,
      [CH.DATABASE_HEALTH]: HEALTH,
      [CH.STORAGE_CAPABILITIES]: { mode: 'v2', hasEvent: true, hasSessionPart: true, hasTodo: true, hasProject: true, hasFts: false, hasBlob: false },
      [CH.STORAGE_OVERVIEW]: OVERVIEW,
      [CH.STORAGE_PROJECTS]: [PROJECT],
      [CH.STORAGE_SESSIONS]: { rows: [SESSION], total: 1 },
      [CH.STORAGE_PART_TYPES]: [],
    },
    respondRaw: {
      'plugin:path|home_dir': '/Users/tester',
      'plugin:path|resolve_directory': '/Users/tester',
    },
  }
}

test.describe('存储归因走查', () => {
  test('项目路径脱敏、会话无多选、清理入口存在', async ({ page }) => {
    await installTauriStub(page, plan())
    await page.goto('/#/storage')

    // 项目路径脱敏
    await expect(page.getByText('~/dev/demo').first()).toBeVisible()
    await expect(page.getByText('/Users/tester/dev/demo')).toHaveCount(0)

    // 进入项目
    await page.getByRole('button', { name: /查看项目/ }).click()
    await expect(page.getByText('示例会话')).toBeVisible()

    // 无多选 checkbox / 已选文案
    await expect(page.getByRole('checkbox')).toHaveCount(0)
    await expect(page.getByText(/已选/)).toHaveCount(0)

    // 清理入口
    await expect(page.getByRole('link', { name: /去清理向导/ })).toHaveAttribute('href', '#/cleanup')

    // 每行信息仍在
    await expect(page.locator('th').filter({ hasText: '可回收' })).toBeVisible()
    await expect(page.locator('th').filter({ hasText: '历史归档' })).toBeVisible()
  })
})

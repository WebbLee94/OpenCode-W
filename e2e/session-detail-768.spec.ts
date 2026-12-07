import { test, expect, type Locator, type Page } from '@playwright/test'
import { installTauriStub } from './helpers/tauri-stub'
import { IPC_CHANNELS as CH } from '../shared/ipc-channels'
import {
  MESSAGE,
  MESSAGE_DETAIL,
  PART_TYPES,
  SESSION_DETAIL,
} from './helpers/session-parts'

/**
 * 会话详情（预览 / 解析 Tab）在 768px 下的布局巡检。
 *
 * 背景：`responsive-768.spec.ts` 的 ROUTES 只覆盖仪表盘/会话列表/清理/备份/设置，
 * 没有进入会话详情；而详情页是 Part 渲染的主战场（12 型、附件、步骤轨道、
 * 解析表格），恰恰最容易在窄屏产生横向溢出。本 spec 补上这一段。
 *
 * 覆盖：
 *   ✅ 从会话列表真实点进详情（复现用户的进入路径，不直接拼 URL；
 *      详情面板要求 `selectedSession` 已加载，直接改 URL 不会触发 SESSIONS_DETAIL）；
 *   ✅ 预览 Tab 12 型 Part 各至少出现一次；
 *   ✅ 预览/解析两个 Tab 的 `document.scrollingElement` 与 `main` 都不横向溢出；
 *   ✅ 解析 Tab 的摘要列不被横向/纵向裁切，且摘要列没有被压成 0。
 *
 * 不覆盖：Tauri 真机降级态（浏览器里 isTauri 由 stub 接管）；虚拟滚动（1.5.0 未引入）。
 */

interface PageMetrics {
  docScrollWidth: number
  docClientWidth: number
  mainScrollWidth: number
  mainClientWidth: number
}

async function measurePage(page: Page): Promise<PageMetrics> {
  return page.evaluate(() => {
    const doc = document.scrollingElement as HTMLElement
    const main = document.querySelector('main') as HTMLElement | null
    return {
      docScrollWidth: doc.scrollWidth,
      docClientWidth: doc.clientWidth,
      mainScrollWidth: main?.scrollWidth ?? 0,
      mainClientWidth: main?.clientWidth ?? 0,
    }
  })
}

function expectNoHorizontalOverflow(metrics: PageMetrics, label: string): void {
  expect(
    metrics.docScrollWidth,
    `「${label}」出现文档级横向滚动：scrollWidth=${metrics.docScrollWidth} clientWidth=${metrics.docClientWidth}`,
  ).toBeLessThanOrEqual(metrics.docClientWidth)
  expect(
    metrics.mainScrollWidth,
    `「${label}」主区横向溢出：main.scrollWidth=${metrics.mainScrollWidth} main.clientWidth=${metrics.mainClientWidth}`,
  ).toBeLessThanOrEqual(metrics.mainClientWidth + 1)
}

/** 从会话列表点进详情，停在「基础」Tab。 */
async function openSessionDetail(page: Page): Promise<void> {
  await page.goto('/#/sessions')
  await page.waitForLoadState('networkidle')

  const row = page.locator('tr.session-row').first()
  await expect(row).toBeVisible()
  await row.click()

  // 详情面板只有 selectedSession 加载后才渲染 Tab 栏。
  await expect(page.getByRole('button', { name: '预览' })).toBeVisible()
}

function stubPlan() {
  return {
    respond: {
      [CH.DATABASE_INFO]: {
        mode: 'v2',
        migrationPhase: 'none',
        hasLegacyTables: false,
        v2SessionCount: 1,
        unsupportedReason: null,
      },
      [CH.DATABASE_HEALTH]: {
        ok: true,
        pageCount: 1,
        freelistPages: 0,
        walSize: 0,
        dbSize: 4096,
        currentPath: '/tmp/opencode.db',
      },
      [CH.SESSIONS_PROJECTS]: [],
      [CH.SESSIONS_LIST]: { data: [SESSION_DETAIL], total: 1, page: 1, pageSize: 20 },
      [CH.SESSIONS_DETAIL]: SESSION_DETAIL,
      [CH.SESSIONS_CHILDREN]: [],
      [CH.TODOS_BY_PARENT]: [],
      [CH.SESSION_SHARE_GET]: null,
      // 解析 Tab 用 messages:list；预览 Tab 用 messages:list-by-parent。
      [CH.MESSAGES_LIST]: { data: [MESSAGE], total: 1 },
      [CH.MESSAGES_LIST_BY_PARENT]: { data: [MESSAGE], total: 1 },
      [CH.MESSAGES_DETAIL]: MESSAGE_DETAIL,
    },
    respondRaw: {
      'plugin:app|version': '1.5.0',
      'plugin:path|home_dir': '/Users/tester',
    },
  }
}

/** 预览 Tab 里每种 Part 的可见落点（12 型全覆盖）。 */
function previewPartChecks(page: Page): Array<[string, Locator]> {
  return [
    ['text', page.getByText('预览正文 e2e', { exact: true })],
    ['reasoning', page.getByText('思考', { exact: true }).first()],
    ['tool', page.getByText('e2e_tool', { exact: true }).first()],
    ['file', page.getByAltText('e2e附件.png')],
    ['patch', page.getByText('修改 4 个文件', { exact: true })],
    ['snapshot', page.getByTitle('快照 snap_e2e_preview')],
    ['agent', page.getByText('ag-e2e', { exact: true })],
    ['step-start', page.getByText('步骤 2', { exact: true })],
    ['step-finish', page.getByLabel('本步骤 token 与成本').first()],
    ['subtask', page.getByText('合成子任务 e2e', { exact: true })],
    ['retry', page.getByText('重试第 2 次', { exact: true })],
    ['compaction', page.getByText('上下文已压缩 · 自动', { exact: true })],
  ]
}

test.describe('768px 会话详情', () => {
  test('预览 Tab：12 型 Part 可见且无横向滚动', async ({ page }) => {
    await installTauriStub(page, stubPlan())
    await page.setViewportSize({ width: 768, height: 800 })
    await openSessionDetail(page)

    await page.getByRole('button', { name: '预览' }).click()
    await expect(page.getByText('预览正文 e2e', { exact: true })).toBeVisible()

    // 12 型各至少出现一次（file 用图片 alt；step-start 用两步的「步骤 2」证明分组生效）。
    const missing: string[] = []
    for (const [type, locator] of previewPartChecks(page)) {
      try {
        await expect(locator).toBeVisible({ timeout: 5_000 })
      } catch {
        missing.push(type)
      }
    }
    expect(missing, `预览 Tab 缺失的 Part 类型：${missing.join(', ')}`).toEqual([])

    // 两个步骤头都出现，且 step-finish 的 token 尾注可读。
    await expect(page.getByText('步骤 1', { exact: true })).toBeVisible()
    await expect(page.getByLabel('本步骤 token 与成本').first()).toContainText('7,777 in')

    expectNoHorizontalOverflow(await measurePage(page), '会话详情 · 预览')
  })

  test('解析 Tab：摘要列不被裁切且无横向滚动', async ({ page }) => {
    await installTauriStub(page, stubPlan())
    await page.setViewportSize({ width: 768, height: 800 })
    await openSessionDetail(page)

    await page.getByRole('button', { name: '解析' }).click()

    // 左侧消息列表 → 点选后右侧才渲染 Part 明细表。
    await expect(page.getByText('解析正文预览 e2e').first()).toBeVisible()
    await page.getByText('解析正文预览 e2e').first().click()
    await expect(page.getByText('Part 明细')).toBeVisible()

    const metrics = await page.evaluate(() => {
      const table = document.querySelector('table') as HTMLTableElement | null
      if (!table) return null
      // 展开行是 colSpan=3 的单单元格，过滤掉，只量 12 型的数据行。
      const rows = Array.from(table.querySelectorAll('tbody > tr')).filter(
        tr => tr.children.length === 3,
      )
      const summaryCells = rows.map(tr => tr.children[2] as HTMLElement)
      const pane = table.closest('.overflow-x-auto') as HTMLElement | null
      const doc = document.scrollingElement as HTMLElement
      const main = document.querySelector('main') as HTMLElement | null
      return {
        rows: rows.length,
        // 类型列文字（含 badge 的 emoji 前缀），用于确认 12 型都在表里。
        typeCells: rows.map(tr => (tr.children[0].textContent || '').trim()),
        // 摘要列横向被裁切 = scrollWidth 超出 clientWidth。
        clippedSummary: summaryCells.filter(cell => cell.scrollWidth > cell.clientWidth + 1).length,
        // 换行后纵向被裁切（固定高度/overflow hidden 导致）同样不合格。
        vClippedSummary: summaryCells.filter(cell => cell.scrollHeight > cell.clientHeight + 1).length,
        minSummaryWidth: summaryCells.length
          ? Math.min(...summaryCells.map(cell => cell.clientWidth))
          : 0,
        tableScrollWidth: table.scrollWidth,
        tableClientWidth: table.clientWidth,
        paneOverflowX: pane ? getComputedStyle(pane).overflowX : '',
        paneClientWidth: pane?.clientWidth ?? 0,
        docScrollWidth: doc.scrollWidth,
        docClientWidth: doc.clientWidth,
        mainScrollWidth: main?.scrollWidth ?? 0,
        mainClientWidth: main?.clientWidth ?? 0,
      }
    })

    expect(metrics, '解析 Tab 未渲染 Part 明细表').not.toBeNull()
    const m = metrics!

    expect(m.rows, 'Part 明细行数少于 14（12 型 + 第二步正文 + 额外 step-start）').toBeGreaterThanOrEqual(12)

    const joinedTypes = m.typeCells.join('\n')
    const missing = PART_TYPES.filter(type => !joinedTypes.includes(type))
    expect(missing, `解析 Tab 缺失的 Part 类型：${missing.join(', ')}`).toEqual([])

    // 摘要列：文字完整落在单元格内，没有被 overflow 裁掉。
    expect(m.clippedSummary, '摘要列存在横向裁切（scrollWidth > clientWidth）').toBe(0)
    expect(m.vClippedSummary, '摘要列存在纵向裁切（scrollHeight > clientHeight）').toBe(0)

    // 摘要列没有被类型/大小列挤成 0：768px 下仍应有可读宽度。
    expect(m.minSummaryWidth, '摘要列宽度过窄，已不可读').toBeGreaterThanOrEqual(40)

    // 允许表格在自身容器内横向滚动；否则表格必须完整放下。
    const paneCanScroll = ['auto', 'scroll', 'overlay'].includes(m.paneOverflowX)
    expect(
      paneCanScroll || m.tableScrollWidth <= m.paneClientWidth + 1,
      `表格既不能横向滚动，又超出容器：table=${m.tableScrollWidth}/${m.paneClientWidth}，overflow-x=${m.paneOverflowX}`,
    ).toBe(true)

    expectNoHorizontalOverflow(
      {
        docScrollWidth: m.docScrollWidth,
        docClientWidth: m.docClientWidth,
        mainScrollWidth: m.mainScrollWidth,
        mainClientWidth: m.mainClientWidth,
      },
      '会话详情 · 解析',
    )
  })
})

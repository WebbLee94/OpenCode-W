import { test, expect, type Page } from '@playwright/test'
import { installTauriStub } from './helpers/tauri-stub'
import { IPC_CHANNELS as CH } from '../shared/ipc-channels'

/**
 * 仪表盘布局回归（真实浏览器排版）。
 *
 * 当前验收口径（维护者确认）：
 *   概览
 *   1. 8 张概览卡片高度统一 102px（上 2×2 + 下 4 张）；
 *   2. 顶部左右两列等高（差 ≤1px）：左列 2×2（102×2 + gap 16 = 220）与
 *      Token 卡片 220px 对齐；
 *   3. Token 6 指标单列 6 行，标签不截断、不与数值重叠、行不横向溢出；
 *   4. 概览面板恢复自然流式：最后一个区块距 main 底部 ≥16px（pb-4），
 *      且 = 自然剩余 + 16；窗口变高时间隙变大；窗口变矮时 main 出现滚动。
 *   趋势
 *   5. 四张趋势卡标题行统一高度（min-h-10 = 40px），同排图表等高（差 ≤1px：
 *      Token/成本、会话/消息），图表随容器拉伸且不小于 160px 最小高度；
 *   6. 趋势面板填满 main 剩余高度：面板底部与 main 底部差 ≤8px。
 *
 * jsdom 没有排版引擎，这些断言只能在 Chromium 里做。
 */

const OVERVIEW = {
  rootSessionCount: 30,
  childSessionCount: 4,
  projectCount: 2,
  partCount: 42,
}

const TOKENS = {
  inputTokens: 1_234_567,
  outputTokens: 234_567,
  reasoningTokens: 34_567,
  cacheRead: 4_567_890,
  cacheWrite: 567_890,
  estimatedCost: 1.25,
  cacheHitRate: 80.5,
}

const HEALTH = {
  ok: true,
  pageCount: 12_345,
  freelistPages: 7,
  walSize: 2048,
  dbSize: 4_096_000,
  currentPath: '/tmp/opencode.db',
}

const SCHEMA = {
  mode: 'v2',
  migrationPhase: 'none',
  hasLegacyTables: false,
  v2SessionCount: 3,
  unsupportedReason: null,
}

const GROUPED_TOKENS = [
  { period: '2026-11-01', inputTokens: 1000, outputTokens: 500, reasoningTokens: 100, cacheRead: 400, cacheWrite: 50, estimatedCost: 0.2 },
  { period: '2026-11-02', inputTokens: 1200, outputTokens: 600, reasoningTokens: 120, cacheRead: 500, cacheWrite: 60, estimatedCost: 0.3 },
  { period: '2026-11-03', inputTokens: 900, outputTokens: 450, reasoningTokens: 90, cacheRead: 350, cacheWrite: 40, estimatedCost: 0.15 },
]

const SESSION_TREND = [
  { date: '2026-11-01', count: 3 },
  { date: '2026-11-02', count: 5 },
  { date: '2026-11-03', count: 2 },
]
const COST_TREND = [
  { date: '2026-11-01', value: 0.2, totalCost: 0.2 },
  { date: '2026-11-02', value: 0.3, totalCost: 0.3 },
  { date: '2026-11-03', value: 0.15, totalCost: 0.15 },
]
const MESSAGE_TREND = [
  { date: '2026-11-01', count: 30 },
  { date: '2026-11-02', count: 50 },
  { date: '2026-11-03', count: 20 },
]

/** 趋势图是否给数据：无数据时验证空态也填满（原始 bug 就是空态下 90px 留白）。 */
interface StubOptions {
  withTrendData?: boolean
}

async function installDashboardStub(page: Page, options: StubOptions = {}): Promise<void> {
  const withTrendData = options.withTrendData ?? true
  await installTauriStub(page, {
    respond: {
      [CH.DATABASE_INFO]: SCHEMA,
      [CH.DATABASE_HEALTH]: HEALTH,
      [CH.DASHBOARD_OVERVIEW]: OVERVIEW,
      [CH.DASHBOARD_TOKENS]: TOKENS,
      [CH.DASHBOARD_SESSION_TREND]: withTrendData ? SESSION_TREND : [],
      [CH.DASHBOARD_COST_TREND]: withTrendData ? COST_TREND : [],
      [CH.DASHBOARD_MESSAGE_TREND]: withTrendData ? MESSAGE_TREND : [],
      [CH.DASHBOARD_TOOL_RANKING]: [],
      [CH.DASHBOARD_SKILL_USAGE]: [],
      [CH.DASHBOARD_MODEL_RANKING]: [],
      [CH.DASHBOARD_PROVIDER_STATS]: [],
      [CH.DASHBOARD_PROJECT_RANKING]: [],
      [CH.SESSIONS_PROJECTS]: [],
    },
  })
  // `dashboard:tokens` 同时服务总量（TokenStats 对象）与分组（数组）：
  // 按 payload 是否带 groupBy 分流，和 Dashboard.tsx 里的两次调用对应。
  await page.addInitScript((grouped) => {
    const attach = () => {
      const internals = (window as unknown as {
        __TAURI_INTERNALS__?: { invoke: (cmd: string, payload?: unknown) => Promise<unknown> }
      }).__TAURI_INTERNALS__
      if (!internals) return false
      const original = internals.invoke.bind(internals)
      internals.invoke = (cmd: string, payload?: unknown) => {
        const groupBy = (payload as { groupBy?: string } | undefined)?.groupBy
        if (cmd === 'dashboard_tokens' && groupBy) {
          return Promise.resolve({ success: true, data: grouped })
        }
        return original(cmd, payload)
      }
      return true
    }
    if (!attach()) document.addEventListener('DOMContentLoaded', attach, { once: true })
  }, withTrendData ? GROUPED_TOKENS : [])
}

async function openDashboard(page: Page, options: StubOptions = {}): Promise<void> {
  await installDashboardStub(page, options)
  await page.goto('/#/')
  await expect(page.getByText('30/4')).toBeVisible()
}

interface TokenRowMetrics {
  label: string
  top: number
  left: number
  labelRight: number
  valueLeft: number
  scrollWidth: number
  clientWidth: number
  labelScrollWidth: number
  labelClientWidth: number
}

interface OverviewMetrics {
  mainScrollHeight: number
  mainClientHeight: number
  mainBottom: number
  cardHeights: number[]
  columnHeights: number[]
  tokenCardHeight: number
  tokenRows: TokenRowMetrics[]
  panelBottom: number | null
  lastChildBottom: number | null
  timeRangeToTopGrid: number | null
  topGridToDbSection: number | null
}

async function measureOverview(page: Page): Promise<OverviewMetrics> {
  return page.evaluate(() => {
    const main = document.querySelector('main') as HTMLElement
    const mainRect = main.getBoundingClientRect()
    const rect = (el: Element | null): DOMRect | null => (el ? el.getBoundingClientRect() : null)

    const panel = document.querySelector('[data-testid="overview-panel"]')
    const topGrid = document.querySelector('[data-testid="overview-top-grid"]')
    const dbSection = document.querySelector('[data-testid="overview-db-section"]')
    const timeRangeSection = document.querySelector('[data-testid="time-range-section"]')
    const rightColumn = topGrid?.children[1] ?? null

    const cardHeights = Array.from(panel?.querySelectorAll('[data-testid="stat-card"]') ?? []).map(
      (c) => c.getBoundingClientRect().height,
    )
    const columnHeights = topGrid
      ? Array.from(topGrid.children).map((c) => c.getBoundingClientRect().height)
      : []
    const tokenRows = Array.from(panel?.querySelectorAll('[data-testid="token-metric-row"]') ?? []).map((row) => {
      const label = row.querySelector('[data-testid="token-metric-label"]') as HTMLElement
      const value = row.lastElementChild as HTMLElement
      const labelRect = label.getBoundingClientRect()
      const valueRect = value.getBoundingClientRect()
      const rowRect = row.getBoundingClientRect()
      return {
        label: (label.textContent ?? '').trim(),
        top: rowRect.top,
        left: labelRect.left,
        labelRight: labelRect.right,
        valueLeft: valueRect.left,
        scrollWidth: row.scrollWidth,
        clientWidth: row.clientWidth,
        labelScrollWidth: label.scrollWidth,
        labelClientWidth: label.clientWidth,
      }
    })

    return {
      mainScrollHeight: main.scrollHeight,
      mainClientHeight: main.clientHeight,
      mainBottom: mainRect.bottom,
      cardHeights,
      columnHeights,
      tokenCardHeight: rect(rightColumn?.lastElementChild ?? null)?.height ?? 0,
      tokenRows,
      panelBottom: rect(panel)?.bottom ?? null,
      lastChildBottom: rect(panel?.lastElementChild ?? null)?.bottom ?? null,
      timeRangeToTopGrid: topGrid && timeRangeSection
        ? topGrid.getBoundingClientRect().top - timeRangeSection.getBoundingClientRect().bottom
        : null,
      topGridToDbSection: topGrid && dbSection
        ? dbSection.getBoundingClientRect().top - topGrid.getBoundingClientRect().bottom
        : null,
    }
  })
}

interface TrendsMetrics {
  mainScrollHeight: number
  mainClientHeight: number
  mainBottom: number
  panelBottom: number | null
  gridBottom: number | null
  chartHeights: number[]
  headerHeights: number[]
  cardHeights: number[]
}

async function measureTrends(page: Page): Promise<TrendsMetrics> {
  return page.evaluate(() => {
    const main = document.querySelector('main') as HTMLElement
    const mainRect = main.getBoundingClientRect()
    const panel = document.querySelector('[data-testid="trends-panel"]')
    const grid = document.querySelector('[data-testid="trends-grid"]')
    return {
      mainScrollHeight: main.scrollHeight,
      mainClientHeight: main.clientHeight,
      mainBottom: mainRect.bottom,
      panelBottom: panel ? panel.getBoundingClientRect().bottom : null,
      gridBottom: grid ? grid.getBoundingClientRect().bottom : null,
      chartHeights: panel
        ? Array.from(panel.querySelectorAll('.recharts-responsive-container')).map(
            (c) => c.getBoundingClientRect().height,
          )
        : [],
      headerHeights: grid
        ? Array.from(grid.children).map((card) => card.firstElementChild?.getBoundingClientRect().height ?? 0)
        : [],
      cardHeights: grid ? Array.from(grid.children).map((card) => card.getBoundingClientRect().height) : [],
    }
  })
}

test.describe('仪表盘布局', () => {
  test('概览 @1280×800：8 卡 102px、顶部两列等高、Token 标签完整、底部间隙 ≥16', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await openDashboard(page)
    await expect(page.getByText('所选范围 Token 合计')).toBeVisible()

    const m = await measureOverview(page)
    expect(m.mainScrollHeight, '概览在 1280×800 不应产生纵向滚动').toBeLessThanOrEqual(m.mainClientHeight)

    // 1. 8 张概览卡片统一 102px
    expect(m.cardHeights, '概览卡片数量应为 8（上 2×2 + 下 4）').toHaveLength(8)
    m.cardHeights.forEach((h, i) => {
      expect(Math.abs(h - 102), `第 ${i + 1} 张概览卡片高度=${h}px（应 102px）`).toBeLessThanOrEqual(0.5)
    })

    // 2. 顶部两列等高：左 2×2 = 220，右 Token 卡片 = 220（外加一致的标题行）
    expect(m.columnHeights, '未量到概览顶部两列').toHaveLength(2)
    const [left, right] = m.columnHeights
    expect(Math.abs(left - right), `概览顶部两列不等高：左=${left}px，右=${right}px`).toBeLessThanOrEqual(1)
    expect(Math.abs(m.tokenCardHeight - 220), `Token 卡片高度=${m.tokenCardHeight}px（应 220px）`).toBeLessThanOrEqual(1)

    // 3. Token 指标单列 6 行，标签不截断 / 不重叠 / 不溢出
    expect(m.tokenRows, 'Token 指标应为 6 行').toHaveLength(6)
    expect(m.tokenRows.map((r) => r.label)).toEqual([
      '输入Token',
      '输出Token',
      '推理Token',
      '缓存读Token',
      '缓存写Token',
      '缓存命中率',
    ])
    // 单列布局：6 行共用同一左偏移，top 严格递增。
    const labelLefts = m.tokenRows.map((r) => r.left)
    expect(
      Math.max(...labelLefts) - Math.min(...labelLefts),
      `6 行 Token 指标左偏移不一致（疑似回归成多列）：${labelLefts.map((n) => Math.round(n)).join(',')}`,
    ).toBeLessThanOrEqual(1)
    for (let i = 1; i < m.tokenRows.length; i += 1) {
      expect(
        m.tokenRows[i].top,
        `第 ${i + 1} 行 Token 指标没有排在上一行下方（疑似回归成多列）`,
      ).toBeGreaterThan(m.tokenRows[i - 1].top)
    }
    for (const row of m.tokenRows) {
      expect(
        row.labelRight,
        `Token 指标「${row.label}」标签与数值重叠：label.right=${row.labelRight} value.left=${row.valueLeft}`,
      ).toBeLessThanOrEqual(row.valueLeft)
      expect(
        row.scrollWidth,
        `Token 指标「${row.label}」所在行横向溢出：scrollWidth=${row.scrollWidth} clientWidth=${row.clientWidth}`,
      ).toBeLessThanOrEqual(row.clientWidth + 1)
      expect(
        row.labelScrollWidth,
        `Token 指标「${row.label}」标签被截断：scrollWidth=${row.labelScrollWidth} clientWidth=${row.labelClientWidth}`,
      ).toBeLessThanOrEqual(row.labelClientWidth + 1)
    }

    // 4. 自然流式：最后区块距底部 ≥16（pb-4），面板底部 = 自然剩余
    expect(m.panelBottom, '未量到概览面板').not.toBeNull()
    expect(m.lastChildBottom, '未量到概览最后一个区块').not.toBeNull()
    const panelGap = m.mainBottom - (m.panelBottom as number)
    const lastChildGap = m.mainBottom - (m.lastChildBottom as number)
    expect(panelGap, '概览面板不应越过 main 底部').toBeGreaterThanOrEqual(0)
    expect(lastChildGap, `概览最后区块距底部过近：${lastChildGap}px（应 ≥16px）`).toBeGreaterThanOrEqual(16)
    expect(
      Math.abs(lastChildGap - panelGap - 16),
      `底部间隙应恰好是自然剩余 + pb-4：last=${lastChildGap} panel=${panelGap}`,
    ).toBeLessThanOrEqual(1)

    // 段间距保持 16 / 24，不被剩余高度拉伸
    expect(m.timeRangeToTopGrid, '未量到时间范围→顶部 grid 间距').not.toBeNull()
    expect(m.timeRangeToTopGrid as number).toBeGreaterThanOrEqual(12)
    expect(m.timeRangeToTopGrid as number).toBeLessThanOrEqual(20)
    expect(m.topGridToDbSection, '未量到顶部 grid→数据库概览间距').not.toBeNull()
    expect(m.topGridToDbSection as number).toBeGreaterThanOrEqual(20)
    expect(m.topGridToDbSection as number).toBeLessThanOrEqual(28)
  })

  test('概览：窗口变高底部间隙变大，窗口变矮出现滚动', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await openDashboard(page)
    await expect(page.getByText('所选范围 Token 合计')).toBeVisible()

    const m800 = await measureOverview(page)
    const gap800 = m800.mainBottom - (m800.lastChildBottom as number)
    expect(m800.mainScrollHeight).toBeLessThanOrEqual(m800.mainClientHeight)

    await page.setViewportSize({ width: 1440, height: 900 })
    const m900 = await measureOverview(page)
    const gap900 = m900.mainBottom - (m900.lastChildBottom as number)
    expect(m900.mainScrollHeight).toBeLessThanOrEqual(m900.mainClientHeight)
    expect(gap900, `窗口变高后底部间隙没有变大：800→${gap800}px，900→${gap900}px`).toBeGreaterThan(gap800)

    await page.setViewportSize({ width: 1280, height: 720 })
    const m720 = await measureOverview(page)
    expect(
      m720.mainScrollHeight,
      `窗口变矮后没有出现滚动：scrollHeight=${m720.mainScrollHeight} clientHeight=${m720.mainClientHeight}`,
    ).toBeGreaterThan(m720.mainClientHeight)
  })

  test('趋势 @1280×800：标题行等高、同排图表等高、图表拉伸填满 main', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await openDashboard(page)
    await page.getByRole('button', { name: /趋势/ }).click()
    const panel = page.getByTestId('trends-panel')
    await expect(panel).toBeVisible()
    // 四张趋势图都渲染出真实的 ResponsiveContainer 后才量布局
    await expect(panel.locator('.recharts-responsive-container')).toHaveCount(4)

    const m = await measureTrends(page)
    expect(m.panelBottom, '未量到趋势面板').not.toBeNull()
    expect(m.mainBottom - (m.panelBottom as number), '趋势面板底部没有贴齐 main 底部（允许 8px）').toBeLessThanOrEqual(8)
    expect(
      m.mainBottom - (m.gridBottom as number),
      '图表网格底部留白超过页面底部内边距（16px）+ 8px 容差',
    ).toBeLessThanOrEqual(24)
    expect(
      m.mainScrollHeight,
      `趋势在主区产生纵向滚动：scrollHeight=${m.mainScrollHeight} clientHeight=${m.mainClientHeight}`,
    ).toBeLessThanOrEqual(m.mainClientHeight)

    // 标题行统一 40px（min-h-10），否则同排图表会被标题行差异挤得不等高
    expect(m.headerHeights).toHaveLength(4)
    m.headerHeights.forEach((h, i) => {
      expect(Math.abs(h - 40), `第 ${i + 1} 张趋势卡标题行=${h}px（应 40px）`).toBeLessThanOrEqual(0.5)
    })

    // 同排等高：Token/成本（0/1）、会话/消息（2/3）
    expect(m.chartHeights).toHaveLength(4)
    expect(
      Math.abs(m.chartHeights[0] - m.chartHeights[1]),
      `Token/成本趋势不等高：${m.chartHeights[0]}px vs ${m.chartHeights[1]}px`,
    ).toBeLessThanOrEqual(1)
    expect(
      Math.abs(m.chartHeights[2] - m.chartHeights[3]),
      `会话/消息趋势不等高：${m.chartHeights[2]}px vs ${m.chartHeights[3]}px`,
    ).toBeLessThanOrEqual(1)
    m.chartHeights.forEach((h, i) => {
      // 严格大于 160：旧的固定 h-40 正好是 160，必须让它失败；同时守住最小高度
      expect(h, `第 ${i + 1} 张趋势图没有随容器拉伸（固定 h-40 会正好 160px，必须 >160）`).toBeGreaterThan(160)
    })
  })

  test('趋势 @1440×900：同排保持等高并随窗口继续拉伸', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openDashboard(page)
    await page.getByRole('button', { name: /趋势/ }).click()
    const panel = page.getByTestId('trends-panel')
    await expect(panel.locator('.recharts-responsive-container')).toHaveCount(4)

    const m = await measureTrends(page)
    expect(m.chartHeights).toHaveLength(4)
    expect(Math.abs(m.chartHeights[0] - m.chartHeights[1])).toBeLessThanOrEqual(1)
    expect(Math.abs(m.chartHeights[2] - m.chartHeights[3])).toBeLessThanOrEqual(1)
    m.chartHeights.forEach((h, i) => {
      expect(h, `第 ${i + 1} 张趋势图在 1440×900 下没有拉伸：${h}px`).toBeGreaterThan(160)
    })
  })

  test('趋势（无数据）：空态下同样填满，不留大块空白', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await openDashboard(page, { withTrendData: false })
    await page.getByRole('button', { name: /趋势/ }).click()
    await expect(page.getByTestId('trends-panel')).toBeVisible()
    await expect(page.getByText('暂无Token趋势数据')).toBeVisible()

    const m = await measureTrends(page)
    expect(m.panelBottom, '未量到趋势面板').not.toBeNull()
    expect(m.mainBottom - (m.panelBottom as number), '空态下趋势面板底部没有贴齐 main 底部（允许 8px）').toBeLessThanOrEqual(8)
    expect(
      m.mainBottom - (m.gridBottom as number),
      '空态图表网格底部离 main 底部过远（应 ≤ 页面内边距 16px + 8px 容差）',
    ).toBeLessThanOrEqual(24)
    expect(
      m.mainScrollHeight,
      `空态趋势在主区产生纵向滚动：scrollHeight=${m.mainScrollHeight} clientHeight=${m.mainClientHeight}`,
    ).toBeLessThanOrEqual(m.mainClientHeight)
  })

  test('切换 Tab：趋势面板保活但隐藏', async ({ page }) => {
    await openDashboard(page)
    await page.getByRole('button', { name: /趋势/ }).click()
    const panel = page.getByTestId('trends-panel')
    await expect(panel).toBeVisible()

    await page.getByRole('button', { name: /统计/ }).click()
    await expect(panel).toBeAttached()
    await expect(panel).toBeHidden()

    await page.getByRole('button', { name: /趋势/ }).click()
    await expect(panel).toBeVisible()
  })
})

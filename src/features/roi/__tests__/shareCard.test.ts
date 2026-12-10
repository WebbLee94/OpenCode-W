/**
 * 分享卡纯逻辑测试：
 * - 白名单投影：输入里的标题 / 路径 / 目录 / agent / 错误原文不进入模型；
 * - 覆盖率与成功率来源（记录值 / 推断值）格式化；
 * - 失败与模型 Top 3 的合并、排序、去斜杠与截断；
 * - `assertNoSensitiveText` 对 `ses_`、路径、敏感字段名抛错并列出命中项；
 * - SVG 结构与 1080 × 1350 尺寸；
 * - PNG 管线在 jsdom 下用 mock 覆盖成功、canvas 不可用与断言先行。
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RoiSnapshot } from '@shared/types'
import {
  assertNoSensitiveText,
  buildShareCardModel,
  buildShareCardSvg,
  renderShareCardPng,
  SHARE_CARD_HEIGHT,
  SHARE_CARD_WIDTH,
} from '../share/shareCard'
import {
  coverage,
  makeCost,
  makeErrors,
  makeLatency,
  makeModelRow,
  makeSnapshot,
  percentiles,
} from './fixtures'

const MODEL_KEYS = [
  'failedTop3',
  'failedWaste',
  'generatedAt',
  'messages',
  'modelsTop3',
  'resultCoverage',
  'scopeLabel',
  'sessions',
  'subagentShare',
  'successRate',
  'successSource',
  'totalCost',
  'ttftCoverage',
  'ttftP50',
  'ttftP90',
  'windowLabel',
]

/** 带失败类型、模型、成本与延迟的完整快照，供 SVG / PNG 测试复用。 */
function richModel() {
  return buildShareCardModel(
    makeSnapshot({
      errors: makeErrors({
        byType: [
          { kind: 'server', count: 3, sessions: 2, lastSeenMs: 0 },
          { kind: 'quota', count: 5, sessions: 3, lastSeenMs: 0 },
        ],
      }),
      latency: makeLatency({
        ttft: percentiles({ p50: 2100, p90: 4200 }),
        ttftCoverage: coverage(7204, 8574),
      }),
      cost: makeCost({
        total: 12.34,
        failedWaste: 4.2,
        subagent: { amount: 1.482, shareOfAll: 0.12, inScope: false },
      }),
      models: [
        makeModelRow({
          provider: 'anthropic',
          model: 'claude-sonnet-4.5',
          messages: 500,
          cost: 10,
        }),
        makeModelRow({ provider: 'openai', model: 'gpt-5/codex', messages: 900, cost: 5 }),
      ],
    }),
    '近 30 天 · 2026-11-10 – 2026-12-09',
  )
}

describe('buildShareCardModel', () => {
  it('share_card_whitelist_blocks_sensitive_fields', () => {
    const snapshot = {
      ...makeSnapshot(),
      sessions: [{ title: 'secret project', directory: '/Users/me/secret' }],
      agent: 'secret-agent',
      errorMessage: 'secret error message',
    } as unknown as RoiSnapshot

    const model = buildShareCardModel(snapshot, '近 30 天')
    const serialized = JSON.stringify(model)

    expect(serialized).not.toContain('secret')
    expect(serialized).not.toContain('/Users/')
    expect(serialized).not.toContain('secret-agent')
    expect(Object.keys(model).sort()).toEqual(MODEL_KEYS)
  })

  it('projects whitelisted metrics with coverage strings', () => {
    const model = buildShareCardModel(
      makeSnapshot(),
      '近 30 天 · 2026-11-10 – 2026-12-09',
    )

    expect(model.windowLabel).toBe('近 30 天 · 2026-11-10 – 2026-12-09')
    expect(model.scopeLabel).toBe('范围：仅主会话')
    // 本地时区相关：只断言格式，不写死时区。
    expect(model.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    expect(model.sessions).toBe(68)
    expect(model.messages).toBe(8574)
    expect(model.resultCoverage).toBe('68 / 68（100%）')
    expect(model.ttftCoverage).toBe('7,204 / 8,574（84%）')
    expect(model.successSource).toBe('recorded')
    expect(model.successRate).toBeCloseTo(66 / 68)
    expect(model.ttftP50).toBe(2100)
    expect(model.ttftP90).toBe(4200)
  })

  it('labels the all-sessions scope as matching the dashboard', () => {
    const model = buildShareCardModel(
      makeSnapshot({
        scope: {
          mode: 'all',
          rootSessions: 367,
          subagentSessions: 6352,
          countedSessions: 6719,
          messages: 100000,
        },
      }),
      '近 30 天',
    )

    expect(model.scopeLabel).toBe('范围：含子代理（与仪表盘一致）')
  })

  it('falls back to the inferred success rate when recorded coverage is low', () => {
    const model = buildShareCardModel(
      makeSnapshot({
        outcomes: {
          recorded: coverage(2, 10),
          inferred: coverage(10, 10),
          recordedCounts: { succeeded: 2, failed: 0, interrupted: 0, unfinished: 0 },
          inferredCounts: { succeeded: 8, failed: 2, interrupted: 0, unfinished: 0 },
        },
      }),
      '近 30 天',
    )

    expect(model.successSource).toBe('inferred')
    expect(model.successRate).toBeCloseTo(0.8)
  })

  it('merges failure kinds, sorts by count and keeps the top 3', () => {
    const model = buildShareCardModel(
      makeSnapshot({
        errors: makeErrors({
          byType: [
            { kind: 'server', count: 3, sessions: 2, lastSeenMs: 0 },
            { kind: 'unknown', count: 2, sessions: 1, lastSeenMs: 0 },
            { kind: 'quota', count: 5, sessions: 3, lastSeenMs: 0 },
            { kind: 'transport', count: 1, sessions: 1, lastSeenMs: 0 },
          ],
        }),
      }),
      '近 30 天',
    )

    expect(model.failedTop3).toEqual([
      { kind: '额度或频率限制', count: 5 },
      { kind: '服务端错误', count: 3 },
      { kind: '其他错误', count: 2 },
    ])
  })

  it('formats model names as provider · model without slashes', () => {
    const model = buildShareCardModel(
      makeSnapshot({
        models: [
          makeModelRow({ provider: 'openai', model: 'gpt-5/codex', messages: 900 }),
          makeModelRow({ provider: 'anthropic', model: 'claude-sonnet-4.5', messages: 500 }),
          makeModelRow({ provider: 'meta', model: 'llama-3/70b', messages: 300 }),
          makeModelRow({ provider: 'x', model: 'm', messages: 100 }),
        ],
      }),
      '近 30 天',
    )

    expect(model.modelsTop3).toEqual([
      'openai · gpt-5-codex',
      'anthropic · claude-sonnet-4.5',
      'meta · llama-3-70b',
    ])
    expect(model.modelsTop3.every((name) => !name.includes('/'))).toBe(true)
  })
})

describe('assertNoSensitiveFields', () => {
  it('rejects ses_ prefix and paths in svg', () => {
    expect(() => assertNoSensitiveText('<text>ses_abc</text>')).toThrow(/ses_/)
    expect(() => assertNoSensitiveText('<text>/Users/me</text>')).toThrow(/\/Users\//)
    expect(() => assertNoSensitiveText('<text>C:\\Users\\me</text>')).toThrow(/C:\\/)
    expect(() => assertNoSensitiveText('<text>~/secret</text>')).toThrow(/~/)
    expect(() => assertNoSensitiveText('<text>src/features/roi</text>')).toThrow(/路径串/)
  })

  it('rejects sensitive field names and URLs', () => {
    expect(() => assertNoSensitiveText('{"title":"secret"}')).toThrow(/敏感字段名/)
    expect(() => assertNoSensitiveText('{"message":"boom"}')).toThrow(/敏感字段名/)
    expect(() => assertNoSensitiveText('https://example.com/a/b')).toThrow(/URL/)
  })

  it('lists every hit in the error message', () => {
    let message = ''
    try {
      assertNoSensitiveText('ses_abc /Users/me')
    } catch (error) {
      message = (error as Error).message
    }

    expect(message).toContain('ses_')
    expect(message).toContain('/Users/')
  })

  it('allows plain summary text and the svg namespace', () => {
    expect(() =>
      assertNoSensitiveText(
        '<svg xmlns="http://www.w3.org/2000/svg"><text>近 30 天 · 68 / 68（100%） · 2.1s / 4.2s</text></svg>',
      ),
    ).not.toThrow()
  })
})

describe('buildShareCardSvg', () => {
  it('renders a 1080 × 1350 card with only whitelisted values', () => {
    const model = richModel()
    const svg = buildShareCardSvg(model)

    expect(svg).toContain(`width="${SHARE_CARD_WIDTH}"`)
    expect(svg).toContain(`height="${SHARE_CARD_HEIGHT}"`)
    expect(svg).toContain('ROI 摘要')
    expect(svg).toContain(model.windowLabel)
    expect(svg).toContain(model.scopeLabel)
    expect(svg).toContain('68 个会话 · 8,574 条消息')
    expect(svg).toContain('68 / 68（100%）')
    expect(svg).toContain('7,204 / 8,574（84%）')
    expect(svg).toContain('2.1s / 4.2s')
    expect(svg).toContain('$12.34')
    expect(svg).toContain('子代理占 12%')
    expect(svg).toContain('$4.20')
    expect(svg).toContain('额度或频率限制')
    expect(svg).toContain('anthropic · claude-sonnet-4.5')
    expect(svg).toContain('openai · gpt-5-codex')
    expect(svg).not.toContain('ses_')
    expect(() => assertNoSensitiveText(svg)).not.toThrow()
  })

  it('shows empty-state lines when there is nothing to rank', () => {
    const svg = buildShareCardSvg(
      buildShareCardModel(makeSnapshot(), '近 30 天'),
    )

    expect(svg).toContain('本范围没有失败记录')
    expect(svg).toContain('本范围没有模型记录')
  })

  it('refuses to render a card whose label contains sensitive text', () => {
    expect(() =>
      buildShareCardSvg({ ...richModel(), windowLabel: '/Users/me/secret' }),
    ).toThrow(/\/Users\//)
  })
})

describe('renderShareCardPng', () => {
  const originalCreateObjectURL = URL.createObjectURL
  const originalRevokeObjectURL = URL.revokeObjectURL

  class FakeImage {
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    private source = ''

    get src(): string {
      return this.source
    }

    set src(value: string) {
      this.source = value
      queueMicrotask(() => this.onload?.())
    }
  }

  function stubObjectUrl(): void {
    Object.assign(URL, {
      createObjectURL: vi.fn(() => 'blob:share-card'),
      revokeObjectURL: vi.fn(),
    })
  }

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    const statics = URL as unknown as Record<string, unknown>
    if (originalCreateObjectURL) statics.createObjectURL = originalCreateObjectURL
    else delete statics.createObjectURL
    if (originalRevokeObjectURL) statics.revokeObjectURL = originalRevokeObjectURL
    else delete statics.revokeObjectURL
  })

  it('resolves a PNG blob through Image → canvas → toBlob', async () => {
    const png = new Blob(['png'], { type: 'image/png' })
    const drawImage = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D)
    const toBlob = vi.fn((callback: BlobCallback) => callback(png))
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(toBlob)
    stubObjectUrl()
    vi.stubGlobal('Image', FakeImage)

    await expect(renderShareCardPng(richModel())).resolves.toBe(png)

    expect(drawImage).toHaveBeenCalledWith(
      expect.anything(),
      0,
      0,
      SHARE_CARD_WIDTH,
      SHARE_CARD_HEIGHT,
    )
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/png')
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:share-card')
  })

  it('rejects when the 2d context is unavailable', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    stubObjectUrl()
    vi.stubGlobal('Image', FakeImage)

    await expect(renderShareCardPng(richModel())).rejects.toThrow(/canvas/)
  })

  it('asserts the card text before touching canvas', async () => {
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    const createObjectURL = vi.fn(() => 'blob:share-card')
    Object.assign(URL, { createObjectURL })

    await expect(
      renderShareCardPng({ ...richModel(), windowLabel: 'ses_abc' }),
    ).rejects.toThrow(/敏感/)

    expect(getContext).not.toHaveBeenCalled()
    expect(createObjectURL).not.toHaveBeenCalled()
  })
})

/**
 * 区块级断言：低覆盖才并列推断值、样本不足不参与排序、用户语言（无内部字段名）。
 *
 * 文案是「逐字」要求，但视觉强调（<strong>）会把一句话拆成多个文本节点，
 * 因此逐字断言统一检查容器的 textContent。
 */

import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import OutcomeBlock from '../blocks/OutcomeBlock'
import LatencyBlock from '../blocks/LatencyBlock'
import {
  coverage,
  makeErrors,
  makeLatency,
  makeModelLatency,
  makeOutcomes,
  percentiles,
} from './fixtures'

afterEach(() => {
  cleanup()
})

function textOf(container: HTMLElement): string {
  return container.textContent ?? ''
}

describe('OutcomeBlock', () => {
  it('shows two success numbers only below 50% coverage', () => {
    const { container, rerender } = render(
      <OutcomeBlock
        outcomes={makeOutcomes({ recorded: coverage(68, 68), inferred: coverage(68, 68) })}
        errors={makeErrors()}
      />,
    )
    expect(screen.queryAllByText(/推断值/)).toHaveLength(0)

    rerender(
      <OutcomeBlock
        outcomes={makeOutcomes({
          recorded: coverage(98, 367),
          inferred: coverage(367, 367),
          recordedCounts: { succeeded: 84, failed: 11, interrupted: 3, unfinished: 0 },
          inferredCounts: { succeeded: 334, failed: 12, interrupted: 3, unfinished: 18 },
        })}
        errors={makeErrors()}
      />,
    )
    expect(screen.getAllByText(/推断值/).length).toBeGreaterThan(0)
    // 两个数字都带样本与覆盖，不是裸比例。
    expect(textOf(container)).toContain('样本 98 / 367 会话 · 覆盖 27%')
  })

  it('shows the low-coverage warning with the exact copy', () => {
    const { container } = render(
      <OutcomeBlock
        outcomes={makeOutcomes({ recorded: coverage(98, 367), inferred: coverage(367, 367) })}
        errors={makeErrors()}
      />,
    )
    expect(textOf(container)).toContain(
      '记录值只覆盖 27% 的会话：OpenCode 从 2.4.x 起才记录结果；更早会话为推断值，两个数字不要混读。',
    )
  })

  it('renders the inference rule in the footnote verbatim', () => {
    const { container } = render(<OutcomeBlock outcomes={makeOutcomes()} errors={makeErrors()} />)
    expect(textOf(container)).toContain(
      '推断规则：无记录时看会话最后一条回复——正常结束（含工具调用）为完成；有错误或异常结束为失败；被中断为中断；没有结束标记为未结束。',
    )
  })

  it('shows Unavailable instead of a 0% success rate when idle_outcome is missing', () => {
    const { container } = render(
      <OutcomeBlock
        outcomes={makeOutcomes({ recorded: coverage(0, 68), inferred: coverage(68, 68) })}
        errors={makeErrors()}
        unavailable={[
          { metric: 'outcomes.recorded', reason: '该 OpenCode 版本不记录会话结果' },
        ]}
      />,
    )
    expect(textOf(container)).toContain('当前 OpenCode 版本不提供此数据')
    expect(textOf(container)).toContain('该 OpenCode 版本不记录会话结果')
    // 推断值仍然可用，且没有 0% 的记录值。
    expect(textOf(container)).toContain('推断值')
    expect(textOf(container)).not.toContain('记录值')
  })

  it('renders the 14-day trend with a text alternative', () => {
    render(
      <OutcomeBlock
        outcomes={makeOutcomes()}
        errors={makeErrors({
          total: 5,
          byDay: [
            { date: '2026-11-26', count: 0 },
            { date: '2026-11-27', count: 5 },
          ],
        })}
      />,
    )
    const chart = screen.getByRole('img')
    expect(chart.getAttribute('aria-label')).toContain('最近 14 天错误趋势')
    expect(chart.getAttribute('aria-label')).toContain('2026-11-27 5 次')
  })
})

describe('LatencyBlock', () => {
  it('keeps insufficient model samples out of the fastest-model ranking', () => {
    render(
      <LatencyBlock
        latency={makeLatency({
          byModel: [
            makeModelLatency({
              model: 'small-sample',
              sample: 5,
              sampleInsufficient: true,
              ttft: percentiles({ p50: 100, sample: 5 }),
            }),
            makeModelLatency({
              model: 'large-sample',
              sample: 100,
              sampleInsufficient: false,
              ttft: percentiles({ p50: 9000, sample: 100 }),
            }),
          ],
        })}
      />,
    )

    const rows = screen.getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    // 即使 P50 更小，样本不足的行也排在后面。
    expect(rows[0].textContent).toContain('large-sample')
    expect(rows[1].textContent).toContain('small-sample')
    expect(rows[1].textContent).toContain('样本不足（5 条消息，少于 20）')
    expect(rows[1].textContent).not.toContain('P50')
  })

  it('shows the TTFT coverage with sample and data start date', () => {
    const { container } = render(<LatencyBlock latency={makeLatency()} />)
    expect(textOf(container)).toContain(
      '首 token 覆盖 7,204 / 8,574 条消息（84%）· OpenCode 2.4.x 起记录首 token 时间（本机数据自 2026-11-17 起）',
    )
  })

  it('does not give percentile numbers when the TTFT sample is insufficient', () => {
    const { container } = render(
      <LatencyBlock latency={makeLatency({ ttft: percentiles({ p50: 9999, sample: 3 }) })} />,
    )
    expect(textOf(container)).not.toContain('10.0')
    expect(screen.getAllByText('样本不足').length).toBeGreaterThan(0)
  })
})

describe('user language', () => {
  it('never leaks internal field or table names', () => {
    const { container } = render(
      <div>
        <OutcomeBlock
          outcomes={makeOutcomes({
            recorded: coverage(98, 367),
            inferred: coverage(367, 367),
            recordedCounts: { succeeded: 84, failed: 11, interrupted: 3, unfinished: 0 },
            inferredCounts: { succeeded: 334, failed: 12, interrupted: 3, unfinished: 18 },
          })}
          errors={makeErrors({
            total: 110,
            byType: [
              { kind: 'server', count: 110, sessions: 13, lastSeenMs: Date.UTC(2026, 11, 9) },
            ],
            byDay: [{ date: '2026-12-09', count: 110 }],
            retries: { autoRetries: 12, resumeSessions: 2, resumeAttempts: 3 },
          })}
          unavailable={[
            { metric: 'errors.retries', reason: '该 OpenCode 版本不记录会话恢复次数' },
          ]}
        />
        <LatencyBlock
          latency={makeLatency({
            byModel: [
              makeModelLatency({ model: 'm1', sample: 3, sampleInsufficient: true }),
              makeModelLatency({ model: 'm2', sample: 200 }),
            ],
          })}
        />
      </div>,
    )

    const text = textOf(container)
    const forbidden = [
      'idle_outcome',
      'recorded_counts',
      'recordedCounts',
      'inferred_counts',
      'inferredCounts',
      'session_v2',
      'session_message',
      'firstToken',
      'ttft_coverage',
      'ttftCoverage',
      'dataSinceMs',
      'sample_insufficient',
      'sampleInsufficient',
      'fallback_sessions',
      'json_extract',
      'by_outcome',
      'byDay',
      'retries',
    ]
    for (const name of forbidden) {
      expect(text).not.toContain(name)
    }
    // 用户语言出现。
    expect(text).toContain('服务端错误')
    expect(text).toContain('记录值')
    expect(text).toContain('推断值')
  })
})

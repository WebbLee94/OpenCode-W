/**
 * 成本与 variant 区块：子代理文案随范围切换、四分片可加总、免费/无用量分行、
 * variant 样本不足不给结论。
 */

import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import CostBlock from '../blocks/CostBlock'
import VariantsBlock from '../blocks/VariantsBlock'
import { coverage, makeCost, makeModelRow, makeVariantRow } from './fixtures'

afterEach(() => {
  cleanup()
})

function textOf(container: HTMLElement): string {
  return container.textContent ?? ''
}

const FOUR_SLICES = [
  { outcome: 'succeeded', amount: 24.5, share: 24.5 / 28.64 },
  { outcome: 'failed', amount: 1.42, share: 1.42 / 28.64 },
  { outcome: 'interrupted', amount: 0.4, share: 0.4 / 28.64 },
  { outcome: 'unfinished', amount: 2.32, share: 2.32 / 28.64 },
]

describe('CostBlock', () => {
  it('switches the subagent line copy with inScope', () => {
    const { rerender } = render(
      <CostBlock cost={makeCost({ subagent: { amount: 7.96, shareOfAll: 0.22, inScope: false } })} />,
    )
    expect(screen.getByText(/另有子代理/)).toBeTruthy()
    expect(screen.getByText(/占全部成本 22%/)).toBeTruthy()

    rerender(
      <CostBlock cost={makeCost({ subagent: { amount: 7.96, shareOfAll: 0.22, inScope: true } })} />,
    )
    expect(screen.getByText(/其中子代理/)).toBeTruthy()
    expect(screen.queryByText(/另有子代理/)).toBeNull()
    expect(screen.getByText(/（22%）/)).toBeTruthy()
  })

  it('renders four mutually exclusive slices that add up to the total', () => {
    const cost = makeCost({ total: 28.64, byOutcome: FOUR_SLICES })
    const sliceSum = cost.byOutcome.reduce((sum, slice) => sum + slice.amount, 0)
    expect(Math.abs(sliceSum - cost.total)).toBeLessThan(1e-9)

    const { container } = render(<CostBlock cost={cost} />)
    const widths = Array.from(container.querySelectorAll<HTMLElement>('[data-cost-segment]')).map(
      (element) => Number.parseFloat(element.style.width),
    )
    expect(widths).toHaveLength(4)
    expect(widths.reduce((sum, width) => sum + width, 0)).toBeCloseTo(100, 6)

    // 图例四片齐全，文字替代含各段金额与合计。
    const text = textOf(container)
    for (const label of ['成功', '失败', '中断', '未结束']) expect(text).toContain(label)
    const bar = screen.getByRole('img')
    const label = bar.getAttribute('aria-label') ?? ''
    expect(label).toContain('成功 $24.50')
    expect(label).toContain('失败 $1.42')
    expect(label).toContain('中断 $0.40')
    expect(label).toContain('未结束 $2.32')
    expect(label).toContain('合计 $28.64')
  })

  it('keeps free/unbilled and unused messages as separate lines', () => {
    render(<CostBlock cost={makeCost({ freeMessages: 214, unusedMessages: 96 })} />)
    expect(screen.getAllByText(/免费或未计费/).length).toBeGreaterThan(0)
    expect(screen.getByText('214 条消息')).toBeTruthy()
    expect(screen.getAllByText(/无用量/).length).toBeGreaterThan(0)
    expect(screen.getByText('96 条消息')).toBeTruthy()
    // 语义说明不混用。
    expect(screen.getByText(/有 token 用量、成本为 0/)).toBeTruthy()
    expect(screen.getByText(/没有 token 也没有成本/)).toBeTruthy()
  })

  it('distinguishes failed waste from error message cost', () => {
    const { container } = render(
      <CostBlock cost={makeCost({ failedWaste: 1.42, errorMessageCost: 1.99 })} />,
    )
    const text = textOf(container)
    expect(text).toContain('失败浪费 $1.42')
    expect(text).toContain('出错消息成本 $1.99')
    expect(text).toContain('按消息计，与失败浪费含义不同')
  })

  it('shows the reconciliation hint only when sessions mismatch', () => {
    const { rerender } = render(<CostBlock cost={makeCost()} />)
    expect(screen.queryByText(/成本对账异常/)).toBeNull()

    rerender(
      <CostBlock
        cost={makeCost({
          reconciliation: {
            sessionSum: 1.7,
            messageSum: 1.5,
            delta: 0.2,
            sessionsChecked: 3,
            mismatchedSessions: 1,
            maxSessionDelta: 0.2,
          },
        })}
      />,
    )
    expect(screen.getByText(/成本对账异常/)).toBeTruthy()
    expect(screen.getByText(/\+\$0\.20/)).toBeTruthy()
  })

  it('does not produce NaN widths when the total is zero', () => {
    const { container } = render(
      <CostBlock
        cost={makeCost({
          total: 0,
          byOutcome: FOUR_SLICES.map((slice) => ({ ...slice, amount: 0 })),
        })}
      />,
    )
    expect(container.querySelectorAll('[data-cost-segment]')).toHaveLength(0)
    expect(textOf(container)).not.toContain('NaN')
  })
})

describe('VariantsBlock', () => {
  it('lists models by cost descending', () => {
    render(
      <VariantsBlock
        models={[
          makeModelRow({ model: 'cheap', cost: 1 }),
          makeModelRow({ model: 'expensive', cost: 9 }),
        ]}
        variants={[]}
      />,
    )
    const rows = screen.getAllByRole('listitem')
    expect(rows[0].textContent).toContain('expensive')
    expect(rows[1].textContent).toContain('cheap')
  })

  it('gives no success rate or latency conclusion for insufficient variants', () => {
    render(
      <VariantsBlock
        models={[makeModelRow({ model: 'm1', cost: 5 })]}
        variants={[
          makeVariantRow({ model: 'm1', variant: 'high', messages: 1656, successRate: 0.98, ttftP50: 2000, cost: 5.5 }),
          makeVariantRow({ model: 'm1', variant: 'fast', messages: 16, successRate: 0.5, ttftP50: 900, cost: 0.13, sampleInsufficient: true }),
        ]}
      />,
    )
    expect(screen.getByText(/成功率（消息级） 98%/)).toBeTruthy()
    expect(screen.queryByText(/成功率 50%/)).toBeNull()
    expect(screen.queryByText(/P50 0\.9s/)).toBeNull()
    expect(screen.getByText('样本不足（16 条消息，少于 20）')).toBeTruthy()
    // 成本与消息数仍然保留。
    expect(screen.getByText('$0.13')).toBeTruthy()
    expect(screen.getByText(/消息 16/)).toBeTruthy()
  })

  it('marks insufficient model samples without dropping cost', () => {
    render(
      <VariantsBlock
        models={[makeModelRow({ model: 'tiny', messages: 5, cost: 0.4, sampleInsufficient: true })]}
        variants={[]}
      />,
    )
    expect(screen.getByText('样本不足（5 条消息，少于 20）')).toBeTruthy()
    expect(screen.getByText('$0.40')).toBeTruthy()
  })

  it('shows only variants of the highest-cost model by default', () => {
    render(
      <VariantsBlock
        models={[makeModelRow({ model: 'top', cost: 9 }), makeModelRow({ model: 'low', cost: 1 })]}
        variants={[
          makeVariantRow({ model: 'top', variant: 'high', cost: 8 }),
          makeVariantRow({ model: 'low', variant: 'rare', cost: 0.5 }),
        ]}
      />,
    )
    expect(screen.getByText('high')).toBeTruthy()
    expect(screen.queryByText('rare')).toBeNull()
    expect(screen.getByText(/variant 对比 · top/)).toBeTruthy()
  })

  it('mentions variant fallback sessions in the footnote when present', () => {
    const { container } = render(
      <VariantsBlock models={[]} variants={[]} fallbackSessions={12} />,
    )
    expect(textOf(container)).toContain('本次有 12 个会话回退到会话级')
  })

  it('keeps recorded coverage visible for variants with outcomes', () => {
    render(
      <VariantsBlock
        models={[]}
        variants={[
          makeVariantRow({
            model: 'm1',
            variant: 'high',
            outcomes: coverage(20, 25),
            sampleInsufficient: false,
          }),
        ]}
      />,
    )
    expect(screen.getByText(/20 \/ 25 消息有 finish/)).toBeTruthy()
  })
})

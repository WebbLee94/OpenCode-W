/**
 * 工具可靠性与子代理区块：来源构成用用户语言、错误率分母不含运行中、
 * Top 10 截断、父会话 Top 5 带金额与子代理数。
 */

import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import ToolsBlock from '../blocks/ToolsBlock'
import SubagentsBlock from '../blocks/SubagentsBlock'
import { makeSubagents, makeTools } from './fixtures'

afterEach(() => {
  cleanup()
})

function textOf(container: HTMLElement): string {
  return container.textContent ?? ''
}

describe('ToolsBlock', () => {
  it('shows the source composition in user language without internal names', () => {
    const { container } = render(
      <ToolsBlock
        tools={makeTools({
          calls: 100,
          completed: 90,
          errors: 10,
          running: 1,
          errorRate: 0.1,
          sources: { newTable: 20, inline: 80 },
        })}
      />,
    )
    const text = textOf(container)
    expect(text).toContain(
      '来源构成：新表 20 次 / 内联正文 80 次；同一会话只取一种来源，避免重复计数。',
    )
    for (const forbidden of ['event', 'session_part', 'json_extract', 'by_tool', 'error_rate']) {
      expect(text).not.toContain(forbidden)
    }
  })

  it('uses completed + errors as the error-rate denominator and keeps running separate', () => {
    const { container } = render(
      <ToolsBlock
        tools={makeTools({
          calls: 100,
          completed: 90,
          errors: 10,
          running: 7,
          errorRate: 0.1,
          sources: { newTable: 20, inline: 80 },
        })}
      />,
    )
    const text = textOf(container)
    expect(text).toContain('10%')
    expect(text).toContain('10 次错误 / 100 次（已完成 + 错误）')
    expect(text).not.toContain('/ 107 次')
    expect(text).toContain('单列，不计入错误率')
    expect(text).toContain('7次')
  })

  it('renders at most 10 tool rows, each with calls and error rate', () => {
    const byTool = Array.from({ length: 12 }, (_, index) => ({
      name: `tool-${index}`,
      calls: 100 - index,
      errors: index,
      errorRate: index / 100,
    }))
    render(<ToolsBlock tools={makeTools({ byTool })} />)

    const rows = screen.getAllByRole('listitem')
    expect(rows).toHaveLength(10)
    expect(rows[0].textContent).toContain('tool-0')
    expect(rows[0].textContent).toContain('100 次')
    expect(screen.queryByText(/tool-11/)).toBeNull()
  })

  it('renders an em dash instead of a rate when there is no denominator', () => {
    const { container } = render(
      <ToolsBlock tools={makeTools({ completed: 0, errors: 0, running: 2 })} />,
    )
    expect(textOf(container)).toContain('0 次错误 / 0 次（已完成 + 错误）')
    expect(textOf(container)).toContain('—')
  })
})

describe('SubagentsBlock', () => {
  it('renders session count, cost share, max depth and parent rows', () => {
    const { container } = render(
      <SubagentsBlock
        subagents={makeSubagents({
          sessions: 1536,
          cost: 58.47,
          costShare: 0.239,
          maxDepth: 3,
          topParents: [
            { parentId: 'ses_aaaabbbbcccc', cost: 9.12, sessions: 8 },
            { parentId: 'short', cost: 4.5, sessions: 2 },
          ],
        })}
      />,
    )
    const text = textOf(container)
    expect(text).toContain('子代理会话')
    expect(text).toContain('1,536')
    expect(text).toContain('子代理成本')
    expect(text).toContain('$58.47')
    expect(text).toContain('占全部成本 24%')
    expect(text).toContain('最深嵌套')
    expect(text).toContain('3层')
    // 父会话只含 id 与金额：长 id 截断显示，短 id 原样。
    expect(text).toContain('ses_aaaabbbb…')
    expect(text).toContain('$9.12')
    expect(text).toContain('8 个子代理')
    expect(text).toContain('short')
    expect(text).toContain('$4.50')
  })

  it('still renders with no subagents (root scope has no hiding)', () => {
    const { container } = render(<SubagentsBlock subagents={makeSubagents()} />)
    const text = textOf(container)
    expect(text).toContain('子代理会话')
    expect(text).toContain('当前范围没有子代理成本。')
    // 口径脚注常显：成本始终单列。
    expect(text).toContain('子代理成本始终单列')
  })

  it('uses the scope-specific subagent copy in the footnote', () => {
    const { container } = render(<SubagentsBlock subagents={makeSubagents()} />)
    const text = textOf(container)
    expect(text).toContain('主会话口径下它不计入上方总额')
    expect(text).toContain('标注“其中子代理”')
  })
})

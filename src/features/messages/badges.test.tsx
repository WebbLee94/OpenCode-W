/**
 * 解析 Tab 徽标回归：
 *   - Part 类型使用中性表面 + Lucide 图标，不再按类型彩虹色、不再念 emoji
 *   - 工具状态与预览共用同一套中文标签，未知状态不是红色
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { PartTypeBadge, StatusBadge } from './badges'

afterEach(cleanup)

describe('PartTypeBadge', () => {
  it('已知类型用中性灰底，图标不进入可访问名', () => {
    render(<PartTypeBadge type="tool" />)
    const label = screen.getByText('tool')
    const badge = label.closest('span')
    expect(badge?.className).toContain('bg-gray-100')
    expect(badge?.className).toContain('text-gray-600')
    expect(badge?.textContent).toBe('tool')
  })

  it('未知类型显示原始 type，而不是空白', () => {
    render(<PartTypeBadge type="future-type" />)
    expect(screen.getByText('未知 (future-type)')).toBeTruthy()
  })
})

describe('StatusBadge', () => {
  const cases = [
    ['pending', '待执行', 'bg-gray-100'],
    ['running', '执行中', 'bg-blue-50'],
    ['completed', '完成', 'bg-emerald-50'],
    ['success', '完成', 'bg-emerald-50'],
    ['error', '失败', 'bg-red-50'],
    ['failed', '失败', 'bg-red-50'],
  ] as const

  for (const [status, label, className] of cases) {
    it(`${status} → ${label}`, () => {
      render(<StatusBadge status={status} />)
      const badge = screen.getByText(label).closest('span')
      expect(badge?.className).toContain(className)
      cleanup()
    })
  }

  it('未知状态显示「状态未知」且不使用红色', () => {
    render(<StatusBadge status="weird-state" />)
    const badge = screen.getByText('状态未知').closest('span')
    expect(badge?.className).toContain('bg-gray-100')
    expect(badge?.className).not.toContain('bg-red-')
  })
})

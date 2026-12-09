/**
 * SessionTable 清理入口回归：
 * 空态 / 错误态也必须保留「去清理向导」链接，
 * 不能只在有数据的成功头部里出现。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import SessionTable from './SessionTable'
import type { StorageSessionRow } from '@shared/types'

afterEach(cleanup)

const noop = vi.fn()

function renderTable(overrides: Partial<React.ComponentProps<typeof SessionTable>> = {}) {
  return render(
    <MemoryRouter>
      <SessionTable
        sessions={[]}
        loading={false}
        error={null}
        offset={0}
        total={0}
        onPrev={noop}
        onNext={noop}
        onOpenSession={noop}
        {...overrides}
      />
    </MemoryRouter>,
  )
}

const ROW: StorageSessionRow = {
  sessionId: 's1',
  title: '会话 1',
  projectId: 'p1',
  messageCount: 1,
  messageBytes: 1024,
  partBytes: 0,
  reclaimableBytes: 1024,
  archiveBytes: 0,
  lastActive: 0,
}

function expectCleanupLink() {
  const link = screen.getByRole('link', { name: '去清理向导' })
  expect(link.getAttribute('href')).toBe('/cleanup')
}

describe('SessionTable 清理入口', () => {
  it('空态仍显示去清理向导链接', () => {
    renderTable()
    expect(screen.getByText('这个项目下暂无会话')).toBeTruthy()
    expectCleanupLink()
  })

  it('错误态仍显示去清理向导链接', () => {
    renderTable({ error: '数据库未连接' })
    expect(screen.getByText('加载会话明细失败')).toBeTruthy()
    expect(screen.getByText('数据库未连接')).toBeTruthy()
    expectCleanupLink()
  })

  it('成功头部保留去清理向导链接', () => {
    renderTable({ sessions: [ROW], total: 1 })
    expect(screen.getByText('会话明细')).toBeTruthy()
    expectCleanupLink()
  })
})

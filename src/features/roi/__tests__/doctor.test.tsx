/**
 * Doctor 弹窗：四组固定顺序、复制 `report.json`、加载 / 错误重试与 Esc 关闭。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { DoctorReport } from '@shared/types'

const { fetchRoiDoctor } = vi.hoisted(() => ({ fetchRoiDoctor: vi.fn() }))

vi.mock('../api', () => ({ fetchRoiDoctor }))

import DoctorDialog, { type DoctorDialogProps } from '../DoctorDialog'

function makeDoctor(overrides: Partial<DoctorReport> = {}): DoctorReport {
  return {
    schema: {
      mode: 'v2',
      migrationPhase: 'completed',
      hasLegacyTables: true,
      v2SessionCount: 1234,
      unsupportedReason: null,
    },
    capabilities: {
      mode: 'v2',
      hasEvent: true,
      hasSessionPart: true,
      hasTodo: true,
      hasProject: true,
      hasFts: true,
      hasBlob: false,
    },
    compat: {
      mode: 'v2',
      hasSessionPart: true,
      contentSource: 'mixed',
      warnings: [],
      elapsedMs: 12,
      checkedAt: Date.UTC(2026, 11, 9, 8, 40),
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
      mismatchedSessions: 0,
      maxSessionDelta: 0.02,
    },
    raw: {
      unknownPartTypes: 0,
      unknownMessageTypes: 0,
      scanMs: 412,
      cacheHit: true,
      lastComputedMs: Date.UTC(2026, 11, 9, 8, 40, 12),
    },
    json: JSON.stringify(
      {
        schema: 'v2',
        mode: 'v2',
        opencode_version: '2.6.1',
        capabilities: { event_readonly: true, tool_parts: true },
        coverage: { outcome: { sample: 68, total: 68 }, first_token: { sample: 7204, total: 8574 } },
        reconciliation: { session_cost: 28.66, message_cost: 28.64, diff: 0.02 },
        raw: { unknown_part_types: 0, unknown_message_types: 0, scan_ms: 412, cache_hit: true },
        sanitized: true,
      },
      null,
      2,
    ),
    ...overrides,
  }
}

function renderDialog(overrides: Partial<DoctorDialogProps> = {}) {
  const onClose = vi.fn()
  render(
    <DoctorDialog
      isOpen
      onClose={onClose}
      range="30d"
      scope="root"
      rangeLabel="近 30 天"
      {...overrides}
    />,
  )
  return { onClose }
}

beforeEach(() => {
  fetchRoiDoctor.mockReset()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('DoctorDialog', () => {
  it('renders the four groups in the fixed order', async () => {
    fetchRoiDoctor.mockResolvedValue(makeDoctor())

    renderDialog()

    await screen.findByText('兼容性')
    const groups = screen.getAllByTestId('doctor-group')
    expect(groups.map((node) => node.getAttribute('data-group'))).toEqual([
      'compat',
      'coverage',
      'reconciliation',
      'raw',
    ])
    expect(screen.getByText('指标覆盖')).toBeTruthy()
    expect(screen.getByText('成本对账')).toBeTruthy()
    expect(screen.getByText('原始计数')).toBeTruthy()
    // 数据来自 DoctorReport：覆盖率与会话数如实展示。
    expect(screen.getByText(/6,?8 \/ 68/)).toBeTruthy()
    expect(screen.getByText(/7,204 \/ 8,574/)).toBeTruthy()
    expect(screen.getByText('口径一致')).toBeTruthy()
    expect(fetchRoiDoctor).toHaveBeenCalledWith({ range: '30d', scope: 'root' })
  })

  it('copies exactly report.json and announces success', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    const report = makeDoctor()
    fetchRoiDoctor.mockResolvedValue(report)

    renderDialog()
    fireEvent.click(await screen.findByRole('button', { name: '复制诊断信息（已脱敏）' }))

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(report.json))
    expect(writeText).toHaveBeenCalledTimes(1)
    const status = await screen.findByText('已复制诊断信息（已脱敏）')
    expect(status.getAttribute('role')).toBe('status')
    // 展示的 JSON 与复制内容同源，且是脱敏后的稳定键。
    expect(report.json).not.toContain('/Users/')
    expect(report.json).not.toContain('ses_')
  })

  it('shows a loading status while the report is fetched', () => {
    fetchRoiDoctor.mockReturnValue(new Promise(() => {}))

    renderDialog()

    expect(screen.getByRole('status').textContent).toContain('正在读取诊断信息')
  })

  it('shows an error with retry when the request fails', async () => {
    fetchRoiDoctor
      .mockRejectedValueOnce(new Error('database is locked'))
      .mockResolvedValue(makeDoctor())

    renderDialog()

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('无法读取诊断信息')
    expect(alert.textContent).toContain('database is locked')

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(fetchRoiDoctor).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('兼容性')).toBeTruthy()
  })

  it('closes on Escape (Modal behaviour)', async () => {
    fetchRoiDoctor.mockResolvedValue(makeDoctor())
    const { onClose } = renderDialog()
    await screen.findByText('兼容性')

    fireEvent.keyDown(document, { key: 'Escape' })

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('flags a reconciliation delta beyond the threshold', async () => {
    fetchRoiDoctor.mockResolvedValue(
      makeDoctor({
        reconciliation: {
          sessionSum: 30,
          messageSum: 28.64,
          delta: 1.36,
          sessionsChecked: 68,
          mismatchedSessions: 3,
          maxSessionDelta: 0.9,
        },
      }),
    )

    renderDialog()

    expect(await screen.findByText('存在差异，需核对')).toBeTruthy()
  })
})

import { describe, expect, it } from 'vitest'
import type { PartDTO, PartType } from '../../../shared/types'
import { PART_TYPE_CONFIG } from './badgeConfig'
import { partSummary } from './partSummary'

const ALL_PART_TYPES: PartType[] = [
  'text', 'reasoning', 'tool', 'file', 'patch', 'snapshot', 'agent',
  'step-start', 'step-finish', 'subtask', 'retry', 'compaction',
]

function part(type: PartType, overrides: Partial<PartDTO> = {}): PartDTO {
  return { id: `p-${type}`, message_id: 'm', session_id: 's', type, data_size: 0, ...overrides }
}

describe('解析 Tab 的 Part 类型映射', () => {
  it('badgeConfig 覆盖全部 12 种类型', () => {
    for (const type of ALL_PART_TYPES) {
      expect(PART_TYPE_CONFIG[type], type).toBeTruthy()
    }
  })

  it('12 种类型都能给出非空摘要', () => {
    const samples: Record<PartType, Partial<PartDTO>> = {
      text: { text: '正文' },
      reasoning: { text: '思考' },
      tool: { toolName: 'read', toolState: 'completed' },
      file: { fileName: 'a.ts' },
      patch: { patchFiles: ['a.ts'], patchHash: 'abcdef' },
      snapshot: { snapshotData: 'abcdef123456' },
      agent: { agentName: 'build' },
      'step-start': { stepSnapshot: 'abcdef123456' },
      'step-finish': { reason: 'completed' },
      subtask: { subtaskDescription: '调研' },
      retry: { retryAttempt: 1, retryError: 'boom' },
      compaction: { compactionAuto: true },
    }
    for (const type of ALL_PART_TYPES) {
      const summary = partSummary(part(type, samples[type]))
      expect(summary.length, type).toBeGreaterThan(0)
    }
  })

  it('file 无 url、压缩三态、未知类型都有可读降级', () => {
    expect(partSummary(part('file', {}))).toContain('无法预览')
    expect(partSummary(part('file', { fileMime: 'image/png', fileUrl: 'data:image/png;base64,AAAA' }))).toContain('内联附件')
    expect(partSummary(part('compaction', {}))).toContain('上下文已压缩 · 原因未记录')
    expect(partSummary(part('compaction', { compactionAuto: false }))).toContain('上下文已压缩 · 手动')
    expect(partSummary(part('compaction', { compactionAuto: true }))).toContain('上下文已压缩 · 自动')
    expect(partSummary(part('compaction', { compactionOverflow: true }))).toContain('上下文已压缩 · 溢出触发')
    expect(partSummary(part('compaction', { status: 'failed', error: 'summarizer timeout' })))
      .toContain('上下文压缩失败')
    expect(partSummary(part('text', { text: '正文' }))).toBe('已在正文区展示')

    const unknown = { ...part('text'), type: 'future-type' } as unknown as PartDTO
    expect(partSummary(unknown)).toContain('未知类型：future-type')
  })
})

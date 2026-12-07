/**
 * 12 型 Part 渲染回归测试：
 *   - 每种类型至少渲染一次（真实字段组合）
 *   - 缺失字段降级、长输出、窄屏结构约束
 *   - 步骤时间线：单步骤省略头、多步骤轨道、>300 块摘要模式
 *   - user 消息的 file / agent / compaction 可见，且正文不重复
 *   - 展开控件对键盘/读屏暴露 aria-expanded / aria-controls
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { MessageDTO, MessageDetailDTO, PartDTO, PartType } from '../../../shared/types'
import { IPC_CHANNELS } from '../../../shared/ipc-channels'
import { renderPart } from './PartBubbles/registry'
import PartTimeline from './PartBubbles/PartTimeline'
import ConversationView from './ConversationView'

const { invokeSafe } = vi.hoisted(() => ({ invokeSafe: vi.fn() }))

vi.mock('@/lib/ipc', () => ({ invokeSafe }))

let seq = 0
function makePart(type: PartType, overrides: Partial<PartDTO> = {}): PartDTO {
  seq += 1
  return {
    id: `${type}-${seq}`,
    message_id: 'msg-1',
    session_id: 'ses-1',
    type,
    data_size: 0,
    ...overrides,
  }
}

function renderSingle(part: PartDTO) {
  return render(<div>{renderPart(part)}</div>)
}

afterEach(() => {
  cleanup()
  invokeSafe.mockReset()
  seq = 0
})

describe('12 型 Part 默认呈现', () => {
  it('text 进入阅读流，不套卡片标题', () => {
    renderSingle(makePart('text', { text: '这是正文内容' }))
    expect(screen.getByText('这是正文内容')).toBeTruthy()
    expect(screen.queryByText('Text')).toBeNull()
  })

  it('reasoning 默认折叠，展开按钮关联可访问内容节点', () => {
    renderSingle(makePart('reasoning', { text: '先分析一下', time: { start: 0, end: 1200 } }))
    expect(screen.getByText('思考')).toBeTruthy()
    expect(screen.queryByText('先分析一下')).toBeNull()

    const button = screen.getByRole('button', { name: '展开思考内容' })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    const contentId = button.getAttribute('aria-controls')
    expect(contentId && document.getElementById(contentId)).toBeTruthy()

    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(button.getAttribute('aria-label')).toBe('收起思考内容')
    expect(screen.getByText('先分析一下')).toBeTruthy()
  })

  it('tool 缺状态时显示“状态未知”，不伪装成完成', () => {
    renderSingle(makePart('tool', { toolName: 'read', input: '{"path":"a.ts"}' }))
    expect(screen.getByText('read')).toBeTruthy()
    expect(screen.getByText('状态未知')).toBeTruthy()
    expect(screen.queryByText('完成')).toBeNull()
  })

  it('tool 失败时默认展开错误，并截断超长错误', () => {
    const lines = Array.from({ length: 20 }, (_, i) => `错误 ${i + 1}`).join('\n')
    renderSingle(makePart('tool', { toolName: 'bash', toolState: 'error', error: lines }))
    expect(screen.getByText('失败')).toBeTruthy()
    expect(screen.getByText(/错误 1/)).toBeTruthy()
    expect(screen.getByText(/展开完整错误（共 20 行）/)).toBeTruthy()
    expect(screen.queryByText(/错误 20/)).toBeNull()
  })

  it('file 无 url 时给出可读降级，不返回空', () => {
    renderSingle(makePart('file', { fileName: '报告.pdf', fileMime: 'application/pdf' }, ))
    expect(screen.getByText('报告.pdf')).toBeTruthy()
    expect(screen.getByText('无法预览')).toBeTruthy()
  })

  it('file 图片使用响应式缩略图（窄屏 56px / 常规 72px）', () => {
    renderSingle(makePart('file', {
      fileName: '截图.png',
      fileMime: 'image/png',
      fileUrl: 'asset://localhost/shot.png',
    }))
    const img = screen.getByAltText('截图.png') as HTMLImageElement
    expect(img.className).toContain('h-14')
    expect(img.className).toContain('w-14')
    expect(img.className).toContain('md:h-[72px]')
    expect(img.className).toContain('md:w-[72px]')
  })

  it('file 的 data:image 直接渲染缩略图，alt/title 不含 base64', () => {
    const url = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB'
    const { container } = renderSingle(makePart('file', { fileMime: 'image/png', fileUrl: url }))
    const img = container.querySelector('img') as HTMLImageElement
    expect(img).toBeTruthy()
    expect(img.getAttribute('src')).toBe(url)
    expect(img.getAttribute('alt')).toBe('内联附件')
    expect(img.getAttribute('alt')).not.toContain('base64')
    expect(img.className).toContain('h-14')
    expect(img.className).toContain('md:h-[72px]')
    // 内联图片不产生包含 base64 的链接
    expect(screen.queryByRole('link')).toBeNull()
    const titled = container.querySelector('[title]')
    expect(titled?.getAttribute('title') || '').not.toContain('base64')
  })

  it('非图片 data URI 回落内联附件 + MIME + 大小，不渲染链接', () => {
    renderSingle(makePart('file', {
      fileMime: 'text/plain',
      fileUrl: 'data:text/plain;base64,SGVsbG8=',
    }))
    expect(screen.getByText('内联附件')).toBeTruthy()
    expect(screen.getByText(/text\/plain/)).toBeTruthy()
    expect(screen.getByText('无法预览')).toBeTruthy()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('超过 4MB 的 data:image 不注入 DOM，显示无法预览', () => {
    const url = 'data:image/png;base64,' + 'A'.repeat(5_600_000)
    const { container } = renderSingle(makePart('file', { fileMime: 'image/png', fileUrl: url }))
    expect(screen.getByText('无法预览')).toBeTruthy()
    expect(container.querySelector('img')).toBeNull()
  })

  it('内联图片加载失败时显示文件名与失败提示，不显示破图', () => {
    const { container } = renderSingle(makePart('file', {
      fileName: '截图.png',
      fileMime: 'image/png',
      fileUrl: 'data:image/png;base64,iVBORw0KGgo=',
    }))
    const img = container.querySelector('img') as HTMLImageElement
    fireEvent.error(img)
    expect(screen.getByText('截图.png')).toBeTruthy()
    expect(screen.getByText('图片加载失败')).toBeTruthy()
    expect(container.querySelector('img')).toBeNull()
  })

  it('patch 显示文件数量，折叠文件列表', () => {
    renderSingle(makePart('patch', { patchHash: 'abcdef1234567890', patchFiles: ['a.ts', 'b.ts'] }))
    expect(screen.getByText('修改 2 个文件')).toBeTruthy()
    expect(screen.queryByText('a.ts')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '展开修改的 2 个文件' }))
    expect(screen.getByText('a.ts')).toBeTruthy()
  })

  it('snapshot 只显示「快照」，完整哈希留在 title', () => {
    renderSingle(makePart('snapshot', { snapshotData: 'abcdef1234567890' }))
    const chip = screen.getByTitle('快照 abcdef1234567890')
    expect(chip.textContent).toBe('快照')
  })

  it('agent 显示名称 chip，缺名称仍可读', () => {
    renderSingle(makePart('agent', { agentName: 'build' }))
    expect(screen.getByText('build')).toBeTruthy()
    cleanup()
    renderSingle(makePart('agent', {}))
    expect(screen.getByText('未知 agent')).toBeTruthy()
  })

  it('step-start 独立兜底不显示哈希以外的噪音', () => {
    renderSingle(makePart('step-start', { stepSnapshot: 'snapshot-hash-123456' }))
    expect(screen.getByText('步骤开始')).toBeTruthy()
    expect(screen.getByText(/快照 snapshot-has/)).toBeTruthy()
  })

  it('step-finish 显示 in / out / cost 尾注', () => {
    renderSingle(makePart('step-finish', {
      reason: 'completed',
      cost: 0.0123,
      tokens: { input: 1200, output: 300, reasoning: 0, cache_read: 0, cache_write: 0 },
    }))
    expect(screen.getByText('完成')).toBeTruthy()
    expect(screen.getByText('1,200 in · 300 out · $0.0123')).toBeTruthy()
  })

  it('subtask 一行分支，详情折叠', () => {
    renderSingle(makePart('subtask', {
      subtaskDescription: '调研兼容层',
      subtaskAgent: 'explore',
      subtaskPrompt: '读取 src-tauri',
    }))
    expect(screen.getByText('调研兼容层')).toBeTruthy()
    expect(screen.queryByText('读取 src-tauri')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '展开子任务详情' }))
    expect(screen.getByText('读取 src-tauri')).toBeTruthy()
  })

  it('retry 兼容对象形状的 retryError 与新增状态码字段', () => {
    const retry = {
      ...makePart('retry', {
        retryAttempt: 2,
        retryError: { message: 'rate limited' } as unknown as string,
      }),
      retryStatusCode: 429,
      retryRetryable: false,
    } as unknown as PartDTO
    renderSingle(retry)
    expect(screen.getByText('重试第 2 次')).toBeTruthy()
    expect(screen.getByText(/HTTP 429/)).toBeTruthy()
    expect(screen.getByText('不可重试')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '展开错误详情' }))
    expect(screen.getByText('rate limited')).toBeTruthy()
  })

  it('compaction 区分手动 / 自动 / 溢出 / 原因未记录', () => {
    renderSingle(makePart('compaction', {}))
    expect(screen.getByText('上下文已压缩 · 原因未记录')).toBeTruthy()
    cleanup()

    renderSingle(makePart('compaction', { compactionAuto: false }))
    expect(screen.getByText('上下文已压缩 · 手动')).toBeTruthy()
    cleanup()

    renderSingle(makePart('compaction', { compactionAuto: true }))
    expect(screen.getByText('上下文已压缩 · 自动')).toBeTruthy()
    cleanup()

    renderSingle(makePart('compaction', { compactionAuto: true, compactionOverflow: true }))
    expect(screen.getByText('上下文已压缩 · 溢出触发')).toBeTruthy()
    expect(screen.getByText('之后的上下文只保留摘要，不再包含原文')).toBeTruthy()
  })

  it('压缩摘要的展开控件有具体可访问名，并优先展示完整 text', () => {
    const fullText = '完整压缩摘要'.repeat(100)
    renderSingle(makePart('compaction', {
      compactionAuto: true,
      summary: '被截断的旧摘要',
      text: fullText,
    }))
    const button = screen.getByRole('button', { name: '展开压缩摘要' })
    fireEvent.click(button)
    expect(button.getAttribute('aria-label')).toBe('收起压缩摘要')
    expect(screen.getByText(fullText)).toBeTruthy()
    expect(screen.queryByText('被截断的旧摘要')).toBeNull()
  })

  it('压缩失败显示失败态与错误，不伪装成手动压缩', () => {
    renderSingle(makePart('compaction', {
      compactionAuto: true,
      status: 'failed',
      error: 'summarizer timeout',
    }))
    expect(screen.getByText('上下文压缩失败')).toBeTruthy()
    expect(screen.getByText('压缩未完成，上下文保持不变')).toBeTruthy()
    expect(screen.queryByText('上下文已压缩 · 自动')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '展开压缩摘要' }))
    expect(screen.getByText('summarizer timeout')).toBeTruthy()
  })

  it('未知类型走通用行，不静默丢弃', () => {
    const unknown = { ...makePart('text'), type: 'future-type' } as unknown as PartDTO
    render(<div>{renderPart(unknown)}</div>)
    expect(screen.getByText('未知类型：future-type')).toBeTruthy()
  })

  it('工具附件的非图片 data URI 只给可读降级', () => {
    renderSingle(makePart('tool', {
      toolName: 'read',
      toolState: 'completed',
      output: 'ok',
      attachments: [{ mime: 'text/plain', url: 'data:text/plain;base64,SGVsbG8=' }],
    }))
    fireEvent.click(screen.getByRole('button', { name: '展开 read 详情' }))
    expect(screen.getByText('内联附件')).toBeTruthy()
    expect(screen.getByText('无法预览')).toBeTruthy()
    expect(screen.queryByText(/data:image/)).toBeNull()
  })

  it('工具附件的 data:image 在小体积时渲染缩略图', () => {
    const { container } = renderSingle(makePart('tool', {
      toolName: 'read',
      toolState: 'completed',
      output: 'ok',
      attachments: [{ mime: 'image/png', url: 'data:image/png;base64,iVBORw0KGgo=' }],
    }))
    fireEvent.click(screen.getByRole('button', { name: '展开 read 详情' }))
    const img = container.querySelector('img') as HTMLImageElement
    expect(img).toBeTruthy()
    expect(img.getAttribute('alt')).toBe('内联附件')
    expect(img.className).toContain('h-10')
    expect(img.className).toContain('w-10')
  })

  it('长工具输出保持换行与宽度约束，768px 不产生固定宽度', () => {
    const output = 'x'.repeat(2000)
    renderSingle(makePart('tool', { toolName: 'bash', toolState: 'completed', output }))
    // 完成态默认折叠，展开后检查 pre 的宽度约束
    fireEvent.click(screen.getByRole('button', { name: '展开 bash 详情' }))
    const pre = screen.getByText(output)
    expect(pre.className).toContain('max-w-full')
    expect(pre.className).toContain('break-all')
    expect(pre.className).toContain('overflow-y-auto')
  })
})

describe('步骤时间线', () => {
  it('多步骤使用有序轨道，单步骤省略“步骤 1”', () => {
    const multi = [
      makePart('step-start'),
      makePart('text', { text: '第一段' }),
      makePart('step-finish', { tokens: { input: 10, output: 5, reasoning: 0, cache_read: 0, cache_write: 0 } }),
      makePart('step-start'),
      makePart('text', { text: '第二段' }),
      makePart('step-finish', {}),
    ]
    render(<PartTimeline parts={multi} />)
    expect(screen.getByRole('list', { name: '执行步骤' })).toBeTruthy()
    expect(screen.getByText('步骤 1')).toBeTruthy()
    expect(screen.getByText('步骤 2')).toBeTruthy()
    cleanup()

    const single = [
      makePart('step-start'),
      makePart('text', { text: '只有一步' }),
      makePart('step-finish', { cost: 0.001, tokens: { input: 8, output: 2, reasoning: 0, cache_read: 0, cache_write: 0 } }),
    ]
    render(<PartTimeline parts={single} />)
    expect(screen.queryByText('步骤 1')).toBeNull()
    expect(screen.getByText('只有一步')).toBeTruthy()
    expect(screen.getByText('8 in · 2 out · $0.0010')).toBeTruthy()
  })

  it('步骤头把英文 reason 翻成中文，失败用红色文字', () => {
    const parts = [
      makePart('step-start'),
      makePart('text', { text: '第一步' }),
      makePart('step-finish', { reason: 'completed' }),
      makePart('step-start'),
      makePart('text', { text: '第二步' }),
      makePart('step-finish', { reason: 'tool-calls' }),
      makePart('step-start'),
      makePart('text', { text: '第三步' }),
      makePart('step-finish', { reason: 'error' }),
    ]
    render(<PartTimeline parts={parts} />)
    expect(screen.getByText('完成')).toBeTruthy()
    expect(screen.getByText('继续')).toBeTruthy()
    const failed = screen.getByText('失败')
    expect(failed.className).toContain('text-red-600')
    expect(screen.queryByText('completed')).toBeNull()
    expect(screen.queryByText('tool-calls')).toBeNull()
  })

  it('单步失败且没有 token 时保留「步骤失败」', () => {
    render(<PartTimeline parts={[
      makePart('step-start'),
      makePart('text', { text: '出错前' }),
      makePart('step-finish', { reason: 'error' }),
    ]} />)
    expect(screen.getByText('步骤失败')).toBeTruthy()
  })

  it('单条消息超过 300 块进入步骤摘要模式，展开后才挂载内容', () => {
    const parts = Array.from({ length: 301 }, (_, i) => makePart('text', { text: `内容 ${i}` }))
    render(<PartTimeline parts={parts} />)
    expect(screen.getByText('301 个内容块')).toBeTruthy()
    expect(screen.queryByText('内容 0')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '展开步骤 1 内容' }))
    expect(screen.getByText('内容 0')).toBeTruthy()
  })
})

describe('user 消息的 parts', () => {
  it('file / agent / compaction 可见，正文只出现一次', async () => {
    const userMessage: MessageDTO = {
      id: 'msg-user',
      session_id: 'ses-1',
      role: 'user',
      data_size: 100,
      time_created: Date.now(),
      content: '请查看附件',
    }
    const detail: MessageDetailDTO = {
      ...userMessage,
      content: '请查看附件',
      parts: [
        makePart('agent', { agentName: 'build' }),
        makePart('compaction', { compactionAuto: true }),
        makePart('text', { text: '请查看附件' }),
        makePart('file', { fileName: '报告.pdf', fileMime: 'application/pdf' }),
      ],
    }
    invokeSafe.mockResolvedValue(detail)

    render(<ConversationView messages={[userMessage]} />)

    await waitFor(() => expect(screen.getByText('报告.pdf')).toBeTruthy())
    expect(invokeSafe).toHaveBeenCalledWith(IPC_CHANNELS.MESSAGES_DETAIL, 'msg-user')
    expect(screen.getByText('build')).toBeTruthy()
    expect(screen.getByText('上下文已压缩 · 自动')).toBeTruthy()
    expect(screen.getByText('用户附件 · application/pdf')).toBeTruthy()
    // 正文来自 text part，msg.content 不再重复渲染
    expect(screen.getAllByText('请查看附件')).toHaveLength(1)
  })

  it('assistant 正文有 text part 时不再重复渲染预览 content', async () => {
    const message: MessageDTO = {
      id: 'msg-a',
      session_id: 'ses-1',
      role: 'assistant',
      data_size: 100,
      time_created: Date.now(),
      content: '答案正文',
    }
    const detail: MessageDetailDTO = {
      ...message,
      content: '答案正文',
      parts: [
        makePart('step-start'),
        makePart('text', { text: '答案正文' }),
        makePart('step-finish', {}),
      ],
    }
    invokeSafe.mockResolvedValue(detail)

    render(<ConversationView messages={[message]} />)

    await waitFor(() => expect(screen.getByText('答案正文')).toBeTruthy())
    expect(screen.getAllByText('答案正文')).toHaveLength(1)
    expect(screen.queryByText('步骤 1')).toBeNull()
  })

  it('system 角色的压缩消息渲染为上下文边界线，不显示 System 小字', async () => {
    const message: MessageDTO = {
      id: 'msg-c',
      session_id: 'ses-1',
      role: 'system',
      data_size: 80,
      time_created: Date.now(),
      content: '## Objective\n' + '压缩摘要原文'.repeat(40),
    }
    const detail: MessageDetailDTO = {
      ...message,
      content: '## Objective\n' + '压缩摘要原文'.repeat(40),
      parts: [makePart('compaction', { compactionAuto: true })],
    }
    invokeSafe.mockResolvedValue(detail)

    render(<ConversationView messages={[message]} />)

    await waitFor(() => expect(screen.getByText('上下文已压缩 · 自动')).toBeTruthy())
    expect(screen.queryByText('System')).toBeNull()
    expect(screen.queryByText('压缩摘要原文')).toBeNull()
  })

  it('普通 system 提示不触发 messages_detail', async () => {
    const message: MessageDTO = {
      id: 'msg-sys',
      session_id: 'ses-1',
      role: 'system',
      data_size: 120,
      time_created: Date.now(),
      content: 'The available tools have changed.',
    }
    render(<ConversationView messages={[message]} />)
    await waitFor(() => expect(screen.getByText('The available tools have changed.')).toBeTruthy())
    expect(invokeSafe).not.toHaveBeenCalled()
  })

  it('详情加载失败时保留消息预览，不显示错误页', async () => {
    invokeSafe.mockRejectedValue(new Error('boom'))
    const message: MessageDTO = {
      id: 'msg-b',
      session_id: 'ses-1',
      role: 'assistant',
      data_size: 10,
      time_created: Date.now(),
      content: '降级预览',
    }
    render(<ConversationView messages={[message]} />)
    await waitFor(() => expect(invokeSafe).toHaveBeenCalled())
    expect(screen.getByText('降级预览')).toBeTruthy()
  })
})

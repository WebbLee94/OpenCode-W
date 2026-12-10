/**
 * 分享卡预览与导出弹窗（B10）。
 *
 * 流程：页头「分享卡」→ 本弹窗（预览即最终内容，标注「即将导出」）→
 * 「下载 PNG」。卡面模型与 SVG 由 `./shareCard` 生成（白名单投影 + 敏感文本
 * 断言）；导出前再对最终 SVG 调用一次 `assertNoSensitiveText`，失败只显示
 * 错误条并保留预览，不触发下载。
 *
 * 无数据时卡面显示「当前范围没有可汇总的数据」，下载按钮禁用并说明原因。
 */

import { useEffect, useMemo, useState } from 'react'
import { Download, Loader2 } from 'lucide-react'
import type { RoiScope, RoiSnapshot } from '@shared/types'
import Modal from '@/components/Modal'
import type { RoiRange } from '../api'
import {
  assertNoSensitiveText,
  buildShareCardModel,
  buildShareCardSvg,
  renderShareCardPng,
  type ShareCardModel,
} from './shareCard'

export interface ShareCardDialogProps {
  isOpen: boolean
  onClose: () => void
  /** 当前快照；为空或没有会话时显示无数据态。 */
  snapshot: RoiSnapshot | null
  /** 如「近 30 天 · 2026-11-10 – 2026-12-09」。 */
  windowLabel: string
  range: RoiRange
  scope: RoiScope
}

/** 导出前必须逐项核对的「不得出现」清单（交互稿 §8.3，固定 7 项）。 */
const CHECKLIST_ITEMS = [
  '会话标题',
  '项目名 / 路径 / 目录',
  '提示词或消息正文',
  '文件名',
  'agent 名',
  '错误原文 message',
  'URL / 凭据',
] as const

const SECONDARY_BUTTON =
  'inline-flex min-h-9 items-center gap-1.5 rounded-md border border-gray-200 bg-white px-3 text-xs font-medium text-gray-600 transition-colors hover:bg-gray-50'
const PRIMARY_BUTTON =
  'inline-flex min-h-9 items-center gap-1.5 rounded-md bg-brand-600 px-3 text-xs font-medium text-white transition-colors hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50'

interface Preview {
  model: ShareCardModel | null
  svg: string | null
  error: string | null
}

/**
 * 生成预览模型与 SVG。
 *
 * `buildShareCardSvg` 内部已做敏感断言，可能抛错（如窗口文案含路径）；
 * 在渲染期抛错会打崩整页，所以这里捕获并转成弹窗内的错误条。
 */
function buildPreview(snapshot: RoiSnapshot | null, windowLabel: string): Preview {
  if (!snapshot || snapshot.scope.countedSessions === 0) {
    return { model: null, svg: null, error: null }
  }
  try {
    const model = buildShareCardModel(snapshot, windowLabel)
    const svg = buildShareCardSvg(model)
    return { model, svg, error: null }
  } catch (error) {
    return {
      model: null,
      svg: null,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/** 中性核对清单：空方框 + 文字「已核对」，不使用绿色对勾（会被误读为已包含）。 */
function Checklist() {
  return (
    <div
      data-testid="share-checklist"
      className="rounded-lg border border-gray-200 bg-gray-50/60 p-3"
    >
      <h4 className="text-xs font-semibold text-gray-700">导出前核对 · 不得出现</h4>
      <ul className="mt-1.5 grid grid-cols-1 gap-x-4 gap-y-1 min-[420px]:grid-cols-2">
        {CHECKLIST_ITEMS.map((item) => (
          <li key={item} className="flex items-center gap-2 text-[11px] leading-5 text-gray-600">
            <span
              aria-hidden="true"
              className="inline-block h-3.5 w-3.5 shrink-0 rounded-[3px] border border-gray-300 bg-white"
            />
            <span className="min-w-0 flex-1">{item}</span>
            <span className="shrink-0 text-gray-400">已核对</span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[10px] leading-5 text-gray-400">
        生成前做白名单投影；导出前再对卡面文本断言一次（不出现路径分隔符、ses_ 前缀等）。
      </p>
    </div>
  )
}

export default function ShareCardDialog({
  isOpen,
  onClose,
  snapshot,
  windowLabel,
  range,
  scope,
}: ShareCardDialogProps) {
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const [exported, setExported] = useState(false)

  const preview = useMemo(() => buildPreview(snapshot, windowLabel), [snapshot, windowLabel])

  const previewUrl = useMemo(
    () =>
      preview.svg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(preview.svg)}`
        : null,
    [preview.svg],
  )

  // 每次重新打开都回到干净状态，不残留上次的错误 / 成功提示。
  useEffect(() => {
    if (isOpen) {
      setExportError(null)
      setExported(false)
    }
  }, [isOpen])

  const hasData = preview.model != null && preview.svg != null
  const canDownload = hasData && !exporting

  const handleDownload = async () => {
    if (!preview.model || !preview.svg || exporting) return
    setExporting(true)
    setExportError(null)
    setExported(false)
    try {
      // 导出前对最终卡面文本再断言一次；命中即抛错，不生成 PNG。
      assertNoSensitiveText(preview.svg)
      const blob = await renderShareCardPng(preview.model)
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `opencode-w-roi-${range}-${scope}.png`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      // WebKit 对“点击后立刻撤销 blob URL”更敏感：延迟释放。
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
      setExported(true)
    } catch (error) {
      setExportError(error instanceof Error ? error.message : String(error))
    } finally {
      setExporting(false)
    }
  }

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="分享卡预览" size="md">
      <div className="space-y-3">
        <div className="max-h-[62vh] space-y-3 overflow-y-auto pr-0.5">
          {hasData && previewUrl ? (
            <>
              <div className="flex justify-center">
                <div className="relative w-full max-w-[340px]">
                  <img
                    src={previewUrl}
                    alt="分享卡预览（即将导出）"
                    className="w-full rounded-lg border border-gray-200"
                  />
                  <span className="absolute right-2 top-2 rounded-full bg-gray-900/75 px-2 py-0.5 text-[10px] font-medium text-white">
                    即将导出
                  </span>
                </div>
              </div>
              <Checklist />
            </>
          ) : preview.error ? (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50/60 p-3 text-xs leading-6 text-red-800"
            >
              <p className="font-medium">分享卡无法生成</p>
              <p className="mt-0.5 [overflow-wrap:anywhere]">{preview.error}</p>
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-gray-300 bg-gray-50/60 p-6 text-center">
              <p className="text-sm font-medium text-gray-700">当前范围没有可汇总的数据</p>
              <p className="mt-1 text-xs leading-6 text-gray-500">
                切换时间范围或范围口径后再试；不会生成空白卡或 PNG。
              </p>
            </div>
          )}
        </div>

        {exportError && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50/60 p-2.5 text-xs leading-6 text-red-800"
          >
            <p className="font-medium">PNG 导出失败，卡面预览已保留</p>
            <p className="mt-0.5 [overflow-wrap:anywhere]">{exportError}</p>
          </div>
        )}

        {exported && (
          <p role="status" className="text-xs text-green-700">
            已生成 PNG，开始下载。
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-200 pt-3">
          <span className="text-[11px] leading-5 text-gray-500">
            预览即最终内容；已按白名单投影并断言。
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={onClose} className={SECONDARY_BUTTON}>
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleDownload()}
              disabled={!canDownload}
              className={PRIMARY_BUTTON}
            >
              {exporting ? (
                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
              ) : (
                <Download size={13} aria-hidden="true" />
              )}
              {exporting ? '正在导出…' : '下载 PNG'}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  )
}

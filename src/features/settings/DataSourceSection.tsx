/**
 * 设置页 - 数据源区块
 * 显示当前数据库连接状态 + 路径脱敏 + 文件大小 + 打开所在目录 + 切换数据源按钮
 *
 *   - `unsupported` 时隐藏大小行
 *   - 「打开所在目录」常显（去掉 hover 才显示，窄屏 / 键盘下也可发现）
 */
import { useState, useEffect } from 'react'
import { invokeSafe, isTauri } from '@/lib/ipc'
import { useHomePath } from '@/lib/useHomePath'
import { IPC_CHANNELS } from '@shared/ipc-channels'
import { useDataSource, useSchemaStatus } from '@/features/datasource/useDataSource'
import { isUnsupportedError } from '@/features/datasource/useSchemaInfo'
import { formatBytes, tildifyPath } from '@/lib/format'
import Modal from '@/components/Modal'
import CompatibilityMatrix from '@/features/storage/CompatibilityMatrix'
import { Database, FolderOpen, FolderSync, Loader2, ShieldCheck } from 'lucide-react'

export function DataSourceSection() {
  const { connected: dbConnected, dbPath, dbSize } = useDataSource()
  const { derived: schema, refresh, reportUnsupported } = useSchemaStatus()
  const [switching, setSwitching] = useState(false)
  const [switchError, setSwitchError] = useState<string | null>(null)
  const [revealing, setRevealing] = useState(false)
  const [revealError, setRevealError] = useState('')
  const [compatOpen, setCompatOpen] = useState(false)
  const homePath = useHomePath()

  // 窗口重新获得焦点时自动刷新一次 schema：用户可能在 OpenCode 里完成了迁移，
  // 切回来应当看到最新形态，而不是只能靠手动按钮。
  useEffect(() => {
    if (!isTauri()) return
    const onFocus = () => { void refresh() }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refresh])

  const handleSwitch = async () => {
    let filePath: string | null = null
    try {
      setSwitching(true)
      setSwitchError(null)
      // dialog_open_file 返回 Option<String>，用户取消时为 null
      filePath = await invokeSafe<string | null>(IPC_CHANNELS.DIALOG_OPEN_FILE)
      if (!filePath) {
        // 用户取消了选择
        return
      }
      await invokeSafe<string>(IPC_CHANNELS.DATABASE_OPEN, filePath)
      window.location.reload()
    } catch (err) {
      console.error('切换数据源失败:', err)
      const message = (err as Error)?.message || '切换数据源失败'
      setSwitchError(message)
      // 格式不受支持时合成 unsupported 状态（规格 0.2 方案 B），
      // 让「无法识别的数据库格式」占位与「重新检测」可用。
      // 注意：已有可用连接时保持原状态（侧边栏不应误报红色）。
      if (isUnsupportedError(message) && !dbConnected) {
        reportUnsupported(filePath ?? null, message)
      }
    } finally {
      setSwitching(false)
    }
  }

  const handleReveal = async () => {
    try {
      setRevealing(true)
      setRevealError('')
      await invokeSafe<boolean>(IPC_CHANNELS.SHELL_REVEAL_DATABASE_DIRECTORY)
    } catch (err) {
      console.error('打开所在目录失败:', err)
      setRevealError('打开所在目录失败，请稍后重试。')
    } finally {
      setRevealing(false)
    }
  }

  return (
    <section className="bg-white rounded-lg border border-gray-200 p-6">
      <h2 className="text-lg font-semibold text-gray-900 mb-4 flex items-center gap-2">
        <Database size={18} className="text-brand-600" />
        数据源
      </h2>
      <div className="space-y-3 text-sm">
        <div className="flex items-center gap-2">
          <span className={`w-2 h-2 rounded-full shrink-0 ${dbConnected ? 'bg-green-500' : 'bg-gray-400'}`} />
          <span className="text-gray-500">状态：</span>
          <span className="text-gray-900 font-medium">{dbConnected ? '已连接' : '未连接'}</span>
        </div>

        {dbConnected && dbPath && (
          <div className="flex items-start gap-2">
            <span className="text-gray-500 shrink-0">数据库：</span>
            <div className="flex-1 min-w-0 group flex items-center gap-2">
              <span className="text-gray-700 font-mono text-xs break-all">{tildifyPath(dbPath, homePath)}</span>
              <button
                onClick={handleReveal}
                disabled={revealing}
                title="打开数据库所在目录"
                aria-label="打开数据库所在目录"
                aria-busy={revealing || undefined}
                /*
                  ⚠️ 静止态用 text-gray-500（对白底 #ffffff = 4.84:1，真实浏览器实测），
                  **不要**退回 text-gray-400（#99a1af = 2.60:1）：
                  这个图标是按钮唯一的视觉标识（无文字、无边框），
                  WCAG 1.4.11（非文本图形）要求对比度 ≥ 3:1，gray-400 达不到。
                  hover 态 text-gray-600 已合规，保持不动。
                */
                className="p-1 rounded-md text-gray-500 hover:text-gray-600 hover:bg-gray-100 disabled:opacity-40 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-1"
              >
                {revealing ? <Loader2 size={14} className="animate-spin" /> : <FolderOpen size={14} />}
              </button>
            </div>
            {revealError && <p role="alert" className="text-xs text-red-600">{revealError}</p>}
          </div>
        )}
        {/* unsupported 时大小不可靠，整行不渲染 */}
        {dbConnected && !schema.isSchemaBlocked && (
          <div className="flex items-center gap-2">
            <span className="text-gray-500 shrink-0">大小：</span>
            <span className="text-gray-700 font-medium">{formatBytes(dbSize)}</span>
          </div>
        )}
        {switchError && (
          <p role="alert" className="text-xs text-red-600 break-words">{switchError}</p>
        )}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={handleSwitch}
            disabled={switching}
            aria-busy={switching || undefined}
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-brand-50 text-brand-700 hover:bg-brand-100 disabled:opacity-50 disabled:cursor-not-allowed text-sm transition-colors"
          >
            {switching ? <Loader2 size={14} className="animate-spin" /> : <FolderSync size={14} />}
            {switching ? '选择中...' : '切换数据源'}
          </button>
          <button
            type="button"
            onClick={() => setCompatOpen(true)}
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2"
          >
            <ShieldCheck size={14} />
            兼容性诊断
          </button>
        </div>
      </div>

      <Modal isOpen={compatOpen} onClose={() => setCompatOpen(false)} title="兼容性诊断" size="lg">
        <p className="text-sm text-gray-500 mb-4">
          用于排查某些功能为什么不可用；正常使用无需关注。
        </p>
        <CompatibilityMatrix bare defaultOpen />
        <div className="mt-4 pt-3 border-t border-gray-100">
          <h4 className="text-sm font-medium text-gray-800 mb-2">遇到不可用项怎么办</h4>
          <ul className="space-y-1 text-xs text-gray-500 list-disc pl-4">
            <li>旧版库：升级 OpenCode 后可获得完整能力；不影响现有体积统计。</li>
            <li>混合库：旧表冻结属正常，无需处理。</li>
            <li>库无法识别：切换数据源或反馈诊断信息。</li>
          </ul>
        </div>
      </Modal>
    </section>
  )
}

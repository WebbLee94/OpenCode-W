import { NavLink } from 'react-router'
import logoSvg from '/brand/logo.svg'
import SidebarGroup from './SidebarGroup'
import { UpdateBadge } from '@/features/update/UpdateBadge'
import { useDataSource, useSchemaStatus } from '@/features/datasource/useDataSource'
import {
  LayoutDashboard, MessageSquare, Trash2, HardDrive, Settings as SettingsIcon, Gauge,
  type LucideIcon,
} from 'lucide-react'

interface NavItemDef {
  to: string
  label: string
  icon: LucideIcon
}

const navGroups: { label: string; items: NavItemDef[] }[] = [
  {
    label: '概览',
    items: [
      { to: '/', label: '仪表盘', icon: LayoutDashboard },
      { to: '/roi', label: 'ROI 与质量', icon: Gauge },
    ],
  },
  {
    label: '数据',
    items: [
      { to: '/sessions', label: '会话浏览', icon: MessageSquare },
    ],
  },
  {
    label: '工具',
    items: [
      { to: '/cleanup', label: '清理向导', icon: Trash2 },
      { to: '/backup', label: '备份恢复', icon: HardDrive },
    ],
  },
]

/**
 * 异常态（unsupported）才替换底部状态点；迁移态不再在导航栏显示。
 * 正常态（v1 / v2 / 未连接）逐字保持原样，不加任何 role/aria/图标。
 */
const ABNORMAL_STATUS: Record<string, { dot: string; text: string; label: string; ariaLabel: string }> = {
  unsupported: {
    dot: 'bg-red-500',
    text: 'text-red-700',
    label: '数据库异常',
    ariaLabel: '数据库：无法识别的数据库格式',
  },
}

export function Sidebar() {
  const { connected: dbConnected } = useDataSource()
  const { derived: schema } = useSchemaStatus()
  const abnormal = ABNORMAL_STATUS[schema.key]

  return (
    <nav className="w-56 bg-white border-r border-gray-200 flex flex-col shrink-0 overflow-visible">
      <div className="p-4 border-b border-gray-200">
        <div className="flex items-center gap-2">
          <img src={logoSvg} alt="OpenCode-W" className="w-6 h-6" />
          <div>
            <h1 className="text-base font-semibold text-gray-900">OpenCode-W</h1>
            <p className="text-xs text-gray-500">你的 AI 编程工坊</p>
          </div>
        </div>
      </div>
      <div className="flex-1 p-2 overflow-y-auto">
        {navGroups.map(group => (
          <SidebarGroup key={group.label} label={group.label}>
            {group.items.map(({ to, label, icon: Icon }) => (
              <NavLink
                key={to}
                to={to}
                end={to === '/'}
                className={({ isActive }) =>
                  `flex items-center gap-3 px-3 py-2 rounded-md text-sm transition-colors ${
                    isActive
                      ? 'bg-brand-50 text-brand-700 font-medium'
                      : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
                  }`
                }
              >
                <Icon size={18} />
                <span className="flex-1">{label}</span>
              </NavLink>
            ))}
          </SidebarGroup>
        ))}
      </div>
      <div className="min-h-14 p-3 border-t border-gray-200 flex items-center">
        <div className="flex items-center gap-2 w-full">
          <div
            className={abnormal
              ? `flex-1 flex items-center gap-2 px-3 py-2 text-xs min-w-0 ${abnormal.text}`
              : 'flex-1 flex items-center gap-2 px-3 py-2 text-xs text-gray-700 min-w-0'}
            {...(abnormal
              ? { role: 'status', 'aria-live': 'polite', 'aria-label': abnormal.ariaLabel }
              : {})}
          >
            <span
              {...(abnormal ? { 'aria-hidden': 'true' } : {})}
              className={`w-2 h-2 rounded-full shrink-0 ${
                abnormal ? abnormal.dot : (dbConnected ? 'bg-green-500' : 'bg-gray-400')
              }`}
            />
            <span className="truncate">{abnormal ? abnormal.label : (dbConnected ? '已连接' : '未连接')}</span>
          </div>
          <NavLink
            to="/settings"
            title="设置"
            className={({ isActive }) =>
              `flex items-center justify-center w-8 h-8 rounded-md transition-colors shrink-0 ${
                isActive
                  ? 'bg-brand-50 text-brand-700'
                  : 'bg-gray-50 hover:bg-gray-100 text-gray-500 hover:text-gray-700'
              }`
            }
          >
            <SettingsIcon size={14} />
            <UpdateBadge />
          </NavLink>
        </div>
      </div>
    </nav>
  )
}

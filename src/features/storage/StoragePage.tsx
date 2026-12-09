import { useMemo, useState } from 'react'
import { ChevronRight, Database } from 'lucide-react'
import type { StorageProjectRow, StorageSessionRow } from '@shared/types'
import { tildifyPath } from '@/lib/format'
import { useHomePath } from '@/lib/useHomePath'
import PageHeader from '@/components/PageHeader'
import Overview from './Overview'
import ProjectTable from './ProjectTable'
import SessionTable from './SessionTable'
import PartTypeTable from './PartTypeTable'
import {
  useStorageCapabilities,
  useStoragePartTypes,
  useStorageProjects,
  useStorageSessions,
} from './useStorage'

type DrillLevel = 'projects' | 'sessions' | 'parts'

const SESSION_PAGE_SIZE = 50

export default function StoragePage() {
  const homePath = useHomePath()
  const [selectedProject, setSelectedProject] = useState<StorageProjectRow | null>(null)
  const [selectedSession, setSelectedSession] = useState<StorageSessionRow | null>(null)
  const [sessionOffset, setSessionOffset] = useState(0)

  const { capabilities, loading: capabilitiesLoading } = useStorageCapabilities()
  const projectsState = useStorageProjects()
  const sessionsState = useStorageSessions(selectedProject?.projectId ?? null, SESSION_PAGE_SIZE, sessionOffset)

  const isV1 = capabilities?.mode === 'v1'
  const canLoadPartTypes = !!selectedSession && !capabilitiesLoading && !isV1
  const partTypesState = useStoragePartTypes(selectedSession?.sessionId ?? null, canLoadPartTypes)

  const isBackgroundRefreshing = projectsState.refreshing || sessionsState.refreshing || partTypesState.refreshing

  const level: DrillLevel = selectedSession ? 'parts' : selectedProject ? 'sessions' : 'projects'

  const sessions = sessionsState.page?.rows ?? []
  const sessionTotal = sessionsState.page?.total ?? 0

  const handleSelectProject = (project: StorageProjectRow) => {
    if (!project.drillable) return
    setSelectedProject(project)
    setSelectedSession(null)
    setSessionOffset(0)
  }

  const handleOpenSession = (session: StorageSessionRow) => {
    setSelectedSession(session)
  }

  const goRoot = () => {
    setSelectedProject(null)
    setSelectedSession(null)
    setSessionOffset(0)
  }

  const goProject = () => {
    setSelectedSession(null)
  }

  const breadcrumb = useMemo(() => {
    const items: Array<{ label: string; onClick?: () => void; current?: boolean }> = [
      { label: '存储归因', onClick: level === 'projects' ? undefined : goRoot, current: level === 'projects' },
    ]
    if (selectedProject) {
      items.push({
        // 面包屑只负责展示，脱敏为 ~；选中状态仍保存原始 projectName
        label: tildifyPath(selectedProject.projectName, homePath),
        onClick: level === 'sessions' ? undefined : goProject,
        current: level === 'sessions',
      })
    }
    if (selectedSession) {
      items.push({ label: selectedSession.title || '未命名会话', current: true })
    }
    return items
  }, [level, selectedProject, selectedSession, homePath])

  return (
    <div className="p-6 space-y-4">
      <PageHeader
        icon={<Database size={22} />}
        title="存储归因"
        description="了解库体积构成，判断哪些可以安全回收"
      />

      <Overview />

      <div className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <nav aria-label="存储归因层级" className="flex items-center gap-1 text-sm text-gray-500 flex-wrap min-w-0">
            {breadcrumb.map((item, index) => (
              <div key={`${item.label}-${index}`} className="flex items-center gap-1 min-w-0">
                {index > 0 && <ChevronRight size={14} className="text-gray-400 shrink-0" />}
                {item.onClick ? (
                  <button
                    type="button"
                    onClick={item.onClick}
                    className="hover:text-brand-700 hover:underline underline-offset-2 truncate max-w-[240px]"
                  >
                    {item.label}
                  </button>
                ) : (
                  <span className={`truncate max-w-[240px] ${item.current ? 'text-gray-800 font-medium' : ''}`}>
                    {item.label}
                  </span>
                )}
              </div>
            ))}
          </nav>
          {isBackgroundRefreshing && (
            <span className="text-xs text-gray-400 shrink-0" aria-live="polite">刷新中…</span>
          )}
        </div>

        {level === 'projects' && (
          <ProjectTable
            projects={projectsState.projects}
            loading={projectsState.loading}
            refreshing={projectsState.refreshing}
            error={projectsState.error}
            onSelectProject={handleSelectProject}
          />
        )}

        {level === 'sessions' && selectedProject && (
          <SessionTable
            sessions={sessions}
            loading={sessionsState.loading}
            refreshing={sessionsState.refreshing}
            error={sessionsState.error}
            offset={sessionOffset}
            total={sessionTotal}
            onPrev={() => setSessionOffset((v) => Math.max(0, v - SESSION_PAGE_SIZE))}
            onNext={() => setSessionOffset((v) => v + SESSION_PAGE_SIZE)}
            onOpenSession={handleOpenSession}
          />
        )}

        {level === 'parts' && selectedSession && (
          <PartTypeTable
            sessionTitle={selectedSession.title || '未命名会话'}
            rows={partTypesState.rows}
            loading={partTypesState.loading}
            refreshing={partTypesState.refreshing}
            error={partTypesState.error}
            isV1={isV1}
            capabilitiesLoading={capabilitiesLoading}
          />
        )}
      </div>
    </div>
  )
}

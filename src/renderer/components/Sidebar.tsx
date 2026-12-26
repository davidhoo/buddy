import { useEffect, useState, useRef, useCallback } from 'react'
import {
  AlertCircle,
  Archive,
  Search,
  ChevronLeft,
  Copy,
  Ellipsis,
  Folder,
  FolderOpen,
  Keyboard,
  MessageSquare,
  PanelLeft,
  Pin,
  Settings as SettingsIcon,
  Sparkles,
  SquarePen,
  SquarePlus,
  Sun,
  Terminal,
  Trash2,
  Upload,
  RotateCw,
  Server
} from 'lucide-react'
import { Task,TaskSearchHit } from '../../shared/types'
import { ConfirmDialog } from './ConfirmDialog'
import { ResizeHandle } from './ResizeHandle'
import { SidebarActionMenu, SidebarMenuItem, SidebarMenuDivider, type SidebarMenuAnchor } from './SidebarActionMenu'
import { useT } from '../hooks/useI18n'
import type { TFunction } from '../hooks/useI18n'
import type { TranslationKey } from '../lib/i18n'
import type { UpdateStatus, UpdaterErrorPhase } from '../hooks/useUpdater'
import { projectNameForTask, readStringArraySetting, writeStringArraySetting, isTaskUnread, displayNameForTask, taskIdentity, taskKey, groupTasks, scopeTaskPreferences, scopeProjectPreferences, scopeTaskPreferenceMap, type TaskListFilter } from '../lib/taskList'
import logo from '../assets/logo.png'

import type { SettingsTab } from './SettingsContent'
import { TaskStatusIcon } from './TaskStatusIcon'

interface SidebarProps {
  isOpen: boolean
  width: number
  tasks: Task[]
  visibleTasks?:Task[]
  searchQuery?:string
  onSearchChange?:(value:string)=>void
  taskFilter?:TaskListFilter
  onFilterChange?:(filter:TaskListFilter)=>void
  searchHits?:Record<string,TaskSearchHit>
  searching?:boolean
  searchTruncated?:boolean
  onArchiveTask?:(taskId:string,workspaceKey:string,archived:boolean)=>void
  selectedTaskId: string | null
  selectedWorkspaceKey?: string | null
  isLoading: boolean
  error: Error | null
  isHealthy: boolean
  view: 'chat' | 'settings'
  settingsTab: SettingsTab
  updateStatus: UpdateStatus
  updateVersion: string
  updateErrorPhase: UpdaterErrorPhase
  onUpdateClick: () => void
  onSelectTask: (taskId: string, workspaceKey: string,transcriptIndex?:number) => void
  onCreateTask: (repoRoot?: string) => void
  onDeleteTask: (taskId: string, workspaceKey: string) => void
  onOpenSettings: () => void
  onBackToApp: () => void
  onSelectSettingsTab: (tab: SettingsTab) => void
  onResize: (delta: number) => void
  onToggleSidebar: () => void
  isFullScreen: boolean
  onRenameProject: (repoRoot: string, newName: string) => void
  onRenameTask: (taskId: string, workspaceKey: string, newName: string) => void
  onOpenInFinder: (path: string) => void
  onCopyText: (text: string) => void
  onRemoveProject: (repoRoot: string) => void
  projectNames: Record<string, string>
  taskNames: Record<string, string>
}

export function Sidebar({
  isOpen,
  width,
  tasks,
  visibleTasks,searchQuery,onSearchChange,taskFilter,onFilterChange,searchHits,searching,searchTruncated,onArchiveTask,
  selectedTaskId,
  selectedWorkspaceKey,
  isLoading,
  error,
  isHealthy,
  view,
  settingsTab,
  updateStatus,
  updateVersion,
  updateErrorPhase,
  onUpdateClick,
  onSelectTask,
  onCreateTask,
  onDeleteTask,
  onOpenSettings,
  onBackToApp,
  onSelectSettingsTab,
  onResize,
  onToggleSidebar,
  isFullScreen,
  onRenameProject,
  onRenameTask,
  onOpenInFinder,
  onCopyText,
  onRemoveProject,
  projectNames,
  taskNames
}: SidebarProps) {
  const t = useT()
  if (!isOpen) return null

  return (
    <div className="flex h-full">
      <div className="bg-bg text-fg flex flex-col h-full select-none" style={{ width: `${width}px` }}>
      {/* 顶部红绿灯区域 + 收起按钮 */}
      <div className="h-[50px] flex-shrink-0 flex items-center drag-region">
        <div className={`flex-shrink-0 ${isFullScreen ? 'w-4' : 'w-[76px]'}`} />
        {view !== 'settings' && (
          <button
            onClick={onToggleSidebar}
            className="w-5 h-5 mt-[4px] flex items-center justify-center rounded hover:bg-bg-muted no-drag"
            title={t('sidebar.collapse')}
          >
            <PanelLeft size={14} strokeWidth={2} />
          </button>
        )}
        <div className="flex-1" />
      </div>

      {view === 'settings' ? (
        <SettingsSidebar
          settingsTab={settingsTab}
          onSelectSettingsTab={onSelectSettingsTab}
          onBackToApp={onBackToApp}
          t={t}
        />
      ) : (
        <ChatSidebar
          tasks={tasks} visibleTasks={visibleTasks} searchQuery={searchQuery} onSearchChange={onSearchChange} taskFilter={taskFilter} onFilterChange={onFilterChange} searchHits={searchHits} searching={searching} searchTruncated={searchTruncated} onArchiveTask={onArchiveTask}
          selectedTaskId={selectedTaskId}
          selectedWorkspaceKey={selectedWorkspaceKey}
          isLoading={isLoading}
          error={error}
          isHealthy={isHealthy}
          updateStatus={updateStatus}
          updateVersion={updateVersion}
          updateErrorPhase={updateErrorPhase}
          onUpdateClick={onUpdateClick}
          onSelectTask={onSelectTask}
          onCreateTask={onCreateTask}
          onDeleteTask={onDeleteTask}
          onOpenSettings={onOpenSettings}
          onRenameProject={onRenameProject}
          onRenameTask={onRenameTask}
          onOpenInFinder={onOpenInFinder}
          onCopyText={onCopyText}
          onRemoveProject={onRemoveProject}
          projectNames={projectNames}
          taskNames={taskNames}
          t={t}
        />
      )}
    </div>
    {view !== 'settings' && <ResizeHandle direction="right" onResize={onResize} />}
    </div>
  )
}

function SettingsSidebar({
  settingsTab,
  onSelectSettingsTab,
  onBackToApp,
  t
}: {
  settingsTab: SettingsTab
  onSelectSettingsTab: (tab: SettingsTab) => void
  onBackToApp: () => void
  t: TFunction
}) {
  return (
    <>
      <div className="flex-1 overflow-y-auto px-2 pt-2">
        <button
          onClick={onBackToApp}
          className="w-full flex items-center gap-2 px-3 py-2 text-sm text-fg-secondary hover:text-fg rounded-lg transition-colors mb-2"
        >
          <ChevronLeft size={14} strokeWidth={2} />
          {t('sidebar.backToApp')}
        </button>

        <SettingsMenuItem
          label={t('settings.tab.general')}
          icon={<SettingsIcon size={15} strokeWidth={1.7} />}
          active={settingsTab === 'general'}
          onClick={() => onSelectSettingsTab('general')}
        />

        <SettingsMenuItem label={t('settings.tab.agents')} icon={<Terminal size={15} strokeWidth={1.6} />} active={settingsTab === 'agents'} onClick={() => onSelectSettingsTab('agents')} />

        <SettingsMenuItem label={t('settings.tab.skills')} icon={<Sparkles size={15} strokeWidth={1.6} />} active={settingsTab === 'skills'} onClick={() => onSelectSettingsTab('skills')} />

        <SettingsMenuItem label={t('settings.tab.mcp')} icon={<Server size={15} strokeWidth={1.6} />} active={settingsTab === 'mcp'} onClick={() => onSelectSettingsTab('mcp')} />

        <SettingsMenuItem
          label={t('settings.tab.appearance')}
          icon={<Sun size={15} strokeWidth={1.7} />}
          active={settingsTab === 'appearance'}
          onClick={() => onSelectSettingsTab('appearance')}
        />

        <SettingsMenuItem
          label={t('settings.tab.keyboard')}
          icon={<Keyboard size={15} strokeWidth={1.7} />}
          active={settingsTab === 'keyboard'}
          onClick={() => onSelectSettingsTab('keyboard')}
        />

        <SettingsMenuItem
          label={t('settings.tab.prompts')}
          icon={<MessageSquare size={15} strokeWidth={1.7} />}
          active={settingsTab === 'prompts'}
          onClick={() => onSelectSettingsTab('prompts')}
        />
      </div>
    </>
  )
}

function SettingsMenuItem({ label, icon, active, onClick }: {
  label: string
  icon: React.ReactNode
  active: boolean
  onClick: () => void
}) {
  return (
    <button
      onClick={onClick}
      className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm rounded-lg transition-colors ${
        active
          ? 'bg-bg-subtle text-fg'
          : 'text-fg-secondary hover:text-fg hover:bg-bg-subtle'
      }`}
    >
      {icon}
      {label}
    </button>
  )
}

function ChatSidebar({
  tasks,
  visibleTasks,searchQuery,onSearchChange,taskFilter,onFilterChange,searchHits,searching,searchTruncated,onArchiveTask,
  selectedTaskId,
  selectedWorkspaceKey,
  isLoading,
  error,
  isHealthy,
  updateStatus,
  updateVersion,
  updateErrorPhase,
  onUpdateClick,
  onSelectTask,
  onCreateTask,
  onDeleteTask,
  onOpenSettings,
  onRenameProject,
  onRenameTask,
  onOpenInFinder,
  onCopyText,
  onRemoveProject,
  projectNames,
  taskNames,
  t
}: {
  tasks: Task[]
  visibleTasks?:Task[]
  searchQuery?:string
  onSearchChange?:(value:string)=>void
  taskFilter?:TaskListFilter
  onFilterChange?:(filter:TaskListFilter)=>void
  searchHits?:Record<string,TaskSearchHit>
  searching?:boolean
  searchTruncated?:boolean
  onArchiveTask?:(taskId:string,workspaceKey:string,archived:boolean)=>void
  selectedTaskId: string | null
  selectedWorkspaceKey?: string | null
  isLoading: boolean
  error: Error | null
  isHealthy: boolean
  updateStatus: UpdateStatus
  updateVersion: string
  updateErrorPhase: UpdaterErrorPhase
  onUpdateClick: () => void
  onSelectTask: (taskId: string, workspaceKey: string,transcriptIndex?:number) => void
  onCreateTask: (repoRoot?: string) => void
  onDeleteTask: (taskId: string, workspaceKey: string) => void
  onOpenSettings: () => void
  onRenameProject: (repoRoot: string, newName: string) => void
  onRenameTask: (taskId: string, workspaceKey: string, newName: string) => void
  onOpenInFinder: (path: string) => void
  onCopyText: (text: string) => void
  onRemoveProject: (repoRoot: string) => void
  projectNames: Record<string, string>
  taskNames: Record<string, string>
  t: TFunction
}) {
  type SidebarMenuState =
    | {
        kind: 'project'
        repoRoot: string
        projectName: string
        anchor: SidebarMenuAnchor
      }
    | {
        kind: 'task'
        task: Task
        displayName: string
        isPinned: boolean
        anchor: SidebarMenuAnchor
      }
    | null

  const [menuState, setMenuState] = useState<SidebarMenuState>(null)
  const [renamingRepoRoot, setRenamingRepoRoot] = useState<string | null>(null)
  const [renamingTask, setRenamingTask] = useState<Task | null>(null)

  const [pinnedTaskIds, setPinnedTaskIds] = useState<string[]>(() => readStringArraySetting('buddy.pinnedTaskIds'))
  const [collapsedProjectKeys, setCollapsedProjectKeys] = useState<string[]>(() => readStringArraySetting('buddy.collapsedProjectKeys'))
  const [expandedTaskProjects, setExpandedTaskProjects] = useState<Set<string>>(new Set())
  const [confirmState, setConfirmState] = useState<{ title: string; message: string; onConfirm: () => void } | null>(null)
  const selectedMatches = tasks.filter(task=>task.task_id===selectedTaskId)
  const selectedTaskKey = selectedTaskId && selectedWorkspaceKey
    ? taskIdentity(selectedTaskId,selectedWorkspaceKey)
    : selectedMatches.length===1 ? taskKey(selectedMatches[0]) : null
  const scopedPins = scopeTaskPreferences(pinnedTaskIds, tasks)
  const scopedProjects = scopeProjectPreferences(collapsedProjectKeys, tasks, projectNames)
  const scopedNames = scopeTaskPreferenceMap(taskNames ?? {}, tasks)
  useEffect(() => {
    if (isLoading || !tasks.length) return
    if (JSON.stringify(scopedPins)!==JSON.stringify(pinnedTaskIds)) {
      setPinnedTaskIds(scopedPins);writeStringArraySetting('buddy.pinnedTaskIds',scopedPins)
    }
    if (JSON.stringify(scopedProjects)!==JSON.stringify(collapsedProjectKeys)) {
      setCollapsedProjectKeys(scopedProjects);writeStringArraySetting('buddy.collapsedProjectKeys',scopedProjects)
    }
  }, [tasks,isLoading,pinnedTaskIds,collapsedProjectKeys,projectNames])


  const closeMenu = useCallback(() => setMenuState(null), [])

  const togglePin = useCallback((taskId: string) => {
    setPinnedTaskIds(prev => {
      const safe = scopeTaskPreferences(prev,tasks)
      const next = safe.includes(taskId) ? safe.filter(id => id !== taskId) : [...safe, taskId]
      writeStringArraySetting('buddy.pinnedTaskIds', next)
      return next
    })
  }, [tasks])

  const toggleProject = useCallback((projectKey: string) => {
    setCollapsedProjectKeys(prev => {
      const safe = scopeProjectPreferences(prev,tasks,projectNames)
      const wasCollapsed = safe.includes(projectKey)
      const next = wasCollapsed
        ? safe.filter(key => key !== projectKey)
        : [...safe, projectKey]
      writeStringArraySetting('buddy.collapsedProjectKeys', next)
      // When expanding a project, reset task expand state so only first 10 tasks show
      if (wasCollapsed) {
        setExpandedTaskProjects(p => {
          if (!p.has(projectKey)) return p
          const s = new Set(p)
          s.delete(projectKey)
          return s
        })
      }
      return next
    })
  }, [tasks,projectNames])

  const toggleTaskExpand = useCallback((projectKey: string) => {
    setExpandedTaskProjects(prev => {
      const next = new Set(prev)
      if (next.has(projectKey)) next.delete(projectKey)
      else next.add(projectKey)
      return next
    })
  }, [])

  const { pinnedTasks, groupedTasks } = groupTasks(visibleTasks??tasks.filter(t=>!t.archived_at), scopedPins)

  // Open the project menu from the "..." button (right-aligned to the button) or a right-click.
  const openProjectMenu = useCallback((repoRoot: string, projectName: string, anchor: SidebarMenuAnchor) => {
    setMenuState({ kind: 'project', repoRoot, projectName, anchor })
  }, [])

  // Open the task menu from the "..." button (right-aligned to the button) or a right-click.
  const openTaskMenu = useCallback((task: Task, displayName: string, isPinned: boolean, anchor: SidebarMenuAnchor) => {
    setMenuState({ kind: 'task', task, displayName, isPinned, anchor })
  }, [])

  return (
    <>
      <div className="px-4 pt-2 pb-2">
        <div className="flex items-center gap-2">
          <div className="text-xl font-bold flex-1 flex items-center gap-2">
            <img src={logo} alt="Buddy" className="w-7 h-7 shrink-0" draggable={false} />
            {t('app.brand')}
          </div>
          {(updateStatus === 'available' || updateStatus === 'downloading' || updateStatus === 'downloaded' || updateStatus === 'installing' || updateStatus === 'error') && (
            <button
              onClick={onUpdateClick}
              disabled={updateStatus === 'downloading' || updateStatus === 'installing'}
              className={`px-2 py-0.5 text-[10px] font-medium rounded-full flex items-center gap-1 ${
                updateStatus === 'downloading' || updateStatus === 'installing'
                  ? 'bg-accent-soft text-fg-secondary cursor-default'
                  : updateStatus === 'downloaded'
                    ? 'bg-accent-primary text-fg-inverse hover:bg-accent-primary-hover'
                    : updateStatus === 'error'
                      ? 'bg-red-500/10 text-red-500 hover:bg-red-500/20'
                      : 'bg-accent-soft text-accent-primary hover:bg-accent-soft-hover'
              }`}
            >
              {updateStatus === 'downloaded'
                ? <RotateCw size={10} strokeWidth={2.5} />
                : updateStatus === 'installing'
                  ? <RotateCw size={10} strokeWidth={2.5} className="animate-spin" />
                  : updateStatus === 'error'
                    ? <AlertCircle size={10} strokeWidth={2.5} />
                    : <Upload size={10} strokeWidth={2.5} />}
              {updateStatus === 'downloading'
                ? t('updater.sidebarDownloading')
                : updateStatus === 'installing'
                  ? t('updater.sidebarInstalling')
                  : updateStatus === 'error'
                    ? updateErrorPhase === 'download'
                      ? t('updater.sidebarDownloadFailed')
                      : updateErrorPhase === 'install'
                        ? t('updater.sidebarInstallFailed')
                        : updateErrorPhase === 'check'
                          ? t('updater.sidebarCheckFailed')
                          : t('updater.sidebarFailed')
                    : updateStatus === 'downloaded'
                      ? t('updater.sidebarReady', { version: updateVersion })
                      : t('updater.sidebarUpdate', { version: updateVersion })}
            </button>
          )}
        </div>
        <div className="text-xs text-fg-secondary">{t('app.tagline')}</div>
      </div>

      <div className="px-4 py-2">
        <button
          onClick={() => onCreateTask()}
          className="w-full px-4 py-2 bg-accent-soft text-fg rounded-lg hover:bg-accent-soft-hover transition-colors flex items-center justify-center gap-2"
        >
          <SquarePlus size={14} strokeWidth={2} />
          {t('sidebar.newTask')}
        </button>
      </div>

      {onSearchChange&&<div className="px-3 pb-2 flex flex-col gap-1.5">
        <label className="flex gap-1.5 items-center rounded-md border border-border px-2 py-1.5 text-fg-muted">
          <Search size={13}/><input aria-label={t('sidebar.taskSearch')} value={searchQuery??''} onChange={e=>onSearchChange(e.target.value)} placeholder={t('sidebar.taskSearch')} className="w-full min-w-0 text-xs bg-transparent text-fg outline-none"/>
          {searching&&<span className="animate-pulse">…</span>}
        </label>
        <select aria-label={t('sidebar.taskFilter')} value={taskFilter??'all'} onChange={e=>onFilterChange?.(e.target.value as TaskListFilter)} className="rounded border border-border bg-bg px-2 py-1 text-xs">
          {(['all','running','failed','pending','archived'] as const).map(filter=><option key={filter} value={filter}>{t(('sidebar.filter.'+filter) as TranslationKey)}</option>)}
        </select>
        {searchTruncated&&<span className="text-xs text-fg-muted">{t('sidebar.searchLimited')}</span>}
      </div>}
      <div className="flex-1 overflow-y-auto overflow-x-hidden px-2">
        {!isHealthy ? (
          <div className="px-2 py-4 text-center text-danger text-sm">
            <div className="mb-2">{t('sidebar.notHealthy')}</div>
            <div className="text-xs text-fg-muted">
              {t('sidebar.notHealthyHint')}<code className="bg-bg-muted px-1 rounded">Buddy</code>
            </div>
          </div>
        ) : isLoading ? (
          <div className="px-2 py-4 text-center text-fg-muted text-sm">
            {t('common.loading')}
          </div>
        ) : error ? (
          <div className="px-2 py-4 text-center text-danger text-sm">
            {t('sidebar.loadFailed', { message: error.message })}
          </div>
        ) : Object.keys(groupedTasks).length === 0 && pinnedTasks.length === 0 ? (
          <div className="px-2 py-4 text-center text-fg-muted text-sm">
            {t('sidebar.empty')}
          </div>
        ) : (
          <>
            {pinnedTasks.length > 0 && (
              <>
                <div className="px-2 pt-2 pb-1 text-xs text-fg-muted font-medium">{t('sidebar.pinned')}</div>
                {pinnedTasks.map((task) => {
                  const isSelected = selectedTaskKey === taskKey(task)
                  const unread = isTaskUnread(task, selectedTaskKey)
                  const proj = projectNameForTask(task, projectNames)
                  const displayName = displayNameForTask(task, scopedNames)
                  const match=searchHits?.[taskKey(task)]
                  return (
                    <div
                      key={taskKey(task)}
                      onClick={() => searchHits?.[taskKey(task)]?.transcriptIndex!=null?onSelectTask(task.task_id,task.workspace_key,searchHits[taskKey(task)].transcriptIndex):onSelectTask(task.task_id,task.workspace_key)}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        openTaskMenu(task, displayName, true, { x: e.clientX, y: e.clientY, align: 'left' })
                      }}
                      title={`${displayName}\n${task.workspace_key}${match?'\n'+match.snippet:''}`}
                      className={`group/task w-full ${match&&searchQuery?.trim()?'h-10':'h-7'} text-left px-3 ml-2 rounded-md mb-0.5 transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-bg-subtle'
                          : 'hover:bg-bg-subtle'
                      } ${task.status === 'DONE' ? 'task-done' : ''}`}
                    >
                      <div className="flex h-full items-center gap-2">
                        <TaskStatusIcon status={task.status} dimmed={!unread} />
                        <span className={`text-xs truncate flex-1 ${
                            isSelected ? 'text-fg' : 'text-fg-secondary'
                        }`}>
                          <span className="block truncate">{displayName}{task.archived_at&&<Archive size={11} className="inline ml-1"/>}</span>
                          {match&&searchQuery?.trim()&&<span className="block truncate text-[10px] text-fg-muted">{match.snippet}</span>}
                        </span>
                        <span className="text-xs text-fg-muted truncate max-w-[60px]">{proj}</span>
                        {task.updated_at && (
                          <span className="text-xs text-fg-muted flex-shrink-0 group-hover/task:hidden">
                            {formatRelativeTime(task.updated_at, t)}
                          </span>
                        )}
                        <div className="relative hidden group-hover/task:flex items-center gap-0.5 flex-shrink-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
                              openTaskMenu(task, displayName, true, { x: rect.right, y: rect.bottom, align: 'right' })
                            }}
                            className="w-5 h-5 flex items-center justify-center rounded text-fg-muted hover:text-fg hover:bg-bg-muted"
                            title={t('sidebar.tooltipMore')}
                          >
                            <Ellipsis size={14} strokeWidth={2} />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); togglePin(taskKey(task)) }}
                            className="w-5 h-5 flex items-center justify-center rounded text-accent hover:text-accent-hover hover:bg-bg-muted"
                            title={t('sidebar.tooltipUnpin')}
                          >
                            <Pin size={13} fill="currentColor" strokeWidth={2} style={{ transform: 'rotate(-30deg)' }} />
                          </button>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </>
            )}
            <div className="px-2 pt-2 pb-1 text-xs text-fg-muted font-medium">{t('sidebar.projects')}</div>
            {Object.entries(groupedTasks).map(([projectKey, workspaceTasks]) => {
              const hasSelected = workspaceTasks.some(t => taskKey(t) === selectedTaskKey)
              const repoRoot = workspaceTasks[0]?.repo_root || ''
              const projectLabel = projectNameForTask(workspaceTasks[0], projectNames)
              const isCollapsed = !searchQuery?.trim()&&scopedProjects.includes(projectKey)
              const isExpanded = !isCollapsed
              return (
                <div key={projectKey} className="mb-0">
                  <div
                    role="button"
                    tabIndex={0}
                    aria-expanded={isExpanded}
                    onClick={() => toggleProject(projectKey)}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      openProjectMenu(repoRoot, projectLabel, { x: e.clientX, y: e.clientY, align: 'left' })
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        toggleProject(projectKey)
                      }
                    }}
                    title={repoRoot || projectLabel}
                    className={`group flex items-center gap-2 px-2 py-1 text-sm rounded-md hover:bg-bg-subtle cursor-pointer focus:outline-none ${
                    hasSelected ? 'text-fg' : 'text-fg-secondary'
                  }`}>
                    <FolderIcon isOpen={isExpanded} />
                    <span className="truncate flex-1">{projectLabel}</span>
                    <div className="relative">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
                          openProjectMenu(repoRoot, projectLabel, { x: rect.right, y: rect.bottom, align: 'right' })
                        }}
                        className={`w-5 h-5 flex items-center justify-center rounded text-fg-muted hover:text-fg hover:bg-bg-muted transition-opacity ${menuState?.kind === 'project' && menuState.repoRoot === repoRoot ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}
                        title={t('sidebar.tooltipMore')}
                      >
                        <Ellipsis size={14} strokeWidth={2} />
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); onCreateTask(workspaceTasks[0]?.repo_root) }}
                      className="opacity-0 group-hover:opacity-100 w-5 h-5 flex items-center justify-center rounded text-fg-muted hover:text-fg hover:bg-bg-muted transition-opacity"
                      title={t('sidebar.tooltipNewInProject')}
                    >
                      <SquarePlus size={14} strokeWidth={2} />
                    </button>
                  </div>
                  {!isExpanded ? null : workspaceTasks.length === 0 ? (
                    <div className="px-3 py-1.5 ml-2 text-xs text-fg-muted">{t('sidebar.noConversation')}</div>
                  ) : (
                    <div className="pt-0.5">
                      {((searchQuery?.trim()||expandedTaskProjects.has(projectKey)) ? workspaceTasks : workspaceTasks.slice(0, 10)).map((task) => {
                      const isSelected = selectedTaskKey === taskKey(task)
                      const unread = isTaskUnread(task, selectedTaskKey)
                      const displayName = displayNameForTask(task, scopedNames)
                      const match=searchHits?.[taskKey(task)]
                      const isPinned = scopedPins.includes(taskKey(task))
                      return (
                        <div
                          key={taskKey(task)}
                          onClick={() => searchHits?.[taskKey(task)]?.transcriptIndex!=null?onSelectTask(task.task_id,task.workspace_key,searchHits[taskKey(task)].transcriptIndex):onSelectTask(task.task_id,task.workspace_key)}
                          onContextMenu={(e) => {
                            e.preventDefault()
                            e.stopPropagation()
                            openTaskMenu(task, displayName, isPinned, { x: e.clientX, y: e.clientY, align: 'left' })
                          }}
                          title={`${displayName}\n${task.workspace_key}${match?'\n'+match.snippet:''}`}
                          className={`group/task w-full ${match&&searchQuery?.trim()?'h-10':'h-7'} text-left px-3 ml-2 rounded-md mb-0.5 transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-bg-subtle'
                              : 'hover:bg-bg-subtle'
                          } ${task.status === 'DONE' ? 'task-done' : ''}`}
                        >
                          <div className="flex h-full items-center gap-2">
                            <TaskStatusIcon status={task.status} dimmed={!unread} />
                            <span className={`text-xs truncate flex-1 ${
                          isSelected ? 'text-fg' : 'text-fg-secondary'
                            }`}>
                              <span className="block truncate">{displayName}{task.archived_at&&<Archive size={11} className="inline ml-1"/>}</span>
                              {match&&searchQuery?.trim()&&<span className="block truncate text-[10px] text-fg-muted">{match.snippet}</span>}
                            </span>
                            {task.updated_at && (
                              <span className="text-xs text-fg-muted flex-shrink-0 group-hover/task:hidden">
                                {formatRelativeTime(task.updated_at, t)}
                              </span>
                            )}
                            <div className="relative hidden group-hover/task:flex items-center gap-0.5 flex-shrink-0">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
                                  openTaskMenu(task, displayName, isPinned, { x: rect.right, y: rect.bottom, align: 'right' })
                                }}
                                className="w-5 h-5 flex items-center justify-center rounded text-fg-muted hover:text-fg hover:bg-bg-muted"
                                title={t('sidebar.tooltipMore')}
                              >
                                <Ellipsis size={14} strokeWidth={2} />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => { e.stopPropagation(); togglePin(taskKey(task)) }}
                                className={`w-5 h-5 flex items-center justify-center rounded hover:bg-bg-muted ${isPinned ? 'text-accent hover:text-accent-hover' : 'text-fg-muted hover:text-accent'}`}
                                title={isPinned ? t('sidebar.tooltipUnpin') : t('sidebar.tooltipPin')}
                              >
                                <Pin size={13} strokeWidth={2} style={{ transform: 'rotate(-30deg)' }} />
                              </button>
                            </div>
                          </div>
                        </div>
                      )
                    })}
                    {!searchQuery?.trim()&&workspaceTasks.length > 10 && (
                      <button
                        onClick={() => toggleTaskExpand(projectKey)}
                        className="text-xs text-fg-secondary hover:text-fg py-1 ml-5"
                      >
                        {expandedTaskProjects.has(projectKey) ? t('sidebar.tasksCollapse') : t('sidebar.tasksExpand')}
                      </button>
                    )}
                    </div>
                  )}
                </div>
              )
            })}
          </>
        )}
      </div>

      {menuState && (
        <SidebarActionMenu anchor={menuState.anchor} onClose={closeMenu}>
          {menuState.kind === 'project' ? (
            <ProjectActionsMenu
              projectName={menuState.projectName}
              onRename={() => { setMenuState(null); setRenamingRepoRoot(menuState.repoRoot) }}
              onCopyDirectory={() => { setMenuState(null); onCopyText(menuState.repoRoot) }}
              onOpenInFinder={() => { setMenuState(null); onOpenInFinder(menuState.repoRoot) }}
              onRemove={() => {
                setMenuState(null)
                setConfirmState({
                  title: t('sidebar.removeProjectTitle'),
                  message: t('sidebar.confirmRemoveProject', { name: menuState.projectName }),
                  onConfirm: () => onRemoveProject(menuState.repoRoot)
                })
              }}
              t={t}
            />
          ) : (
            <TaskActionsMenu
              isPinned={menuState.isPinned}
              archiveLabel={onArchiveTask&&(menuState.task.archived_at||['DONE','CANCELLED'].includes(menuState.task.status))?(menuState.task.archived_at?t('sidebar.unarchiveTask'):t('sidebar.archiveTask')):undefined}
              onArchive={()=>{setMenuState(null);onArchiveTask?.(menuState.task.task_id,menuState.task.workspace_key,!menuState.task.archived_at)}}
              onRename={() => { setMenuState(null); setRenamingTask(menuState.task) }}
              onCopyName={() => { setMenuState(null); onCopyText(menuState.displayName) }}
              onOpenInFinder={() => { setMenuState(null); onOpenInFinder(menuState.task.task_dir) }}
              onTogglePin={() => { setMenuState(null); togglePin(taskKey(menuState.task)) }}
              onDelete={() => {
                setMenuState(null)
                setConfirmState({
                  title: t('sidebar.deleteTaskTitle'),
                  message: t('sidebar.confirmDeleteTask', { id: menuState.task.task_id }),
                  onConfirm: () => onDeleteTask(menuState.task.task_id, menuState.task.workspace_key)
                })
              }}
              t={t}
            />
          )}
        </SidebarActionMenu>
      )}

      {renamingRepoRoot && (
        <RenameDialog
          currentName={projectNames[renamingRepoRoot] || renamingRepoRoot.replace(/\/+$/, '').split('/').pop() || ''}
          onConfirm={(newName) => {
            onRenameProject(renamingRepoRoot, newName)
            setRenamingRepoRoot(null)
          }}
          onCancel={() => setRenamingRepoRoot(null)}
          t={t}
        />
      )}

      {renamingTask && (
        <RenameDialog
          currentName={displayNameForTask(renamingTask,scopedNames)}
          title={t('sidebar.renameTaskTitle')}
          onConfirm={(newName) => {
            onRenameTask(renamingTask.task_id, renamingTask.workspace_key, newName)
            setRenamingTask(null)
          }}
          onCancel={() => setRenamingTask(null)}
          t={t}
        />
      )}

      <div className="p-4 border-t border-border-subtle">
        <button
          onClick={onOpenSettings}
          className="w-full flex items-center gap-2 px-3 py-2 text-sm text-fg-secondary hover:text-fg hover:bg-bg-subtle rounded-lg transition-colors"
        >
          <SettingsIcon size={16} strokeWidth={2} />
          {t('sidebar.settings')}
        </button>
      </div>

      {confirmState && (
        <ConfirmDialog
          title={confirmState.title}
          message={confirmState.message}
          onConfirm={confirmState.onConfirm}
          onCancel={() => setConfirmState(null)}
        />
      )}
    </>
  )
}

function ProjectActionsMenu({
  projectName,
  onRename,
  onCopyDirectory,
  onOpenInFinder,
  onRemove,
  t
}: {
  projectName: string
  onRename: () => void
  onCopyDirectory: () => void
  onOpenInFinder: () => void
  onRemove: () => void
  t: TFunction
}) {
  return (
    <>
      <SidebarMenuItem icon={<SquarePen size={13} strokeWidth={2} />} onSelect={onRename}>
        {t('sidebar.menuRename')}
      </SidebarMenuItem>
      <SidebarMenuItem icon={<Copy size={13} strokeWidth={2} />} onSelect={onCopyDirectory}>
        {t('sidebar.menuCopyProjectDirectory')}
      </SidebarMenuItem>
      <SidebarMenuItem icon={<FolderOpen size={13} strokeWidth={2} />} onSelect={onOpenInFinder}>
        {t('sidebar.menuOpenInFinder')}
      </SidebarMenuItem>
      <SidebarMenuDivider />
      <SidebarMenuItem icon={<Trash2 size={13} strokeWidth={2} />} danger onSelect={onRemove}>
        {t('sidebar.menuRemove')}
      </SidebarMenuItem>
    </>
  )
}

function TaskActionsMenu({
  isPinned,archiveLabel,onArchive,
  onRename,
  onCopyName,
  onOpenInFinder,
  onTogglePin,
  onDelete,
  t
}: {
  isPinned: boolean
  archiveLabel?:string
  onArchive?:()=>void
  onRename: () => void
  onCopyName: () => void
  onOpenInFinder: () => void
  onTogglePin: () => void
  onDelete: () => void
  t: TFunction
}) {
  return (
    <>
      <SidebarMenuItem icon={<SquarePen size={13} strokeWidth={2} />} onSelect={onRename}>
        {t('sidebar.menuRenameTask')}
      </SidebarMenuItem>
      <SidebarMenuItem icon={<Copy size={13} strokeWidth={2} />} onSelect={onCopyName}>
        {t('sidebar.menuCopyTaskName')}
      </SidebarMenuItem>
      <SidebarMenuItem icon={<FolderOpen size={13} strokeWidth={2} />} onSelect={onOpenInFinder}>
        {t('sidebar.menuOpenInFinder')}
      </SidebarMenuItem>
      <SidebarMenuItem
        icon={<Pin size={13} fill="currentColor" strokeWidth={2} style={{ transform: 'rotate(-30deg)' }} />}
        onSelect={onTogglePin}
      >
        {isPinned ? t('sidebar.menuUnpinTask') : t('sidebar.menuPinTask')}
      </SidebarMenuItem>
      {archiveLabel&&onArchive&&<SidebarMenuItem icon={<Archive size={13}/>} onSelect={onArchive}>{archiveLabel}</SidebarMenuItem>}
      <SidebarMenuDivider />
      <SidebarMenuItem icon={<Trash2 size={13} strokeWidth={2} />} danger onSelect={onDelete}>
        {t('sidebar.menuDeleteTask')}
      </SidebarMenuItem>
    </>
  )
}

function FolderIcon({ isOpen }: { isOpen: boolean }) {
  return isOpen
    ? <FolderOpen size={14} strokeWidth={2} className="flex-shrink-0" />
    : <Folder size={14} strokeWidth={2} className="flex-shrink-0" />
}

function formatRelativeTime(iso: string, t: TFunction): string {
  const diff = Date.now() - new Date(iso).getTime()
  if (Number.isNaN(diff) || diff < 0) return ''
  const sec = Math.floor(diff / 1000)
  if (sec < 60) return t('time.justNow')
  const min = Math.floor(sec / 60)
  if (min < 60) return t('time.minute', { n: min })
  const hour = Math.floor(min / 60)
  if (hour < 24) return t('time.hour', { n: hour })
  const day = Math.floor(hour / 24)
  if (day < 30) return t('time.day', { n: day })
  const month = Math.floor(day / 30)
  if (month < 12) return t('time.month', { n: month })
  return t('time.year', { n: Math.floor(month / 12) })
}

function RenameDialog({
  currentName,
  onConfirm,
  onCancel,
  t,
  title
}: {
  currentName: string
  onConfirm: (newName: string) => void
  onCancel: () => void
  t: TFunction
  title?: string
}) {
  const [name, setName] = useState(currentName)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  // Handle Escape at document level so it works regardless of focus position
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onCancel()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onCancel])

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = name.trim()
    if (trimmed && trimmed !== currentName) {
      onConfirm(trimmed)
    } else {
      onCancel()
    }
  }

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" data-buddy-modal onClick={onCancel} onKeyDown={(e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onCancel()
      }
    }}>
      <div className="bg-bg-elevated rounded-xl shadow-xl w-[360px] p-5" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-sm font-semibold mb-3">{title || t('sidebar.renameTitle')}</h3>
        <form onSubmit={handleSubmit}>
          <input
            ref={inputRef}
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full px-3 py-2 border border-border rounded-lg focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent bg-bg text-sm"
          />
          <div className="flex justify-end gap-2 mt-4">
            <button
              type="button"
              onClick={onCancel}
              className="px-3 py-1.5 text-sm text-fg hover:bg-bg-subtle rounded-lg transition-colors"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={!name.trim()}
              className="px-3 py-1.5 text-sm bg-accent-primary text-fg-inverse rounded-lg hover:bg-accent-primary-hover transition-colors disabled:opacity-50"
            >
              {t('common.confirm')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

import { useAgentInventory, useAgentUpdatesController } from './hooks/useAgentUpdates'
import { AgentUpdateIndicator, AgentUpdateNotice } from './components/settings/AgentUpdateStatus'
import { modelMemoryKey, readModelMemory } from './lib/agent-memory'
import { useQuery, useQueries } from '@tanstack/react-query'
import { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import { ChevronDown, FolderOpen, GitBranch, X, Image as ImageIcon, File as FileIcon } from 'lucide-react'
import { useHealthCheck, useBootstrap, useTasks, useTaskDetail, useCreateTask, useSendMessage, useStartTask, useInterrupt, useDeleteTask, useEnqueueInstruction, useDequeueInstruction, useClearInstructionQueue, useInterruptAndInsert, useGitStatus, useScheduledRetry, useTaskSearch, useTaskArchive } from './hooks/useBuddy'
import { ChangesModal } from './components/ChangesModal'
import { hasGitChangedFiles } from './components/FileStatus'
import { useCancelTask } from './hooks/useBuddy'
import { BranchModal } from './components/BranchModal'
import { useTheme } from './hooks/useTheme'
import { useT, useLanguage } from './hooks/useI18n'
import { setServerLocale } from './lib/i18n'
import type { TFunction } from './hooks/useI18n'
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts'
import type { ShortcutActions } from './hooks/useKeyboardShortcuts'
import { TitleBar } from './components/TitleBar'
import { Sidebar } from './components/Sidebar'
import { ChatArea } from './components/ChatArea'
import { StatusBar } from './components/StatusBar'
import { SettingsContent, SettingsTab } from './components/SettingsContent'
import { Switch } from './components/Switch'
import { UpdateNotification } from './components/UpdateNotification'
import { useUpdater } from './hooks/useUpdater'
import { ACTOR_LABEL_KEY, Actor, modelOptionLabel } from './lib/format'
import { isTaskReadyToStart, isTaskQueued, queuedPosition } from './lib/taskState'
import type { Task } from '../shared/types'
import { readStringArraySetting, visibleTasksForShortcuts, markTaskAsRead, readLastSelectedTask, saveLastSelectedTask, clearLastSelectedTask, readTaskNames, writeTaskNames, taskIdentity, taskKey, scopeTaskPreferenceMap, migrateReadState, filterTaskList, scopeTaskPreferences, scopeProjectPreferences, type TaskListFilter } from './lib/taskList'
import type { GlobalSettings, InstructionQueueItem, Attachment, AttachmentMeta, Launcher } from '../shared/types'
import { IMAGE_EXTS, MIME_MAP, EXT_ICON_MAP, isImageAttachment, generateAttachmentId, ensureMimeType } from './lib/attachments'
import { DEFAULT_LAUNCHER_ORDER, normalizeGlobalSettings, normalizeLauncher } from '../shared/defaults'
import { selectableAgentIds, resolveEffectiveAgentLaunch } from '../shared/agents'
import { TASK_ID_MAX_CODE_POINTS, validateTaskId } from '../shared/task-id'

export default function App() {
  const t = useT()
  const [isSidebarOpen, setIsSidebarOpen] = useState(true)
  const [isStatusBarOpen, setIsStatusBarOpen] = useState(true)
  const [sidebarWidth, setSidebarWidth] = useState(240)
  const [statusBarWidth, setStatusBarWidth] = useState(280)
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(() => readLastSelectedTask()?.taskId ?? null)
  const [selectedWorkspaceKey, setSelectedWorkspaceKey] = useState<string | null>(() => readLastSelectedTask()?.workspaceKey ?? null)
  // Track just-created task to prevent auto-select from overriding its selection
  const justCreatedTaskId = useRef<string | null>(null)
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [showTaskDoneChanges, setShowTaskDoneChanges] = useState(false)
  const [pendingRepoRoot, setPendingRepoRoot] = useState<string | null>(null)
  const [view, setView] = useState<'chat' | 'settings'>('chat')
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('general')
  const [isFullScreen, setIsFullScreen] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [taskAttachments, setTaskAttachments] = useState<Record<string, Attachment[]>>({})
  const [projectNames, setProjectNames] = useState<Record<string, string>>(() => {
    try {
      return JSON.parse(localStorage.getItem('buddy.projectNames') || '{}')
    } catch { return {} }
  })
  const [taskNames, setTaskNames] = useState<Record<string, string>>(() => readTaskNames())
  const [taskFilter,setTaskFilter]=useState<TaskListFilter>('all')
  const [taskSearch,setTaskSearch]=useState('')
  const [debouncedSearch,setDebouncedSearch]=useState('')
  const [searchJump,setSearchJump]=useState<{taskKey:string;index:number;nonce:number}|null>(null)
  useEffect(()=>{const timer=setTimeout(()=>setDebouncedSearch(taskSearch.trim()),300);return()=>clearTimeout(timer)},[taskSearch])
  const searchResults=useTaskSearch(debouncedSearch)
  const archiveTask=useTaskArchive()

  useTheme()
  const updater = useUpdater()
  const [agentUpdateScroll,setAgentUpdateScroll]=useState(0)
  const openAgentUpdates=()=>{setView('settings');setSettingsTab('agents');setAgentUpdateScroll(n=>n+1)}
  const agentUpdates=useAgentUpdatesController(openAgentUpdates)
  const indicatedAgentBatch=agentUpdates.data?.activeBatch || (agentUpdates.data?.lastCompletedBatch?.items.some(item=>['failed','interrupted'].includes(item.status))?agentUpdates.data.lastCompletedBatch:undefined)

  useEffect(()=>{
    if(agentUpdateScroll && view==='settings' && settingsTab==='agents') {
      const frame=requestAnimationFrame(()=>document.querySelector('#agent-active-updates, #agent-last-update')?.scrollIntoView({block:'nearest'}))
      return ()=>cancelAnimationFrame(frame)
    }
  },[agentUpdateScroll,view,settingsTab])

  useEffect(() => {
    window.api.isFullScreen().then(setIsFullScreen).catch(() => {})
    const cleanup = window.api.onFullScreenChange(setIsFullScreen)
    return cleanup
  }, [])

  // Sync language to main process for menu i18n
  const language = useLanguage()
  useEffect(() => {
    window.api.updateMenuLanguage(language)
  }, [language])

  const { data: isHealthy, isLoading: isCheckingHealth, error: healthError } = useHealthCheck()
  const { data: bootstrap, isLoading: isLoadingBootstrap, error: bootstrapError } = useBootstrap()
  const { data: tasks = [], isLoading: isLoadingTasks, error: tasksError } = useTasks()
  const selectedTaskKey = selectedTaskId && selectedWorkspaceKey ? taskIdentity(selectedTaskId, selectedWorkspaceKey) : null
  const { data: taskDetail } = useTaskDetail(selectedTaskKey ? selectedTaskId : null, selectedWorkspaceKey ?? undefined)
  const scopedTaskNames = useMemo(() => tasks.length ? scopeTaskPreferenceMap(taskNames, tasks) : taskNames, [tasks, taskNames])
  const searchHits=useMemo(()=>Object.fromEntries((debouncedSearch===taskSearch.trim()?searchResults.data?.hits??[]:[]).map(hit=>[taskIdentity(hit.task_id,hit.workspace_key),hit])),[searchResults.data,debouncedSearch,taskSearch])
  const filteredTasks=useMemo(()=>filterTaskList(tasks,taskFilter,taskSearch,scopedTaskNames,projectNames,searchHits),[tasks,taskFilter,taskSearch,scopedTaskNames,projectNames,searchHits])

  useEffect(() => {
    if (!isLoadingTasks && tasks.length) {
      migrateReadState(tasks)
      if (JSON.stringify(taskNames) !== JSON.stringify(scopedTaskNames)) {
        setTaskNames(scopedTaskNames); writeTaskNames(scopedTaskNames)
      }
    }
  }, [tasks, isLoadingTasks, taskNames, scopedTaskNames])

  const changesRepoRoot = taskDetail?.state?.repo_root || null
  const { data: changesGitStatus } = useGitStatus(changesRepoRoot)
  const hasChangedFiles = hasGitChangedFiles(changesGitStatus)

  // Feed main-process locale to renderer language detection as fallback
  useEffect(() => {
    if (bootstrap?.locale) setServerLocale(bootstrap.locale)
  }, [bootstrap?.locale])

  // Clean up stale localStorage values from previous bugs
  useEffect(() => {
    try {
      const last = localStorage.getItem('buddy.lastRepoRoot')
      if (last === '[object Object]' || (last && typeof last !== 'string')) {
        localStorage.removeItem('buddy.lastRepoRoot')
      }
    } catch {}
  }, [])

  // Auto-select: restore last selection or default to first task
  useEffect(() => {
    if (isLoadingTasks || tasks.length === 0) return
    // If current selection still exists in tasks, keep it
    if (selectedTaskKey && tasks.some(t => taskKey(t) === selectedTaskKey)) {
      // Clear the ref once the just-created task appears in the list
      if (justCreatedTaskId.current === selectedTaskKey) {
        justCreatedTaskId.current = null
      }
      return
    }
    // Skip auto-select if we just created a task that hasn't appeared in the list yet
    if (justCreatedTaskId.current) return
    // Otherwise auto-select the first (most recently updated) task
    const legacyMatches = selectedTaskId && !selectedWorkspaceKey ? tasks.filter(t=>t.task_id===selectedTaskId) : []
    const firstTask = legacyMatches.length===1 ? legacyMatches[0] : tasks.find(t=>!t.archived_at)??tasks[0]
    setSelectedTaskId(firstTask.task_id)
    setSelectedWorkspaceKey(firstTask.workspace_key)
    markTaskAsRead(firstTask.task_id, firstTask.workspace_key)
    saveLastSelectedTask(firstTask.task_id, firstTask.workspace_key)
  }, [tasks, isLoadingTasks, selectedTaskId, selectedWorkspaceKey, selectedTaskKey])

  // Keep selected task's read state in sync while viewing
  // (handles updated_at bumps from backend during DONE transition, etc.)
  useEffect(() => {
    if (!selectedTaskId) return
    const selectedTask = tasks.find(t => taskKey(t) === selectedTaskKey)
    if (selectedTask) markTaskAsRead(selectedTask.task_id, selectedTask.workspace_key)
  }, [tasks, selectedTaskId, selectedTaskKey])

  const createTask = useCreateTask()
  const deleteTask = useDeleteTask()
  const sendMessage = useSendMessage()
  const startTask = useStartTask()
  const scheduledRetry=useScheduledRetry()
  const interrupt = useInterrupt()
  const cancelTask = useCancelTask()
  const enqueueInstruction = useEnqueueInstruction()
  const dequeueInstruction = useDequeueInstruction()
  const clearInstructionQueue = useClearInstructionQueue()
  const interruptAndInsert = useInterruptAndInsert()

  const currentDraft = selectedTaskKey ? (drafts[selectedTaskKey] ?? '') : ''
  const currentAttachments = selectedTaskKey ? (taskAttachments[selectedTaskKey] ?? []) : []

  // A startTask mutation is "retrying the health check" when it is in flight, not already
  // showing PINGING, and the task was previously in a connectivity-failed state.
  const taskStatus = taskDetail?.state?.status ?? null
  const healthCheckFailed = taskStatus === 'FAILED' || !!taskDetail?.state?.health_check?.failed_actor
  const isRetryingHealthCheck = startTask.isPending && taskStatus !== 'PINGING' && healthCheckFailed

  const handleDraftChange = useCallback((value: string) => {
    if (!selectedTaskKey) return
    setDrafts(prev => ({ ...prev, [selectedTaskKey]: value }))
  }, [selectedTaskKey])

  const handleAttachmentsChange = useCallback((attachments: Attachment[]) => {
    if (!selectedTaskKey) return
    setTaskAttachments(prev => ({ ...prev, [selectedTaskKey]: attachments }))
  }, [selectedTaskKey])

  const handleSelectTask = useCallback((taskId: string, workspaceKey: string,transcriptIndex?:number) => {
    setSelectedTaskId(taskId)
    setSelectedWorkspaceKey(workspaceKey)
    markTaskAsRead(taskId, workspaceKey)
    saveLastSelectedTask(taskId, workspaceKey)
    setSearchJump(typeof transcriptIndex==='number'?{taskKey:JSON.stringify([workspaceKey,taskId]),index:transcriptIndex,nonce:Date.now()}:null)
  }, [])

  const handleDeleteTask = useCallback(async (taskId: string, workspaceKey: string) => {
    try {
      await deleteTask.mutateAsync({ taskId, workspaceKey })
      const key = taskIdentity(taskId, workspaceKey)
      setDrafts(prev => { const { [key]: _, ...rest } = prev; return rest })
      setTaskAttachments(prev => { const { [key]: _, ...rest } = prev; return rest })
      if (selectedTaskKey === key) {
        setSelectedTaskId(null)
        setSelectedWorkspaceKey(null)
        clearLastSelectedTask()
      }
    } catch (error) {
      console.error('Failed to delete task:', error)
      window.alert(t('sidebar.deleteFail', { message: error instanceof Error ? error.message : String(error) }))
    }
  }, [deleteTask, selectedTaskKey, t])

  const handleRenameProject = useCallback((repoRoot: string, newName: string) => {
    setProjectNames(prev => {
      const next = { ...prev, [repoRoot]: newName }
      try { localStorage.setItem('buddy.projectNames', JSON.stringify(next)) } catch {}
      return next
    })
  }, [])

  const handleRenameTask = useCallback((taskId: string, workspaceKey: string, newName: string) => {
    setTaskNames(prev => {
      const next = { ...prev, [taskIdentity(taskId,workspaceKey)]: newName }
      writeTaskNames(next)
      return next
    })
  }, [])

  const handleOpenInFinder = useCallback((path: string) => {
    window.api.openInFinder(path).catch((err: unknown) => {
      console.error('Failed to open in Finder:', err)
      window.alert(t('sidebar.openInFinderFail', { message: err instanceof Error ? err.message : String(err) }))
    })
  }, [t])

  const handleCopyText = useCallback((text: string) => {
    navigator.clipboard.writeText(text).catch((error: unknown) => {
      console.error('Failed to copy text:', error)
      window.alert(t('sidebar.copyFail', {
        message: error instanceof Error ? error.message : String(error)
      }))
    })
  }, [t])

  const handleRemoveProject = useCallback(async (repoRoot: string) => {
    const projectTasks = tasks.filter(t => t.repo_root === repoRoot)
    for (const task of projectTasks) {
      try {
        await deleteTask.mutateAsync({ taskId: task.task_id, workspaceKey: task.workspace_key })
      } catch (error) {
        console.error('Failed to delete task:', task.task_id, error)
      }
    }
    if (projectTasks.some(t => taskKey(t) === selectedTaskKey)) {
      setSelectedTaskId(null)
      setSelectedWorkspaceKey(null)
      clearLastSelectedTask()
    }
  }, [tasks, deleteTask, selectedTaskKey])

  const handleCreateTask = useCallback(async (
    taskId: string,
    taskText: string,
    repoRoot: string,
    settings: Record<string, unknown>,
    attachments?: Attachment[],
    executionMode: 'immediate' | 'queued' = 'immediate'
  ) => {
    try {
      const finalRepoRoot = (repoRoot && repoRoot !== '/' && repoRoot !== '[object Object]' ? repoRoot : null)
        || (typeof bootstrap?.home_dir === 'string' ? bootstrap.home_dir : '') || ''
      const result = await createTask.mutateAsync({
        task_id: taskId,
        repo_root: finalRepoRoot || undefined,
        task_text: taskText,
        settings,
        execution_mode: executionMode
      })

      // Save attachments to the newly created task directory and update task.md
      if (attachments && attachments.length > 0) {
        const savedPaths: string[] = []
        for (const att of attachments) {
          try {
            let savedPath: string
            if (att.bufferBase64) {
              savedPath = await window.api.saveAttachmentBuffer(
                result.task,
                result.workspace_key,
                att.name,
                att.bufferBase64
              )
            } else if (att.filePath) {
              savedPath = att.filePath
            } else {
              continue
            }
            savedPaths.push(savedPath)
          } catch (err) {
            console.error('Failed to save attachment:', att.name, err)
          }
        }
        // Append attachment paths to task text
        if (savedPaths.length > 0) {
          const attachmentBlock = '\n\n[Attachments]\n' + savedPaths.map(p => `- file://${p}`).join('\n')
          try {
            await window.buddy.updateTaskText(result.task, result.workspace_key, taskText + attachmentBlock)
          } catch (err) {
            console.error('Failed to update task text with attachment paths:', err)
          }
        }
      }

      if (finalRepoRoot && finalRepoRoot !== '[object Object]') {
        try { localStorage.setItem('buddy.lastRepoRoot', finalRepoRoot) } catch {}
      }
      setSelectedTaskId(result.task)
      setSelectedWorkspaceKey(result.workspace_key)
      justCreatedTaskId.current = taskIdentity(result.task,result.workspace_key)
      markTaskAsRead(result.task,result.workspace_key)
      saveLastSelectedTask(result.task, result.workspace_key)
      setShowCreateModal(false)
      setPendingRepoRoot(null)
      // Auto-start immediately if task has real text AND was created with immediate execution.
      // Queued tasks are created as QUEUED and started by the main-process coordinator.
      const hasRealText = taskText.trim().length > 0
      if (hasRealText && executionMode === 'immediate') {
        startTask.mutate({
          taskId: result.task,
          data: { workspace_key: result.workspace_key }
        })
      }
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error)
      // Extract structured backend error details when available.
      const apiMsg = (error as { response?: { data?: { detail?: string } } })?.response?.data?.detail || msg
      window.alert(t('modal.create.failed', { message: apiMsg }))
    }
  }, [bootstrap, createTask, startTask, t])

  const handleOpenCreateModal = useCallback((repoRoot?: unknown) => {
    setPendingRepoRoot(typeof repoRoot === 'string' && repoRoot ? repoRoot : null)
    setShowCreateModal(true)
  }, [])

  const modalDefaultRepoRoot = (() => {
    if (typeof pendingRepoRoot === 'string' && pendingRepoRoot) return pendingRepoRoot
    // Use the currently selected task's project path as default
    if (selectedTaskId) {
      const selectedTask = tasks.find(t => taskKey(t) === selectedTaskKey)
      if (selectedTask?.repo_root) return selectedTask.repo_root
    }
    try {
      const last = localStorage.getItem('buddy.lastRepoRoot')
      if (last && last !== '[object Object]') return last
    } catch {}
    return typeof bootstrap?.home_dir === 'string' ? bootstrap.home_dir : ''
  })()

  const handleSendMessage = useCallback(async (message: string, actor?: string, attachments?: Attachment[]) => {
    if (!selectedTaskId || !selectedWorkspaceKey || !selectedTaskKey) return
    setDrafts(prev => ({ ...prev, [selectedTaskKey]: '' }))
    setTaskAttachments(prev => ({ ...prev, [selectedTaskKey]: [] }))

    let enrichedMessage = message
    const attachmentMeta: AttachmentMeta[] = []
    if (attachments && attachments.length > 0) {
      const savedPaths: string[] = []
      for (const att of attachments) {
        try {
          let savedPath: string
          if (att.bufferBase64) {
            savedPath = await window.api.saveAttachmentBuffer(
              selectedTaskId,
              selectedWorkspaceKey ?? '',
              att.name,
              att.bufferBase64
            )
          } else if (att.filePath) {
            savedPath = att.filePath
          } else {
            continue
          }
          savedPaths.push(savedPath)
          attachmentMeta.push({ path: savedPath, name: att.name, mimeType: ensureMimeType(att), size: att.size })
        } catch (err) {
          console.error('Failed to save attachment:', att.name, err)
        }
      }
      if (savedPaths.length > 0) {
        const fileList = savedPaths.map(p => `- file://${p}`).join('\n')
        enrichedMessage = message
          ? `${message}\n\n[Attachments]\n${fileList}`
          : `[Attachments]\n${fileList}`
      }
    }

    sendMessage.mutate({
      taskId: selectedTaskId,
      data: {
        message: enrichedMessage,
        actor,
        workspace_key: selectedWorkspaceKey ?? undefined,
        attachmentMeta: attachmentMeta.length > 0 ? attachmentMeta : undefined
      }
    })
  }, [selectedTaskId, selectedWorkspaceKey, selectedTaskKey, sendMessage])

  const handleStartTask = useCallback((actor?: string) => {
    if (!selectedTaskId || !selectedWorkspaceKey) return
    startTask.mutate({
      taskId: selectedTaskId,
      data: {
        actor,
        workspace_key: selectedWorkspaceKey ?? undefined
      }
    })
  }, [selectedTaskId, selectedWorkspaceKey, startTask])

  // Retry connectivity check: re-run health check without resuming an actor run.
  // The runner clears the stale failed health_check and re-pings both actors.
  const handleRetryHealthCheck = useCallback(() => {
    if (!selectedTaskId || !selectedWorkspaceKey) return
    startTask.mutate({
      taskId: selectedTaskId,
      data: {
        workspace_key: selectedWorkspaceKey ?? undefined
      }
    })
  }, [selectedTaskId, selectedWorkspaceKey, startTask])

  const handleInterrupt = useCallback(() => {
    if (!selectedTaskId || !selectedWorkspaceKey) return
    interrupt.mutate({
      taskId: selectedTaskId,
      workspaceKey: selectedWorkspaceKey ?? undefined
    })
  }, [selectedTaskId, selectedWorkspaceKey, interrupt])

  const handleCancelTask = useCallback(() => {
    if (!selectedTaskId || !selectedWorkspaceKey) return
    cancelTask.mutate({ taskId: selectedTaskId, workspaceKey: selectedWorkspaceKey ?? undefined }, {
      onError: error => window.alert(error instanceof Error ? error.message : String(error))
    })
  }, [selectedTaskId, selectedWorkspaceKey, cancelTask])

  const handleEnqueueInstruction = useCallback(async (content: string, attachments?: Attachment[]) => {
    if (!selectedTaskId || !selectedWorkspaceKey || !selectedTaskKey) return
    setDrafts(prev => ({ ...prev, [selectedTaskKey]: '' }))
    setTaskAttachments(prev => ({ ...prev, [selectedTaskKey]: [] }))

    let enrichedContent = content
    const attachmentMeta: AttachmentMeta[] = []
    if (attachments && attachments.length > 0) {
      const savedPaths: string[] = []
      for (const att of attachments) {
        try {
          let savedPath: string
          if (att.bufferBase64) {
            savedPath = await window.api.saveAttachmentBuffer(
              selectedTaskId,
              selectedWorkspaceKey ?? '',
              att.name,
              att.bufferBase64
            )
          } else if (att.filePath) {
            savedPath = att.filePath
          } else {
            continue
          }
          savedPaths.push(savedPath)
          attachmentMeta.push({ path: savedPath, name: att.name, mimeType: ensureMimeType(att), size: att.size })
        } catch (err) {
          console.error('Failed to save attachment:', att.name, err)
        }
      }
      if (savedPaths.length > 0) {
        const fileList = savedPaths.map(p => `- file://${p}`).join('\n')
        enrichedContent = content
          ? `${content}\n\n[Attachments]\n${fileList}`
          : `[Attachments]\n${fileList}`
      }
    }

    enqueueInstruction.mutate({
      taskId: selectedTaskId,
      workspaceKey: selectedWorkspaceKey,
      content: enrichedContent,
      attachments: attachmentMeta.length > 0 ? attachmentMeta : undefined
    })
  }, [selectedTaskId, selectedWorkspaceKey, selectedTaskKey, enqueueInstruction])

  const handleDequeueInstruction = useCallback((itemId: string) => {
    if (!selectedTaskId || !selectedWorkspaceKey) return
    dequeueInstruction.mutate({
      taskId: selectedTaskId,
      workspaceKey: selectedWorkspaceKey,
      itemId
    })
  }, [selectedTaskId, selectedWorkspaceKey, selectedTaskKey, dequeueInstruction])

  const handleClearInstructionQueue = useCallback(() => {
    if (!selectedTaskId || !selectedWorkspaceKey) return
    clearInstructionQueue.mutate({
      taskId: selectedTaskId,
      workspaceKey: selectedWorkspaceKey
    })
  }, [selectedTaskId, selectedWorkspaceKey, clearInstructionQueue])

  const handleInterruptAndInsert = useCallback((itemId: string) => {
    if (!selectedTaskId || !selectedWorkspaceKey) return
    interruptAndInsert.mutate({
      taskId: selectedTaskId,
      workspaceKey: selectedWorkspaceKey,
      queueItemId: itemId
    })
  }, [selectedTaskId, selectedWorkspaceKey, interruptAndInsert])

  const handleEditInstruction = useCallback(async (item: InstructionQueueItem) => {
    if (!selectedTaskId || !selectedWorkspaceKey || !selectedTaskKey) return
    // Strip [Attachments] block from content before putting it in draft
    const cleanedContent = item.content.replace(/\n*\[Attachments\]\n(?:- .*\n?)+/g, '').trim()
    setDrafts(prev => ({
      ...prev,
      [selectedTaskKey]: prev[selectedTaskKey] ? `${prev[selectedTaskKey]}\n${cleanedContent}` : cleanedContent
    }))

    // Restore attachments to Composer
    if (item.attachments && item.attachments.length > 0) {
      const restored: Attachment[] = []
      for (const meta of item.attachments) {
        const resolvedMime = meta.mimeType || (MIME_MAP[meta.name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream')
        const isImage = resolvedMime.startsWith('image/')
        let previewUrl: string | undefined
        if (isImage) {
          try {
            previewUrl = await window.api.readFileAsDataURL(meta.path, resolvedMime)
          } catch {
            // Fall back to no preview
          }
        }
        restored.push({
          id: generateAttachmentId(),
          name: meta.name,
          category: isImage ? 'image' : 'file',
          mimeType: resolvedMime,
          size: meta.size,
          filePath: meta.path,
          previewUrl,
        })
      }
      setTaskAttachments(prev => ({
        ...prev,
        [selectedTaskKey]: [...(prev[selectedTaskKey] ?? []), ...restored]
      }))
    }

    dequeueInstruction.mutate({
      taskId: selectedTaskId,
      workspaceKey: selectedWorkspaceKey,
      itemId: item.id
    })
  }, [selectedTaskId, selectedWorkspaceKey, selectedTaskKey, dequeueInstruction])

  const selectVisibleTaskByOffset = useCallback((offset: number) => {
    const visibleTasks = visibleTasksForShortcuts(
      filteredTasks,
      projectNames,
      scopeTaskPreferences(readStringArraySetting('buddy.pinnedTaskIds'),tasks),
      taskSearch.trim()?[]:scopeProjectPreferences(readStringArraySetting('buddy.collapsedProjectKeys'),tasks,projectNames)
    )
    if (visibleTasks.length === 0) return
    const currentIndex = visibleTasks.findIndex(task => taskKey(task) === selectedTaskKey)
    const baseIndex = currentIndex >= 0 ? currentIndex : 0
    const nextIndex = Math.max(0, Math.min(visibleTasks.length - 1, baseIndex + offset))
    const next = visibleTasks[nextIndex]
    if (next) handleSelectTask(next.task_id, next.workspace_key,searchHits[taskKey(next)]?.transcriptIndex)
  }, [handleSelectTask, projectNames, selectedTaskKey, filteredTasks,taskSearch,searchHits,tasks])

  // Listen for native menu actions
  useEffect(() => {
    const cleanup = window.api.onMenuAction((action: string) => {
      if (action === 'newTask') {
        handleOpenCreateModal()
      } else if (action === 'openSettings') {
        setView('settings')
        setSettingsTab('general')
      } else if (action === 'prevTask') {
        selectVisibleTaskByOffset(-1)
      } else if (action === 'nextTask') {
        selectVisibleTaskByOffset(1)
      } else if (action === 'toggleSidebar') {
        setIsSidebarOpen(prev => !prev)
      } else if (action === 'toggleStatusBar') {
        setIsStatusBarOpen(prev => !prev)
      } else if (action === 'checkForUpdates') {
        updater.checkForUpdates()
      } else if (action === 'installCli') {
        void window.api.installCli().then((status) => {
          window.dispatchEvent(new CustomEvent('buddy:cli-status-changed', { detail: status }))
          const base = t('settings.general.cli.installSuccess', { path: status.commandPath ?? status.wrapperPath })
          const extra = status.shellProfileUpdated && status.shellProfilePath
            ? `\n\n${t('settings.general.cli.shellUpdatedHint', { profile: status.shellProfilePath })}`
            : ''
          window.alert(base + extra)
        }).catch((error: unknown) => {
          window.alert(t('settings.general.cli.installFailed', {
            message: error instanceof Error ? error.message : String(error)
          }))
        })
      } else if (action === 'openDocumentation') {
        window.open('https://github.com/davidhoo/buddy#readme', '_blank')
      } else if (action === 'openWhatsNew') {
        window.open('https://github.com/davidhoo/buddy/releases', '_blank')
      } else if (action === 'sendFeedback') {
        window.open('https://github.com/davidhoo/buddy/issues/new', '_blank')
      } else if (action === 'showKeyboardShortcuts') {
        setView('settings')
        setSettingsTab('keyboard')
      }
    })
    return cleanup
  }, [handleOpenCreateModal, selectVisibleTaskByOffset, t, updater])

  const selectVisibleTaskBySlot = useCallback((slot: number) => {
    const visibleTasks = visibleTasksForShortcuts(
      filteredTasks,
      projectNames,
      scopeTaskPreferences(readStringArraySetting('buddy.pinnedTaskIds'),tasks),
      taskSearch.trim()?[]:scopeProjectPreferences(readStringArraySetting('buddy.collapsedProjectKeys'),tasks,projectNames)
    )
    const next = visibleTasks[slot - 1]
    if (next) handleSelectTask(next.task_id, next.workspace_key,searchHits[taskKey(next)]?.transcriptIndex)
  }, [handleSelectTask, projectNames, filteredTasks,taskSearch,searchHits,tasks])

  const shortcutActions: ShortcutActions = useMemo(() => ({
    onNewTask: () => handleOpenCreateModal(),
    onOpenSettings: () => { setView('settings'); setSettingsTab('general') },
    onToggleSidebar: () => setIsSidebarOpen(prev => !prev),
    onToggleStatusBar: () => setIsStatusBarOpen(prev => !prev),
    onCommitAndPush: () => window.dispatchEvent(new CustomEvent('buddy:commit')),
    onSelectTaskByIndex: (index: number) => selectVisibleTaskBySlot(index + 1),
    onNextTask: () => selectVisibleTaskByOffset(1),
    onPrevTask: () => selectVisibleTaskByOffset(-1),
    onInterrupt: handleInterrupt,
    onEscape: () => {
      if (showCreateModal) {
        setShowCreateModal(false)
        setPendingRepoRoot(null)
      } else if (view === 'settings') {
        setView('chat')
      }
    },
    onShowShortcuts: () => { setView('settings'); setSettingsTab('keyboard') },
  }), [handleOpenCreateModal, handleInterrupt, selectVisibleTaskByOffset, selectVisibleTaskBySlot, showCreateModal, view])

  useKeyboardShortcuts(shortcutActions)

  const handleSidebarResize = useCallback((delta: number) => {
    setSidebarWidth(prev => {
      const next = prev + delta
      // 拖过阈值（140px）→ 自动隐藏，并把记忆宽度重置为合适默认值
      if (next < 140) {
        setIsSidebarOpen(false)
        return 240
      }
      return Math.min(400, next)
    })
  }, [])

  const handleStatusBarResize = useCallback((delta: number) => {
    setStatusBarWidth(prev => Math.max(200, Math.min(400, prev + delta)))
  }, [])

  const hasAnyTasks = tasks.length > 0

  return (
    <div className="h-screen flex">
      {/* 左侧栏（通顶通底） */}
      <Sidebar
        isOpen={isSidebarOpen}
        width={sidebarWidth}
        tasks={tasks}
        visibleTasks={filteredTasks}
        searchQuery={taskSearch} onSearchChange={setTaskSearch}
        taskFilter={taskFilter} onFilterChange={setTaskFilter}
        searchHits={searchHits}
        searching={!!taskSearch.trim()&&(taskSearch.trim()!==debouncedSearch||searchResults.isFetching)}
        searchTruncated={searchResults.data?.truncated&&taskSearch.trim()===debouncedSearch}
        onArchiveTask={(taskId,workspaceKey,archived)=>archiveTask.mutate({taskId,workspaceKey,archived},{onError:error=>window.alert(String(error))})}
        selectedTaskId={selectedTaskId}
        selectedWorkspaceKey={selectedWorkspaceKey}
        isLoading={isLoadingTasks}
        error={tasksError}
        isHealthy={isHealthy ?? false}
        isFullScreen={isFullScreen}
        view={view}
        settingsTab={settingsTab}
        updateStatus={updater.status}
        updateVersion={updater.version}
        updateErrorPhase={updater.errorPhase}
        onUpdateClick={
          updater.status === 'downloaded'
            ? updater.installUpdate
            : updater.status === 'error'
              ? updater.retryUpdate
              : updater.checkForUpdates
        }
        onSelectTask={handleSelectTask}
        onCreateTask={handleOpenCreateModal}
        onDeleteTask={handleDeleteTask}
        onOpenSettings={() => { setView('settings'); setSettingsTab('general') }}
        onBackToApp={() => setView('chat')}
        onSelectSettingsTab={setSettingsTab}
        onResize={handleSidebarResize}
        onToggleSidebar={() => setIsSidebarOpen(!isSidebarOpen)}
        onRenameProject={handleRenameProject}
        onRenameTask={handleRenameTask}
        onOpenInFinder={handleOpenInFinder}
        onCopyText={handleCopyText}
        onRemoveProject={handleRemoveProject}
        projectNames={projectNames}
        taskNames={scopedTaskNames}
      />

      {/* 右侧主区 */}
      <div className="flex-1 flex flex-col min-w-0 border-l border-border rounded-tl-xl rounded-bl-xl bg-bg-elevated overflow-hidden">
        {/* 标题栏 */}
        <TitleBar
          agentStatus={indicatedAgentBatch ? <AgentUpdateIndicator batch={indicatedAgentBatch} onOpen={openAgentUpdates}/> : undefined}
          taskName={taskDetail?.task_id ?? ''}
          taskStatus={taskDetail?.state?.status ?? null}
          isSidebarOpen={isSidebarOpen}
          isStatusBarOpen={isStatusBarOpen}
          isFullScreen={isFullScreen}
          showToggles={view !== 'settings'}
          bare={view === 'settings'}
          onToggleSidebar={() => setIsSidebarOpen(!isSidebarOpen)}
          onToggleStatusBar={() => setIsStatusBarOpen(!isStatusBarOpen)}
          onCancelTask={handleCancelTask}
          isCancelling={cancelTask.isPending}
          onRetry={() => handleStartTask()}
          onResume={() => handleStartTask()}
        />

        {view==='chat'&&startTask.isPending&&agentUpdates.data?.activeBatch&&!taskStatus?.startsWith('RUNNING')&&taskStatus!=='PINGING'&&<div role="status" className="agent-update-notice">{t('agents.waitingForUpdates')}</div>}
        {agentUpdates.notice&&<AgentUpdateNotice batch={agentUpdates.notice} onOpen={()=>{openAgentUpdates();agentUpdates.dismiss()}} onDismiss={agentUpdates.dismiss}/>}

        {/* 主内容区 */}
        <div className="flex-1 flex overflow-hidden">
          {view === 'settings' ? (
            <SettingsContent
              tab={settingsTab}
              globalSettings={bootstrap?.global_settings ?? null}
            />
          ) : (
            <>
              {/* 中间对话区域 */}
              <ChatArea
                task={taskDetail ?? null}
                searchJump={searchJump}
                gitStatus={changesGitStatus??null}
                hasAnyTasks={hasAnyTasks}
                onSendMessage={handleSendMessage}
                onStartTask={handleStartTask}
                onInterrupt={handleInterrupt}
                onEnqueueInstruction={handleEnqueueInstruction}
                onInterruptAndInsert={handleInterruptAndInsert}
                onDequeueInstruction={handleDequeueInstruction}
                onEditInstruction={handleEditInstruction}
                onClearInstructionQueue={handleClearInstructionQueue}
                onCreateTask={handleOpenCreateModal}
                onRetryHealthCheck={handleRetryHealthCheck}
                isRetryingHealthCheck={isRetryingHealthCheck}
                onViewChanges={hasChangedFiles ? () => setShowTaskDoneChanges(true) : undefined}
                draft={currentDraft}
                onDraftChange={handleDraftChange}
                attachments={currentAttachments}
                onAttachmentsChange={handleAttachmentsChange}
              />

              {/* 右侧状态栏 */}
              <StatusBar
                isOpen={isStatusBarOpen && (selectedTaskId !== null || hasAnyTasks)}
                width={statusBarWidth}
                taskState={taskDetail?.state ?? null}
                taskSettings={taskDetail?.settings ?? null}
                events={taskDetail?.events ?? []}
                latestFailure={taskDetail?.latest_failure ?? null}
                globalSettings={bootstrap?.global_settings ?? null}
                onInterrupt={handleInterrupt}
                onRetry={() => handleStartTask()}
                onScheduleRetry={enabled=>{
                  if(selectedTaskId&&selectedWorkspaceKey)scheduledRetry.mutate({taskId:selectedTaskId,workspaceKey:selectedWorkspaceKey,enabled},{onError:error=>window.alert(error instanceof Error?error.message:String(error))})
                }}
                retryScheduling={scheduledRetry.isPending}
                onResume={() => handleStartTask()}
                onRetryHealthCheck={handleRetryHealthCheck}
                isRetryingHealthCheck={isRetryingHealthCheck}
                onResize={handleStatusBarResize}
              />
            </>
          )}
        </div>
      </div>

      {/* 任务完成 - 变更文件弹窗 */}
      {showTaskDoneChanges && hasChangedFiles && changesGitStatus && changesRepoRoot && (
        <ChangesModal
          gitStatus={changesGitStatus}
          repoRoot={changesRepoRoot}
          onClose={() => setShowTaskDoneChanges(false)}
        />
      )}

      {/* 创建任务模态框 */}
      {showCreateModal && (
        <CreateTaskModal
          onClose={() => { setShowCreateModal(false); setPendingRepoRoot(null) }}
          onCreate={handleCreateTask}
          defaultRepoRoot={modalDefaultRepoRoot}
          globalSettings={bootstrap?.global_settings ?? null}
          t={t}
        />
      )}

      {/* Queued task — "Run now" override button */}
      {isTaskQueued(taskDetail?.state ?? null) && taskDetail && (
        <QueuedRunNowButton
          position={queuedPosition(
            {
              task_id: taskDetail.task_id,
              workspace_key: taskDetail.workspace_key,
              execution_mode: taskDetail.state.execution_mode,
              queue: taskDetail.state.queue,
              status: taskDetail.state.status,
              updated_at: taskDetail.state.updated_at ?? '',
              repo_root: taskDetail.state.repo_root ?? ''
            } as Task,
            tasks
          )}
          superseded={taskDetail.state.queue?.state === 'superseded'}
          onRunNow={() => handleStartTask()}
        />
      )}

      {/* 更新通知 */}
      <UpdateNotification
        status={updater.status}
        version={updater.version}
        progress={updater.progress}
        dismissed={updater.dismissed}
        onInstall={updater.installUpdate}
        onRetry={updater.retryUpdate}
        onDismiss={updater.dismissNotification}
        errorMessage={updater.errorMessage}
        errorPhase={updater.errorPhase}
      />
    </div>
  )
}

export function CreateTaskModal({
  onClose,
  onCreate,
  defaultRepoRoot,
  globalSettings,
  t
}: {
  onClose: () => void
  onCreate: (taskId: string, taskText: string, repoRoot: string, settings: Record<string, unknown>, attachments?: Attachment[], executionMode?: 'immediate' | 'queued') => void
  defaultRepoRoot: string
  globalSettings: GlobalSettings | null
  t: TFunction
}) {
  const [taskId, setTaskId] = useState('')
  const [repoRoot, setRepoRoot] = useState(defaultRepoRoot)
  const [taskText, setTaskText] = useState(() => t('modal.create.taskBriefDefault'))
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [implementer, setImplementer] = useState<Actor>(() => {
    try { return (localStorage.getItem('buddy.lastImplementer') as Actor) || 'claude' } catch { return 'claude' }
  })
  const [reviewer, setReviewer] = useState<Actor>(() => {
    try { return (localStorage.getItem('buddy.lastReviewer') as Actor) || 'codex' } catch { return 'codex' }
  })
  const [implementerSession, setImplementerSession] = useState('')
  const [reviewerSession, setReviewerSession] = useState('')
  const [implementerModel, setImplementerModel] = useState(() => {
    try { return readModelMemory('implementer', implementer, globalSettings || {}) } catch { return '' }
  })
  const [reviewerModel, setReviewerModel] = useState(() => {
    try { return readModelMemory('reviewer', reviewer, globalSettings || {}) } catch { return '' }
  })
  const [showAdvancedOptions, setShowAdvancedOptions] = useState(false)
  const [maxRounds,setMaxRounds]=useState('')
  const [maxMinutes,setMaxMinutes]=useState('')
  const [maxTokens,setMaxTokens]=useState('')
  const [detectLoops,setDetectLoops]=useState(true)
  const validLimit=(value:string,max:number)=>value===''||(/^\d+$/.test(value)&&Number(value)>0&&Number(value)<=max)
  const budgetValid=validLimit(maxRounds,9999)&&validLimit(maxMinutes,10080)&&validLimit(maxTokens,1000000000)
  const [executionMode, setExecutionMode] = useState<'immediate' | 'queued'>('immediate')
  const [showBranchModal, setShowBranchModal] = useState(false)

  // --- Attachment helpers (same logic as Composer.tsx) ---
  const removeAttachment = useCallback((id: string) => {
    setAttachments(prev => prev.filter(a => {
      if (a.id === id) {
        if (a.previewUrl) URL.revokeObjectURL(a.previewUrl)
        return false
      }
      return true
    }))
  }, [])

  const handlePaste = useCallback(async (e: React.ClipboardEvent) => {
    const items = e.clipboardData.items
    if (!items || items.length === 0) return

    const newAttachments: Attachment[] = []

    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (item.type.startsWith('image/')) {
        e.preventDefault()
        const file = item.getAsFile()
        if (!file) continue
        const previewUrl = URL.createObjectURL(file)
        const buffer = await file.arrayBuffer()
        const bytes = new Uint8Array(buffer)
        let binary = ''
        for (let j = 0; j < bytes.length; j++) {
          binary += String.fromCharCode(bytes[j])
        }
        const bufferBase64 = btoa(binary)
        newAttachments.push({
          id: generateAttachmentId(),
          name: file.name || `paste-${Date.now()}.png`,
          category: 'image',
          mimeType: item.type,
          size: file.size,
          previewUrl,
          bufferBase64,
        })
      }
    }

    if (newAttachments.length === 0 && e.clipboardData.files.length > 0) {
      e.preventDefault()
      try {
        const fileEntries: Array<{ path: string; size: number }> = await window.api.readClipboardFilePaths()
        for (const entry of fileEntries) {
          if (attachments.some(a => a.filePath === entry.path)) continue
          const name = entry.path.split('/').pop() ?? entry.path
          const ext = name.split('.').pop()?.toLowerCase() ?? ''
          const mimeType = MIME_MAP[ext] ?? 'application/octet-stream'
          const isImage = mimeType.startsWith('image/')
          let previewUrl: string | undefined
          if (isImage) {
            try { previewUrl = await window.api.readFileAsDataURL(entry.path, mimeType) } catch {}
          }
          newAttachments.push({
            id: generateAttachmentId(),
            name,
            category: isImage ? 'image' : 'file',
            mimeType,
            size: entry.size,
            filePath: entry.path,
            previewUrl,
          })
        }
      } catch {}
    }

    if (newAttachments.length > 0) {
      setAttachments(prev => [...prev, ...newAttachments])
    }
  }, [attachments])

  const imageAttachments = attachments.filter(a => {
    if (a.category === 'image' || a.mimeType.startsWith('image/')) return true
    const ext = a.name.split('.').pop()?.toLowerCase() ?? ''
    return IMAGE_EXTS.has(ext)
  })
  const fileAttachments = attachments.filter(a => !imageAttachments.includes(a))

  const {data:agentInventory} = useAgentInventory()
  const localAgents=agentInventory?.agents
  const normalizedGlobalSettings = normalizeGlobalSettings(globalSettings)
  const availableActors = localAgents ? selectableAgentIds(localAgents) : typeof window.buddy?.listLocalAgents === 'function' ? [] : [...DEFAULT_LAUNCHER_ORDER]
  const actorName = (id:string) => ACTOR_LABEL_KEY[id] ? t(ACTOR_LABEL_KEY[id]) : localAgents?.find(a=>a.id===id)?.name || id

  const effectiveLaunchFor = (a: Actor) => resolveEffectiveAgentLaunch(
    localAgents?.find(agent => agent.id === a),
    {
      agentConfig: globalSettings?.agent_management?.[a],
      savedLauncher: globalSettings?.launchers?.[a]
    }
  )
  const isAcpActor = (a: Actor): boolean => effectiveLaunchFor(a).protocol === 'acp'

  // Both protocols use the same picker. Key requests by launcher context so
  // switching agents or protocols cannot display another launcher's models.
  const selectedActors = [...new Set([implementer, reviewer])]
  const actorModelLists = useQueries({
    queries: selectedActors.map(actor => {
      const agent = localAgents?.find(a => a.id === actor)
      const { protocol, launcher } = effectiveLaunchFor(actor)
      const listModels = protocol === 'acp' ? window.buddy?.listAcpModels : window.buddy?.listCliModels
      return {
        queryKey: ['taskActorModels', actor, protocol, launcher?.command, launcher?.args, launcher?.env, agent?.installationId, agent?.version],
        queryFn: () => listModels!(actor),
        enabled: !!listModels && availableActors.includes(actor),
        retry: false,
        staleTime: 300000,
        // Keep expired catalogs around so remounts can show the last list
        // while a background refetch replaces it.
        gcTime: 30 * 60 * 1000
      }
    })
  })
  const modelsFor = (actor: Actor) => actorModelLists[selectedActors.indexOf(actor)]

  // Debounced git branch query — avoids firing on every keystroke in the path input
  const [debouncedRepoRoot, setDebouncedRepoRoot] = useState(repoRoot.trim())
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedRepoRoot(repoRoot.trim()), 500)
    return () => clearTimeout(timer)
  }, [repoRoot])

  const { data: gitStatusResult } = useGitStatus(debouncedRepoRoot || null)
  const gitBranchName = gitStatusResult?.branch || ''

  // Handle Escape at document level so it works regardless of focus position
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showBranchModal) return // 分支弹窗自行处理 Escape
        e.preventDefault()
        onClose()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onClose, showBranchModal])

  const taskIdValidation = validateTaskId(taskId)
  const taskIdError = taskIdValidation.reason !== null && taskId.trim()
    ? t('modal.create.taskNameError')
    : null
  const sameActorError = implementer === reviewer
  const modelValid = (actor: Actor, value: string) => {
    const models = modelsFor(actor).data?.models ?? []
    return !isAcpActor(actor) || !value || value === '__native__' || models.length === 0 || models.some(m => m.id === value)
  }
  const canSubmit = budgetValid && taskIdValidation.reason === null && !sameActorError && availableActors.includes(implementer) && availableActors.includes(reviewer) && modelValid(implementer,implementerModel) && modelValid(reviewer,reviewerModel)

  const seedFor = (actor: Actor, session: string): Record<string, string> => {
    const value = session.trim()
    if (!value) return {}
    if (actor === 'codex') return { seed_codex_thread_id: value }
    if (actor === 'wecode_codex') return { seed_wecode_codex_thread_id: value }
    return { [`seed_${actor}_session_id`]: value }
  }

  const handleSubmit = () => {
    if (!canSubmit) return
    try {
      localStorage.setItem(modelMemoryKey('implementer',implementer,globalSettings || {}),implementerModel || '__native__')
      localStorage.setItem(modelMemoryKey('reviewer',reviewer,globalSettings || {}),reviewerModel || '__native__')
      localStorage.setItem('buddy.lastImplementer', implementer)
      localStorage.setItem('buddy.lastReviewer', reviewer)
      localStorage.setItem('buddy.lastImplementerModel', implementerModel)
      localStorage.setItem('buddy.lastReviewerModel', reviewerModel)
    } catch {}
    const launcherFor = (actor: Actor): Launcher => {
      const { protocol, launcher: resolved } = effectiveLaunchFor(actor)
      const launcher = normalizeLauncher(actor, resolved ? { ...resolved, protocol } : { protocol })
      const selected = actor === implementer ? implementerModel : actor === reviewer ? reviewerModel : ''
      if (selected && selected !== '__native__') {
        return { ...launcher, model: selected }
      }
      return selected === '__native__' ? {...launcher,model:undefined} : launcher
    }
    const settings: Record<string, unknown> = {
      protocol_version: normalizedGlobalSettings.protocol_version ?? '1',
      flow_policy: 'claude_then_codex',
      role_mode: implementer === 'codex' || implementer === 'wecode_codex' ? 'codex_implements' : 'claude_implements',
      implementer_actor: implementer,
      reviewer_actor: reviewer,
      run_budget:{max_rounds:maxRounds?Number(maxRounds):undefined,max_seconds:maxMinutes?Number(maxMinutes)*60:undefined,max_tokens:maxTokens?Number(maxTokens):undefined,detect_loops:detectLoops},
      seed_actor_sessions: Object.fromEntries([[implementer,implementerSession.trim()],[reviewer,reviewerSession.trim()]].filter(([,value])=>!!value)),
      max_consecutive_failures: normalizedGlobalSettings.max_consecutive_failures ?? 10,
      launchers: Object.fromEntries(availableActors.map(a => [a, launcherFor(a as Actor)])),
      ...seedFor(implementer, implementerSession),
      ...seedFor(reviewer, reviewerSession)
    }
    onCreate(taskIdValidation.value, taskText, repoRoot.trim(), settings, attachments.length > 0 ? attachments : undefined, executionMode)
  }

  const handleSelectDirectory = async () => {
    try {
      const path = await window.api.selectDirectory(repoRoot || defaultRepoRoot)
      if (path) setRepoRoot(path)
    } catch (error) {
      console.error('Failed to select directory:', error)
    }
  }

  const actorOptions: Actor[] = [...new Set([...availableActors,implementer,reviewer])]
  const standardActors: Actor[] = actorOptions.filter(a => !a.startsWith('wecode_'))
  const internalActors: Actor[] = actorOptions.filter(a => a.startsWith('wecode_'))

  const actorSelect = (value: Actor, onChange: (actor: Actor) => void, role: 'implementer' | 'reviewer') => (
    <div className="relative min-w-0 flex-1">
      <select
        aria-label={`${t(`modal.create.${role}`)} ${t('modal.create.agent')}`}
        value={value}
        onChange={(e) => {
          const actor = e.target.value
          const remembered = readModelMemory(role, actor, globalSettings || {})
          if (role === 'implementer') setImplementerModel(remembered)
          else setReviewerModel(remembered)
          onChange(actor)
        }}
        className="w-full appearance-none pl-3 pr-7 py-1.5 border border-border rounded-lg focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent bg-bg text-xs"
      >
        <optgroup label={t('modal.create.standardAgents')}>
          {standardActors.map(a => (
            <option key={a} value={a} disabled={!availableActors.includes(a)}>{actorName(a)}</option>
          ))}
        </optgroup>
        <optgroup label={t('modal.create.internalAgents')}>
          {internalActors.map(a => (
            <option key={a} value={a} disabled={!availableActors.includes(a)}>{actorName(a)}</option>
          ))}
        </optgroup>
      </select>
      <ChevronDown
        size={14}
        className="absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none text-fg-muted"
      />
    </div>
  )

  const modelSelect = (actor: Actor, value: string, onChange: (model: string) => void, roleLabel: string) => {
    const state = modelsFor(actor)
    const models = state.data?.models ?? []
    // Only flash loading when we have nothing to show yet; background
    // revalidation keeps the previous catalog visible.
    const loading = state.isLoading && models.length === 0
    const unavailable = !modelValid(actor, value)
    return (
      <div className="relative min-w-0 flex-1">
        <select
          aria-label={`${roleLabel} ${t('modal.create.model')}`}
          value={value || '__native__'}
          disabled={!availableActors.includes(actor)}
          aria-busy={state.isFetching}
          aria-invalid={unavailable || undefined}
          onChange={(e) => onChange(e.target.value)}
          className="w-full appearance-none pl-3 pr-7 py-1.5 border border-border rounded-lg focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent bg-bg text-xs disabled:opacity-60"
        >
          <option value="__native__">{t('agents.native')}</option>
          {value && value !== '__native__' && !models.some(m => m.id === value) && (
            <option value={value} disabled={unavailable}>
              {unavailable
                ? `${modelOptionLabel(value, models, { nativeLabel: t('agents.native') })} (${t('modal.create.modelUnavailable')})`
                : modelOptionLabel(value, models, { nativeLabel: t('agents.native') })}
            </option>
          )}
          {models.map(model => (
            <option key={model.id} value={model.id}>{model.name}</option>
          ))}
          {loading && <option disabled>{t('common.loading')}</option>}
          {!loading && models.length === 0 && (state.error || state.data?.error) ? (
            <option disabled>{t('modal.create.modelLoadFailed')}</option>
          ) : !loading && models.length === 0 ? (
            <option disabled>{t('modal.create.modelUnavailable')}</option>
          ) : null}
        </select>
        <ChevronDown
          size={14}
          className="absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none text-fg-muted"
        />
      </div>
    )
  }

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" data-buddy-modal onKeyDown={(e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && canSubmit) {
        e.preventDefault()
        handleSubmit()
      }
      if (e.key === 'Escape') {
        if (showBranchModal) return
        e.preventDefault()
        onClose()
      }
    }}>
      <div className="bg-bg-elevated rounded-xl shadow-xl w-[760px] max-h-[calc(100vh-3rem)] flex flex-col">
        {/* 头部 */}
        <div className="px-6 py-4 border-b border-border">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">{t('modal.create.title')}</h2>
            <button
              onClick={onClose}
              className="w-8 h-8 flex items-center justify-center rounded hover:bg-bg-subtle"
            >
              ×
            </button>
          </div>
        </div>

        {/* 内容 */}
        <div className="overflow-y-auto p-6 flex flex-col gap-4">
          {/* 任务名 */}
          <div>
            <label className="block text-xs font-medium text-fg-secondary mb-1">
              {t('modal.create.taskName')} <span className="text-danger">*</span>
            </label>
            <input
              type="text"
              value={taskId}
              onChange={(e) => setTaskId(e.target.value)}
              placeholder={t('modal.create.taskNamePlaceholder')}
              autoFocus
              className={`w-full px-3 py-1.5 text-xs border rounded-lg focus:outline-none focus:ring-1 bg-bg ${taskIdError ? 'border-danger focus:border-danger focus:ring-danger' : 'border-border focus:border-accent focus:ring-accent'}`}
            />
            <div className="flex justify-between mt-1">
              <span className="text-xs text-fg-muted">{t('modal.create.taskNameHint')}</span>
              <span className="text-xs text-fg-muted">{[...taskIdValidation.value].length}/{TASK_ID_MAX_CODE_POINTS}</span>
            </div>
            {taskIdError && (
              <div className="text-xs text-danger mt-1">{taskIdError}</div>
            )}
          </div>

          {/* 任务说明 */}
          <div>
            <div className="flex flex-wrap items-baseline gap-x-2 mb-1">
              <label className="block text-xs font-medium text-fg-secondary">
                {t('modal.create.taskBrief')}
              </label>
              <span className="text-[11px] text-fg-muted">
                {t('modal.create.taskBriefPasteHint')}
              </span>
            </div>
            <textarea
              value={taskText}
              onChange={(e) => setTaskText(e.target.value)}
              onPaste={handlePaste}
              rows={9}
              className="w-full min-h-[176px] px-3 py-1.5 border border-border rounded-lg focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent font-mono text-xs bg-bg"
            />
            {/* Attachment previews — same layout as Composer */}
            {attachments.length > 0 && (
              <div className="mt-2 space-y-2">
                {imageAttachments.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {imageAttachments.map(att => (
                      <div
                        key={att.id}
                        className="group relative rounded-lg overflow-hidden border border-border bg-bg-base"
                      >
                        {att.previewUrl ? (
                          <img
                            src={att.previewUrl}
                            alt={att.name}
                            className="h-20 w-auto max-w-[160px] object-cover"
                          />
                        ) : (
                          <div className="h-20 w-20 flex items-center justify-center bg-bg-subtle">
                            <ImageIcon size={20} className="text-fg-muted" />
                          </div>
                        )}
                        <button
                          onClick={() => removeAttachment(att.id)}
                          className="absolute top-1 right-1 w-5 h-5 flex items-center justify-center rounded-full bg-black/50 text-white opacity-0 group-hover:opacity-100 transition-opacity hover:bg-danger"
                          title={t('composer.attachment.remove')}
                        >
                          <X size={12} strokeWidth={2.5} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {fileAttachments.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {fileAttachments.map(att => {
                      const ext = att.name.split('.').pop()?.toUpperCase() ?? ''
                      const extL = att.name.split('.').pop()?.toLowerCase() ?? ''
                      const Icon = EXT_ICON_MAP[extL] ?? FileIcon
                      return (
                        <div
                          key={att.id}
                          className="group relative rounded-lg border border-border bg-bg-base px-2.5 py-1.5 flex items-center gap-2.5 max-w-[220px] hover:border-border-primary transition-colors"
                        >
                          <Icon size={28} className="flex-shrink-0 text-fg-muted" />
                          <div className="flex-1 min-w-0">
                            <div className="truncate text-xs text-fg-secondary">{att.name}</div>
                            {ext && <div className="text-[10px] text-fg-muted">{ext}</div>}
                          </div>
                          <button
                            onClick={() => removeAttachment(att.id)}
                            className="absolute top-1 right-1 w-5 h-5 flex items-center justify-center rounded-full bg-black/50 text-white opacity-0 group-hover:opacity-100 transition-opacity hover:bg-danger"
                            title={t('composer.attachment.remove')}
                          >
                            <X size={12} strokeWidth={2.5} />
                          </button>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 工作目录 */}
          <div>
            <label className="block text-xs font-medium text-fg-secondary mb-1">
              {t('modal.create.repoRoot')}
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={repoRoot}
                onChange={(e) => setRepoRoot(e.target.value)}
                placeholder={defaultRepoRoot}
                className="flex-1 px-3 py-1.5 border border-border rounded-lg focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent bg-bg font-mono text-xs"
              />
              <button
                type="button"
                onClick={handleSelectDirectory}
                title={t('modal.create.repoRootSelect')}
                className="px-3 py-1.5 border border-border rounded-lg hover:bg-bg-subtle text-xs flex items-center gap-1.5 shrink-0"
              >
                <FolderOpen size={14} strokeWidth={1.75} />
                {t('common.select')}
              </button>
            </div>
            {gitBranchName && (
              <button
                type="button"
                onClick={() => setShowBranchModal(true)}
                title={t('git.switchBranch')}
                className="flex items-center gap-1.5 mt-1.5 text-xs text-fg-muted rounded-md px-1 py-0.5 hover:bg-bg-subtle hover:text-fg transition-colors"
              >
                <GitBranch size={12} className="flex-shrink-0" />
                <span className="text-fg-secondary">{t('modal.create.gitBranch')}</span>
                <span className="font-mono">{gitBranchName}</span>
              </button>
            )}
          </div>

          {/* 执行者 / 审查者 */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-fg-secondary mb-1">{t('modal.create.implementer')}</label>
              <div className="flex gap-2">
                {actorSelect(implementer, setImplementer, 'implementer')}
                {modelSelect(implementer, implementerModel, setImplementerModel, t('modal.create.implementer'))}
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-fg-secondary mb-1">{t('modal.create.reviewer')}</label>
              <div className="flex gap-2">
                {actorSelect(reviewer, setReviewer, 'reviewer')}
                {modelSelect(reviewer, reviewerModel, setReviewerModel, t('modal.create.reviewer'))}
              </div>
            </div>
          </div>

          {sameActorError && (
            <div className="text-xs text-danger">{t('modal.create.sameActorError')}</div>
          )}

          {/* 高级选项：会话 ID */}
          <div>
            <button
              type="button"
              aria-expanded={showAdvancedOptions}
              aria-controls="create-task-advanced-options"
              onClick={() => setShowAdvancedOptions(open => !open)}
              className="flex items-center gap-1.5 text-xs text-fg-secondary hover:text-fg rounded focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            >
              <ChevronDown size={14} className={`transition-transform ${showAdvancedOptions ? '' : '-rotate-90'}`} />
              {t('modal.create.advancedOptions')}
            </button>
            <div id="create-task-advanced-options" hidden={!showAdvancedOptions} className={showAdvancedOptions ? 'grid grid-cols-2 gap-4 mt-3' : 'hidden'}>
              <div>
                <label htmlFor="create-task-implementer-session" className="block text-xs font-medium text-fg-secondary mb-1">{t('modal.create.implementerSession')}</label>
                <input
                  id="create-task-implementer-session"
                  type="text"
                  value={implementerSession}
                  onChange={(e) => setImplementerSession(e.target.value)}
                  placeholder={t('modal.create.sessionPlaceholder')}
                  className="w-full px-3 py-1.5 border border-border rounded-lg focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent bg-bg font-mono text-xs"
                />
              </div>
              <div>
                <label htmlFor="create-task-reviewer-session" className="block text-xs font-medium text-fg-secondary mb-1">{t('modal.create.reviewerSession')}</label>
                <input
                  id="create-task-reviewer-session"
                  type="text"
                  value={reviewerSession}
                  onChange={(e) => setReviewerSession(e.target.value)}
                  placeholder={t('modal.create.sessionPlaceholder')}
                  className="w-full px-3 py-1.5 border border-border rounded-lg focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent bg-bg font-mono text-xs"
                />
              </div>
              <div className="col-span-2 border-t border-border pt-3">
                <div className="text-xs font-medium text-fg-secondary mb-1">{t('budget.title')}</div>
                <div className="grid grid-cols-3 gap-2">
                {[
                  {id:'rounds',value:maxRounds,set:setMaxRounds,max:9999,key:'budget.rounds' as const},
                  {id:'minutes',value:maxMinutes,set:setMaxMinutes,max:10080,key:'budget.minutes' as const},
                  {id:'tokens',value:maxTokens,set:setMaxTokens,max:1000000000,key:'budget.tokens' as const}
                ].map(item=><label key={item.id} className="text-xs text-fg-muted">{t(item.key)}
                  <input id={'budget-'+item.id} className="w-full mt-1 px-2 py-1.5 rounded border border-border bg-bg text-fg" type="number" min={1} max={item.max} value={item.value} onChange={e=>item.set(e.target.value)} placeholder={t('budget.unset')}/>
                </label>)}
                </div>
                <label className="mt-2 flex items-center gap-2 text-xs"><input type="checkbox" checked={detectLoops} onChange={e=>setDetectLoops(e.target.checked)}/>{t('budget.loop')}</label>
                <div className="mt-1 text-xs text-fg-muted">{t('budget.hint')}</div>
                {!budgetValid&&<div className="mt-1 text-xs text-danger">{t('budget.invalid')}</div>}
              </div>
            </div>
          </div>
        </div>

        {/* 底部 */}
        <div className="px-6 py-4 border-t border-border flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="text-xs text-fg-secondary">
              {executionMode === 'immediate'
                ? t('modal.create.executionMode.immediate')
                : t('modal.create.executionMode.queued')}
            </span>
            <Switch
              checked={executionMode === 'immediate'}
              onChange={(checked) => setExecutionMode(checked ? 'immediate' : 'queued')}
              ariaLabel={
                executionMode === 'immediate'
                  ? t('modal.create.executionMode.immediate')
                  : t('modal.create.executionMode.queued')
              }
            />
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={onClose}
              className="px-4 py-1.5 text-xs text-fg hover:bg-bg-subtle rounded-lg transition-colors"
            >
              {t('common.cancel')}
            </button>
            <button
              onClick={handleSubmit}
              disabled={!canSubmit}
              className="px-4 py-1.5 text-xs bg-accent-primary text-fg-inverse rounded-lg hover:bg-accent-primary-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {t('modal.create.submit')} <span className="opacity-60 ml-1">⌘⏎</span>
            </button>
          </div>
        </div>
      </div>

      {showBranchModal && debouncedRepoRoot && gitBranchName && (
        <BranchModal
          repoRoot={debouncedRepoRoot}
          currentBranch={gitBranchName}
          onClose={() => setShowBranchModal(false)}
        />
      )}
    </div>
  )
}

function QueuedRunNowButton({
  position,
  superseded,
  onRunNow
}: {
  position: number
  superseded: boolean
  onRunNow: () => void
}) {
  const t = useT()
  return (
    <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 px-4 py-2 rounded-lg bg-bg-elevated border border-border shadow-lg">
      <span className="text-xs text-fg-secondary">
        {superseded
          ? t('status.QUEUED_SUPERSEDED')
          : position > 0
            ? t('status.QUEUED_POSITION', { n: position })
            : t('status.QUEUED')}
      </span>
      <button
        type="button"
        onClick={onRunNow}
        className="px-3 py-1.5 text-xs font-medium bg-accent-primary text-fg-inverse rounded-lg hover:bg-accent-primary-hover transition-colors"
      >
        {t('queue.runNow')}
      </button>
    </div>
  )
}

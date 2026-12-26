import type { Task } from '../../shared/types'

export function readStringArraySetting(key: string): string[] {
  try {
    if (typeof window === 'undefined') return []
    const parsed = JSON.parse(window.localStorage?.getItem(key) || '[]')
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : []
  } catch { return [] }
}

export function writeStringArraySetting(key: string, value: string[]) {
  try {
    if (typeof window === 'undefined') return
    window.localStorage?.setItem(key, JSON.stringify(value))
  } catch {}
}

// A task name is unique only inside its workspace; labels are never identities.
export function taskIdentity(taskId: string, workspaceKey: string): string {
  return 'task:' + JSON.stringify([workspaceKey, taskId])
}
export function taskKey(task: Pick<Task, 'task_id' | 'workspace_key'>): string {
  return taskIdentity(task.task_id, task.workspace_key)
}
export function projectKey(task: Task): string {
  return 'project:' + JSON.stringify(task.repo_root || task.workspace_key)
}

/** Legacy name-based settings can migrate only if exactly one owner is known.
 * Keep ambiguous/missing preferences under an inert key rather than guessing or
 * later transferring them to a different task with the same name. */
function scopedPreferenceKey(key: string, matches: string[], prefix: string): string {
  if (key.startsWith(prefix) || key.startsWith('legacy:')) return key
  const unique = Array.from(new Set(matches))
  return unique.length === 1 ? unique[0] : 'legacy:' + JSON.stringify(key)
}
export function scopeTaskPreferenceKey(key: string, tasks: Task[]): string {
  return scopedPreferenceKey(key, tasks.filter(t => t.task_id === key).map(taskKey), 'task:')
}
export function scopeProjectPreferenceKey(key: string, tasks: Task[], names: Record<string, string>): string {
  return scopedPreferenceKey(key, tasks.filter(t => projectNameForTask(t, names) === key).map(projectKey), 'project:')
}
export function scopeTaskPreferenceMap<T>(items: Record<string, T>, tasks: Task[]): Record<string, T> {
  const result: Record<string, T> = {}
  for (const [key, value] of Object.entries(items)) {
    const scoped = scopeTaskPreferenceKey(key, tasks)
    if (!(scoped in result) || key === scoped) result[scoped] = value
  }
  return result
}
export function scopeTaskPreferences(items: string[], tasks: Task[]): string[] {
  return Array.from(new Set(items.map(key => scopeTaskPreferenceKey(key, tasks))))
}
export function scopeProjectPreferences(items: string[], tasks: Task[], names: Record<string, string>): string[] {
  return Array.from(new Set(items.map(key => scopeProjectPreferenceKey(key, tasks, names))))
}

// --- Task display names ---

type TaskNames = Record<string, string> // taskId → custom display name

export function readTaskNames(): TaskNames {
  try {
    if (typeof window === 'undefined') return {}
    const parsed = JSON.parse(window.localStorage?.getItem('buddy.taskNames') || '{}')
    return typeof parsed === 'object' && parsed !== null ? parsed : {}
  } catch { return {} }
}

export function writeTaskNames(names: TaskNames) {
  try {
    if (typeof window === 'undefined') return
    window.localStorage?.setItem('buddy.taskNames', JSON.stringify(names))
  } catch {}
}

export function displayNameForTask(task: Task, taskNames?: TaskNames): string {
  if (taskNames?.[taskKey(task)]) return taskNames[taskKey(task)]
  return task.task_id
}

// --- Unread state ---

type TaskReadState = Record<string, string> // taskId → ISO timestamp of last read

function readTaskReadState(): TaskReadState {
  try {
    if (typeof window === 'undefined') return {}
    const parsed = JSON.parse(window.localStorage?.getItem('buddy.taskReadState') || '{}')
    return typeof parsed === 'object' && parsed !== null ? parsed : {}
  } catch { return {} }
}

function writeTaskReadState(state: TaskReadState) {
  try {
    if (typeof window === 'undefined') return
    window.localStorage?.setItem('buddy.taskReadState', JSON.stringify(state))
  } catch {}
}

export function markTaskAsRead(taskId: string, workspaceKey: string) {
  const state = readTaskReadState()
  state[taskIdentity(taskId, workspaceKey)] = new Date().toISOString()
  writeTaskReadState(state)
}

export function migrateReadState(tasks: Task[]) {
  const state = readTaskReadState()
  const next = scopeTaskPreferenceMap(state, tasks)
  if (JSON.stringify(state) !== JSON.stringify(next)) writeTaskReadState(next)
}

export function isTaskUnread(task: Task, selectedTaskKey: string | null): boolean {
  if (taskKey(task) === selectedTaskKey) return false
  if (task.status === 'DONE' || task.status === 'CANCELLED') return false
  const state = readTaskReadState()
  const lastRead = state[taskKey(task)]
  if (!lastRead) return true
  const updatedAt = task.updated_at
  if (!updatedAt) return false
  return updatedAt > lastRead
}

// --- Last selected task ---

export function readLastSelectedTask(): { taskId: string; workspaceKey: string } | null {
  try {
    if (typeof window === 'undefined') return null
    const saved = window.localStorage?.getItem('buddy.lastSelectedTask')
    if (saved) {
      const parsed = JSON.parse(saved)
      if (parsed.taskId) return { taskId: parsed.taskId, workspaceKey: parsed.workspaceKey || null }
    }
  } catch {}
  return null
}

export function saveLastSelectedTask(taskId: string, workspaceKey: string) {
  try {
    if (typeof window === 'undefined') return
    window.localStorage?.setItem('buddy.lastSelectedTask', JSON.stringify({ taskId, workspaceKey }))
  } catch {}
}

export function clearLastSelectedTask() {
  try {
    if (typeof window === 'undefined') return
    window.localStorage?.removeItem('buddy.lastSelectedTask')
  } catch {}
}

export function projectNameForTask(task: Task, projectNames?: Record<string, string>): string {
  if (task.repo_root && projectNames?.[task.repo_root]) {
    return projectNames[task.repo_root]
  }
  if (task.repo_root) {
    const basename = task.repo_root.replace(/\/+$/, '').split('/').pop()
    if (basename) return basename
  }
  const key = task.workspace_key || 'default'
  return key.replace(/-[a-f0-9]{8,}$/i, '')
}

export function visibleTasksForShortcuts(
  tasks: Task[],
  projectNames: Record<string, string>,
  pinnedTaskIds: string[],
  collapsedProjectKeys: string[]
): Task[] {
  const { pinnedTasks, groupedTasks } = groupTasks(tasks, pinnedTaskIds)
  const collapsed = new Set(scopeProjectPreferences(collapsedProjectKeys, tasks, projectNames))
  const visibleProjectTasks = Object.entries(groupedTasks).flatMap(([key, workspaceTasks]) => {
    return collapsed.has(key) ? [] : workspaceTasks
  })
  return [...pinnedTasks, ...visibleProjectTasks]
}

export function groupTasks(tasks: Task[], pinnedTaskIds: string[]) {
  const scoped = scopeTaskPreferences(pinnedTaskIds, tasks)
  const byKey = new Map(tasks.map(t => [taskKey(t), t]))
  const pinnedTasks = scoped.flatMap(key => byKey.has(key) ? [byKey.get(key)!] : [])
  const pins = new Set(pinnedTasks.map(taskKey))
  const groupedTasks: Record<string, Task[]> = {}
  for (const task of tasks) {
    if (pins.has(taskKey(task))) continue
    const key = projectKey(task)
    ;(groupedTasks[key] ??= []).push(task)
  }
  Object.values(groupedTasks).forEach(list => {
    list.sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))
  })
  return { pinnedTasks, groupedTasks }
}

export type TaskListFilter='all'|'running'|'failed'|'pending'|'archived'
export function filterTaskList(tasks:Task[],filter:TaskListFilter,query:string,names:Record<string,string>,projects:Record<string,string>,hits:Record<string,import('../../shared/types').TaskSearchHit>):Task[]{
  const term=query.trim().toLocaleLowerCase()
  return tasks.filter(task=>{
    if(filter==='archived'){if(!task.archived_at)return false}
    else if(task.archived_at&&(!term||filter!=='all'))return false
    if(filter==='running'&&!task.status.startsWith('RUNNING_')&&!['PINGING','COUNTDOWN'].includes(task.status))return false
    if(filter==='failed'&&task.status!=='FAILED')return false
    if(filter==='pending'&&!task.pending_confirmation)return false
    if(!term)return true
    return !!hits[taskKey(task)]||[task.task_id,displayNameForTask(task,names),projectNameForTask(task,projects)].some(label=>label.toLocaleLowerCase().includes(term))
  })
}

import { describe, expect, it } from 'vitest'
import { visibleTasksForShortcuts, taskKey, groupTasks, projectKey, scopeTaskPreferenceMap, scopeTaskPreferences, scopeProjectPreferences, displayNameForTask, filterTaskList } from '../../../src/renderer/lib/taskList'
import type { Task } from '../../../src/shared/types'

function task(taskId: string, repoRoot: string, updatedAt: string): Task {
  return {
    task_id: taskId,
    workspace_key: `${taskId}-workspace`,
    task_dir: `/tmp/buddy/workspaces/${taskId}-workspace/tasks/${taskId}`,
    status: 'READY',
    updated_at: updatedAt,
    repo_root: repoRoot,
    round: 1,
    active_run: null
  }
}

describe('visibleTasksForShortcuts', () => {
  it('matches the sidebar order for pinned and expanded project tasks', () => {
    const tasks = [
      task('older', '/tmp/repo-a', '2026-05-26T09:00:00.000Z'),
      task('newer', '/tmp/repo-a', '2026-05-26T10:00:00.000Z'),
      task('pinned', '/tmp/repo-b', '2026-05-26T08:00:00.000Z')
    ]

    const visible = visibleTasksForShortcuts(tasks, {}, ['pinned'], [])

    expect(visible.map(t => t.task_id)).toEqual(['pinned', 'newer', 'older'])
  })

  it('omits tasks in collapsed projects while keeping pinned tasks visible', () => {
    const tasks = [
      task('hidden', '/tmp/repo-a', '2026-05-26T10:00:00.000Z'),
      task('pinned', '/tmp/repo-a', '2026-05-26T09:00:00.000Z'),
      task('shown', '/tmp/repo-b', '2026-05-26T08:00:00.000Z')
    ]

    const visible = visibleTasksForShortcuts(tasks, {}, ['pinned'], ['repo-a'])

    expect(visible.map(t => t.task_id)).toEqual(['pinned', 'shown'])
  })
})

describe('workspace-scoped preferences',()=>{
 it('never applies a name-based pin or label to ambiguous same-name tasks',()=>{
   const a=task('same','/one/repo','2026-05-26T09:00:00.000Z')
   const b={...task('same','/two/repo','2026-05-26T09:00:00.000Z'),workspace_key:'other-workspace'}
   const unique=task('unique','/one/repo','2026-05-26T09:00:00.000Z')
   const tasks=[a,b,unique]
   const names=scopeTaskPreferenceMap({'same':'legacy name','unique':'safe name',[taskKey(a)]:'A only'},tasks)
   expect(displayNameForTask(a,names)).toBe('A only')
   expect(displayNameForTask(b,names)).toBe('same')
   expect(displayNameForTask(unique,names)).toBe('safe name')
   const pins=scopeTaskPreferences(['same','unique',taskKey(a)],tasks)
   expect(groupTasks(tasks,pins).pinnedTasks.map(taskKey)).toEqual([taskKey(unique),taskKey(a)])
   expect(groupTasks([b,unique],pins).pinnedTasks.map(taskKey)).toEqual([taskKey(unique)])
   expect(Object.keys(groupTasks(tasks,[]).groupedTasks)).toHaveLength(2)
   expect(scopeProjectPreferences(['repo'],tasks,{})).not.toContain(projectKey(a))
   expect(scopeProjectPreferences(['repo'],tasks,{})).not.toContain(projectKey(b))
   expect(visibleTasksForShortcuts(tasks,{},[],[projectKey(a)]).map(taskKey)).toEqual([taskKey(b)])
 })
})

it('searches across all statuses and only hides archived tasks when the query is empty', () => {
  const live = { ...task('same', '/a/repo', ''), status: 'RUNNING_AGY' as const, pending_confirmation: true }
  const failed = { ...task('same-failed', '/b/repo', ''), status: 'FAILED' as const }
  const archived = { ...task('same', '/c/repo', ''), workspace_key: 'other', status: 'DONE' as const, archived_at: '2026-01-01' }
  const all = [live, failed, archived]
  expect(filterTaskList(all, '  ', {}, {}, {})).toEqual([live, failed])
  expect(filterTaskList(all, ' SAME ', {}, {}, {})).toEqual(all)
  expect(filterTaskList(all, 'unique alias', { [taskKey(archived)]: 'unique alias' }, {}, {})).toEqual([archived])
  const hit = { task_id: 'same', workspace_key: 'other', field: 'transcript' as const, snippet: 'needle', transcriptIndex: 2 }
  expect(filterTaskList(all, 'needle', {}, {}, { [taskKey(archived)]: hit })).toEqual([archived])
})

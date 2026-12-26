import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import {taskUpdateCursor,mergeTaskUpdate} from '../../shared/task-update'
import type {TaskDetail} from '../../shared/types'
import type { GlobalSettings, GitCommitPushResult, GitDiffStats, GitRemote, GitStatusResult, RoundEventSummary, TaskEventEnvelope, TaskStats, GlobalAcpAdaptersStatus } from '../../shared/types'
import type { TestLauncherResult } from '../../shared/types'
import type { GitPushAvailability, GitPushResult } from '../../shared/types'

export function useHealthCheck() {
  return useQuery({
    queryKey: ['health'],
    queryFn: api.checkHealth,
    retry: 1,
    refetchInterval: 10000
  })
}

export function useBootstrap() {
  return useQuery({
    queryKey: ['bootstrap'],
    queryFn: api.bootstrap,
    retry: 3
  })
}

export function useTasks() {
  const queryClient = useQueryClient()

  useEffect(() => {
    if (typeof api.onTaskEvent !== 'function') return
    return api.onTaskEvent((envelope: TaskEventEnvelope) => {
      if (envelope.event.type === 'actor.stdout') return
      void queryClient.invalidateQueries({ queryKey: ['tasks'] })
      void queryClient.invalidateQueries({ queryKey: ['task', envelope.task_id, envelope.workspace_key] })
      if (['actor.completed','human.message','task.created','task.archived','task.unarchived'].includes(envelope.event.type))void queryClient.invalidateQueries({queryKey:['taskSearch']})
      if (['actor.completed','actor.finished','task.cancelled'].includes(envelope.event.type))
        void queryClient.invalidateQueries({ queryKey: ['taskStats', envelope.task_id, envelope.workspace_key] })
    })
  }, [queryClient])

  return useQuery({
    queryKey: ['tasks'],
    queryFn: api.getTasks,
    refetchInterval: 15000,
    retry: 2
  })
}

export function useTaskSearch(query:string){
  return useQuery({queryKey:['taskSearch',query],queryFn:()=>api.searchTasks(query),enabled:!!query.trim()&&typeof window.buddy?.searchTasks==='function',retry:false})
}
export function useTaskArchive(){
  const client=useQueryClient()
  return useMutation({mutationFn:(v:{taskId:string;workspaceKey:string;archived:boolean})=>api.setTaskArchived(v.taskId,v.workspaceKey,v.archived),onSettled:(_data,_error,v)=>{
    void client.invalidateQueries({queryKey:['tasks']});void client.invalidateQueries({queryKey:['task',v.taskId,v.workspaceKey]})
  }})
}
export function useTaskDetail(taskId: string | null, workspaceKey?: string) {
  const client=useQueryClient()
  const key=['task',taskId,workspaceKey] as const
  return useQuery({
    queryKey:key,
    queryFn:async()=>{
      const previous=client.getQueryData<TaskDetail>(key)
      const cursor=previous&&taskUpdateCursor(previous)
      if(previous&&workspaceKey&&cursor&&typeof window.buddy?.getTaskUpdate==='function'){
        try{return mergeTaskUpdate(previous,await api.getTaskUpdate(taskId!,workspaceKey,cursor))}
        catch { /* old app/preload or changed log: fetch one authoritative snapshot */ }
      }
      return api.getTaskDetail(taskId!,workspaceKey)
    },
    enabled:!!taskId&&!!workspaceKey,
    refetchInterval:query=>{
      const status=query.state.data?.state.status
      return !status||status.startsWith('RUNNING_')||status==='PINGING'||status==='COUNTDOWN'?5000:30000
    }
  })
}

export function useEvents(taskId: string | null, since: number, workspaceKey?: string) {
  return useQuery({
    queryKey: ['events', taskId, workspaceKey, since],
    queryFn: () => api.getEvents(taskId!, since, workspaceKey),
    enabled: !!taskId,
    refetchInterval: 1500
  })
}

export function useCreateTask() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: api.createTask,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tasks'] })
    }
  })
}

export function useDeleteTask() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ taskId, workspaceKey }: { taskId: string; workspaceKey?: string }) =>
      api.deleteTask(taskId, workspaceKey),
    onSuccess: (_data,vars) => {
      queryClient.removeQueries({queryKey:['task',vars.taskId,vars.workspaceKey]})
      queryClient.invalidateQueries({ queryKey: ['tasks'] })
    }
  })
}

export function useScheduledRetry() {
  const client=useQueryClient()
  return useMutation({
    mutationFn:({taskId,workspaceKey,enabled}:{taskId:string;workspaceKey:string;enabled:boolean})=>api.setScheduledRetry(taskId,workspaceKey,enabled),
    onSettled:(_data,_error,vars)=>client.invalidateQueries({queryKey:['task',vars.taskId,vars.workspaceKey]})
  })
}

export function useStartTask() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      taskId,
      data
    }: {
      taskId: string
      data: { actor?: string; message?: string; workspace_key?: string }
    }) => api.startTask(taskId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['task'] })
    }
  })
}

export function useSendMessage() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      taskId,
      data
    }: {
      taskId: string
      data: { actor?: string; message?: string; workspace_key?: string; attachmentMeta?: import('../../shared/types').AttachmentMeta[] }
    }) => api.sendMessage(taskId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['task'] })
    }
  })
}

export function useSkipCountdown() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      taskId,
      data
    }: {
      taskId: string
      data: { next_actor?: string; workspace_key?: string }
    }) => api.skipCountdown(taskId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['task'] })
    }
  })
}

export function usePauseCountdown() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      taskId,
      data
    }: {
      taskId: string
      data: { next_actor?: string; workspace_key?: string }
    }) => api.pauseCountdown(taskId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['task'] })
    }
  })
}

export function useInterrupt() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ taskId, workspaceKey }: { taskId: string; workspaceKey?: string }) =>
      api.interrupt(taskId, workspaceKey),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['task'] })
    }
  })
}

export function useCancelTask() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ taskId, workspaceKey }: { taskId: string; workspaceKey?: string }) => api.cancelTask(taskId, workspaceKey),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['task'] })
      queryClient.invalidateQueries({ queryKey: ['tasks'] })
    }
  })
}

export function useEnqueueInstruction() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ taskId, workspaceKey, content, attachments }: { taskId: string; workspaceKey: string; content: string; attachments?: import('../../shared/types').AttachmentMeta[] }) =>
      api.enqueueInstruction(taskId, workspaceKey, content, attachments),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['task'] })
    }
  })
}

export function useDequeueInstruction() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ taskId, workspaceKey, itemId }: { taskId: string; workspaceKey: string; itemId: string }) =>
      api.dequeueInstruction(taskId, workspaceKey, itemId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['task'] })
    }
  })
}

export function useClearInstructionQueue() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ taskId, workspaceKey }: { taskId: string; workspaceKey: string }) =>
      api.clearInstructionQueue(taskId, workspaceKey),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['task'] })
    }
  })
}

export function useInterruptAndInsert() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ taskId, workspaceKey, queueItemId }: { taskId: string; workspaceKey: string; queueItemId: string }) =>
      api.interruptAndInsert(taskId, workspaceKey, queueItemId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['task'] })
    }
  })
}

export function useUpdateGlobalSettings() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (settings: GlobalSettings) => api.updateGlobalSettings(settings),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['bootstrap'] })
    }
  })
}

export function useTestLauncher() {
  return useMutation({
    mutationFn: ({
      actor,
      command,
      env,
      protocol,
      args
    }: {
      actor: string
      command: string
      env?: Record<string, string>
      protocol?: 'cli' | 'acp'
      args?: string[]
    }) => api.testLauncher(actor, command, env, protocol, args)
  })
}

export type { GitDiffStats, GitRemote, GitStatusResult } from '../../shared/types'

export function useGitStatus(repoRoot: string | null | undefined) {
  return useQuery({
    queryKey: ['gitStatus', repoRoot],
    queryFn: () => api.gitStatus(repoRoot!) as Promise<GitStatusResult>,
    enabled: !!repoRoot,
    refetchInterval: 10000
  })
}

export function useGitStageAll() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (repoRoot: string) => api.gitStageAll(repoRoot),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: ['gitStatus'] })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['gitStatus'] })
    }
  })
}

export function useGitCommitAndPush() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ repoRoot, message, remote, push }: { repoRoot: string; message: string; remote: string; push?: boolean }): Promise<GitCommitPushResult> =>
      api.gitCommitAndPush(repoRoot, message, remote, push),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: ['gitStatus'] })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['gitStatus'] })
      queryClient.invalidateQueries({ queryKey: ['gitPushAvailability'] })
    }
  })
}

export function useGitPushAvailability(
  repoRoot: string | null | undefined,
  remote: string | null | undefined,
  branch: string | null | undefined,
  enabled: boolean
) {
  return useQuery({
    queryKey: ['gitPushAvailability', repoRoot, remote, branch],
    queryFn: () => api.gitPushAvailability(repoRoot!, remote!),
    enabled: !!repoRoot && !!remote && enabled,
    retry: 1
  })
}

export function useGitPush() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ repoRoot, remote }: { repoRoot: string; remote: string }): Promise<GitPushResult> =>
      api.gitPush(repoRoot, remote),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['gitStatus'] })
      queryClient.invalidateQueries({ queryKey: ['gitPushAvailability'] })
    }
  })
}

export function useRoundEvents(taskId: string | null, runId: string | null, workspaceKey?: string, actor?: string) {
  return useQuery({
    queryKey: ['roundEvents', taskId, runId, actor, workspaceKey],
    queryFn: () => api.getRoundEvents(taskId!, runId!, workspaceKey, actor),
    enabled: !!taskId && !!runId,
    staleTime: Infinity
  })
}

export function useTaskStats(taskId: string | null, workspaceKey?: string,range?:import('../../shared/types').TaskStatsRange) {
  return useQuery({
    queryKey: ['taskStats', taskId, workspaceKey,range],
    queryFn: () => api.getTaskStats(taskId!, workspaceKey,range),
    enabled: !!taskId,
    staleTime: Infinity
  })
}

export function useAcpGlobalAdapters() {
  return useQuery<GlobalAcpAdaptersStatus>({
    queryKey: ['acpGlobalAdapters'],
    queryFn: () => api.checkAcpGlobalAdapters(),
    staleTime: 5000
  })
}

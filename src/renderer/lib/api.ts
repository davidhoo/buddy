import type {
  AcpModelList,
  AttachmentMeta,
  CountdownInput,
  CreateTaskInput,
  GitCommitPushResult,
  GlobalSettings,
  InstructionQueueItem,
  RoundEventSummary,
  SendMessageInput,
  TestLauncherResult,
  StartTaskInput,
  TaskEventEnvelope,
  TaskSettings,
  TaskStats
} from '../../shared/types'

function buddy() {
  if (!window.buddy) {
    throw new Error('Native Buddy API is unavailable')
  }
  return window.buddy
}

export const api = {
  checkHealth: () => buddy().checkHealth(),
  bootstrap: () => buddy().bootstrap(),
  getTasks: () => buddy().getTasks(),
  searchTasks:(query:string)=>buddy().searchTasks(query),
  setTaskArchived:(taskId:string,workspaceKey:string,archived:boolean)=>buddy().setTaskArchived(taskId,workspaceKey,archived),
  getTaskUpdate: (taskId:string,workspaceKey:string,cursor?:import('../../shared/types').TaskUpdateCursor)=>buddy().getTaskUpdate(taskId,workspaceKey,cursor),
  getTaskDetail: (taskId: string, workspaceKey?: string) =>
    buddy().getTaskDetail(taskId, workspaceKey),
  createTask: (data: CreateTaskInput) =>
    buddy().createTask(data),
  deleteTask: (taskId: string, workspaceKey?: string) =>
    buddy().deleteTask(taskId, workspaceKey),
  cancelTask: (taskId: string, workspaceKey?: string) =>
    buddy().cancelTask(taskId, workspaceKey),
  setScheduledRetry: (taskId:string,workspaceKey:string,enabled:boolean)=>buddy().setScheduledRetry(taskId,workspaceKey,enabled),
  startTask: (taskId: string, data: StartTaskInput) =>
    buddy().startTask(taskId, data),
  sendMessage: (taskId: string, data: SendMessageInput) =>
    buddy().sendMessage(taskId, data),
  skipCountdown: (taskId: string, data: CountdownInput) =>
    buddy().skipCountdown(taskId, data),
  pauseCountdown: (taskId: string, data: CountdownInput) =>
    buddy().pauseCountdown(taskId, data),
  interrupt: (taskId: string, workspaceKey?: string) =>
    buddy().interrupt(taskId, workspaceKey),
  enqueueInstruction: (taskId: string, workspaceKey: string, content: string, attachments?: AttachmentMeta[]) =>
    buddy().enqueueInstruction(taskId, workspaceKey, content, attachments),
  dequeueInstruction: (taskId: string, workspaceKey: string, itemId: string) =>
    buddy().dequeueInstruction(taskId, workspaceKey, itemId),
  clearInstructionQueue: (taskId: string, workspaceKey: string) =>
    buddy().clearInstructionQueue(taskId, workspaceKey),
  interruptAndInsert: (taskId: string, workspaceKey: string, queueItemId: string) =>
    buddy().interruptAndInsert(taskId, workspaceKey, queueItemId),
  getEvents: (taskId: string, since: number, workspaceKey?: string) =>
    buddy().getEvents(taskId, since, workspaceKey),
  getLiveReply: (workspace: string, task: string, run: string) =>
    buddy().getLiveReply?.(workspace, task, run),
  getRoundEvents: (taskId: string, runId: string, workspaceKey?: string, actor?: string) =>
    buddy().getRoundEvents(taskId, runId, workspaceKey, actor) as Promise<RoundEventSummary | null>,
  getTaskStats: (taskId: string, workspaceKey?: string,range?:import('../../shared/types').TaskStatsRange) =>
    buddy().getTaskStats(taskId, workspaceKey,range) as Promise<TaskStats | null>,
  updateGlobalSettings: (settings: GlobalSettings) =>
    buddy().updateGlobalSettings(settings),
  gitStatus: (repoRoot: string) =>
    buddy().gitStatus(repoRoot),
  gitStageAll: (repoRoot: string) =>
    buddy().gitStageAll(repoRoot),
  gitStageFiles: (repoRoot: string, paths: string[]) =>
    buddy().gitStageFiles(repoRoot, paths),
  gitCommitAndPush: (repoRoot: string, message: string, remote: string, push?: boolean): Promise<GitCommitPushResult> =>
    buddy().gitCommitAndPush(repoRoot, message, remote, push),
  gitDiffForCommitMessage: (repoRoot: string, paths?: string[]) =>
    buddy().gitDiffForCommitMessage(repoRoot, paths),
  gitFileDiff: (repoRoot: string, filePath: string) =>
    buddy().gitFileDiff(repoRoot, filePath),
  gitBranches: (repoRoot: string) =>
    buddy().gitBranches(repoRoot) as Promise<string[]>,
  gitCheckout: (repoRoot: string, branch: string) =>
    buddy().gitCheckout(repoRoot, branch),
  gitCreateBranch: (repoRoot: string, branch: string) =>
    buddy().gitCreateBranch(repoRoot, branch),
  gitPushAvailability: (repoRoot: string, remote: string): Promise<import('../../shared/types').GitPushAvailability> =>
    buddy().gitPushAvailability(repoRoot, remote),
  gitPush: (repoRoot: string, remote: string): Promise<import('../../shared/types').GitPushResult> =>
    buddy().gitPush(repoRoot, remote),
  generateCommitMessage: (input: { repoRoot: string; actor: string; model?: string; lang?: string; paths: string[]; taskSettings?: import('../../shared/types').TaskSettings | null }) =>
    buddy().generateCommitMessage(input),
  cancelGenerateCommitMessage: () =>
    buddy().cancelGenerateCommitMessage(),
  testLauncher: (
    actor: string,
    command: string,
    env?: Record<string, string>,
    ...rest: unknown[]
  ) =>
    (buddy().testLauncher as (...args: unknown[]) => unknown)(
      actor,
      command,
      env,
      ...rest
    ) as Promise<TestLauncherResult>,
  detectActorModels: () =>
    buddy().detectActorModels() as Promise<Record<string, string | undefined>>,
  listAcpModels: (actor: string, cwd?: string, context?: import('../../shared/types').ModelListContext) =>
    buddy().listAcpModels(actor, cwd, context) as Promise<AcpModelList>,
  listCliModels: (id: string, context?: import('../../shared/types').ModelListContext) =>
    buddy().listCliModels(id, context) as Promise<AcpModelList>,
  updateTaskLauncherModel: (taskId: string, workspaceKey: string, actor: string, model: string) =>
    buddy().updateTaskLauncherModel(taskId, workspaceKey, actor, model) as Promise<TaskSettings>,
  checkAcpGlobalAdapters: () =>
    buddy().checkAcpGlobalAdapters(),
  onTaskEvent: (callback: (payload: TaskEventEnvelope) => void) =>
    buddy().onTaskEvent(callback)
}

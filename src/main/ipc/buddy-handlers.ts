import type { IpcMain } from 'electron'
import type {
  AcpModelList,
  AttachmentMeta,
  CountdownInput,
  CreateTaskInput,
  GlobalSettings,
  GitCommitPushResult,
  TaskSettings,
  RoundEventSummary,
  SendMessageInput,
  StartTaskInput,
  TaskStats,
  TestLauncherResult,
  GlobalAcpAdaptersStatus
} from '../../shared/types'

export interface BuddyHandlerService {
  getAgentInventory?():Promise<import('../../shared/agents').AgentInventorySnapshot>
  refreshLocalAgents?(mode?:'all'|'scan'|'updates'):Promise<import('../../shared/agents').AgentInventorySnapshot>
  getAgentUpdateState?():Promise<import('../../shared/agents').AgentUpdateSnapshot>
  startAgentUpdates?(ids:string[],requestId:string):Promise<import('../../shared/agents').AgentUpdateSnapshot>
  listCliModels?(id:string, context?: import('../../shared/types').ModelListContext):Promise<AcpModelList>
  listLocalAgents?(force?:boolean):Promise<import('../../shared/agents').LocalAgent[]>
  configureAgent?(id:string,config:import('../../shared/agents').AgentConfiguration):Promise<void>
  probeLocalAgent?(id:string):Promise<import('../../shared/agents').LocalAgent>
  checkAgentUpdates?(force?:boolean):Promise<import('../../shared/agents').LocalAgent[]>
  updateLocalAgents?(ids:string[]):Promise<import('../../shared/agents').AgentUpdateJob[]>
  getAgentUpdateJobs?():Promise<import('../../shared/agents').AgentUpdateJob[]>
  cancelAgentUpdates?():Promise<void>

  checkHealth(): Promise<boolean>
  bootstrap(): Promise<unknown>
  getTasks(): Promise<unknown>
  searchTasks(query:string):Promise<unknown>
  setTaskArchived(taskId:string,workspaceKey:string,archived:boolean):Promise<void>
  getTaskDetail(taskId: string, workspaceKey?: string): Promise<unknown>
  getTaskUpdate(taskId:string,workspaceKey:string,cursor?:import('../../shared/types').TaskUpdateCursor):Promise<unknown>
  createTask(input: CreateTaskInput): Promise<unknown>
  deleteTask(taskId: string, workspaceKey?: string): Promise<void>
  setScheduledRetry(taskId:string,workspaceKey:string,enabled:boolean):Promise<void>
  startTask(taskId: string, input: StartTaskInput): Promise<void>
  sendMessage(taskId: string, input: SendMessageInput): Promise<void>
  skipCountdown(taskId: string, input: CountdownInput): Promise<void>
  pauseCountdown(taskId: string, input: CountdownInput): Promise<void>
  interrupt(taskId: string, workspaceKey?: string): Promise<void>
  cancelTask(taskId: string, workspaceKey?: string): Promise<void>
  enqueueInstruction(taskId: string, workspaceKey: string, content: string, attachments?: AttachmentMeta[]): Promise<unknown>
  dequeueInstruction(taskId: string, workspaceKey: string, itemId: string): Promise<void>
  clearInstructionQueue(taskId: string, workspaceKey: string): Promise<void>
  interruptAndInsert(taskId: string, workspaceKey: string, queueItemId: string): Promise<void>
  getEvents(taskId: string, since: number, workspaceKey?: string): Promise<unknown>
  getLiveReply?(workspace: string, task: string, run: string): import('../../shared/live-reply').LiveReply | undefined
  getRoundEvents(taskId: string, runId: string, workspaceKey?: string, actor?: string): Promise<RoundEventSummary | null>
  getTaskStats(taskId: string, workspaceKey?: string,range?:import('../../shared/types').TaskStatsRange): Promise<TaskStats | null>
  updateGlobalSettings(settings: GlobalSettings): Promise<unknown>
  gitStatus(repoRoot: string): Promise<unknown>
  gitStageAll(repoRoot: string): Promise<void>
  gitStageFiles(repoRoot: string, paths: string[]): Promise<void>
  gitCommitAndPush(repoRoot: string, message: string, remote: string, push?: boolean): Promise<GitCommitPushResult>
  gitDiffForCommitMessage(repoRoot: string, paths?: string[]): Promise<string>
  gitFileDiff(repoRoot: string, filePath: string): Promise<string>
  gitBranches(repoRoot: string): Promise<string[]>
  gitCheckout(repoRoot: string, branch: string): Promise<void>
  gitCreateBranch(repoRoot: string, branch: string): Promise<void>
  gitPushAvailability(repoRoot: string, remote: string): Promise<import('../../shared/types').GitPushAvailability>
  gitPush(repoRoot: string, remote: string): Promise<import('../../shared/types').GitPushResult>
  generateCommitMessage(input: { repoRoot: string; actor: string; model?: string; lang?: string; paths: string[]; taskSettings?: unknown }): Promise<{ message: string }>
  cancelGenerateCommitMessage(): void
  testLauncher(actor: string, command: string, env?: Record<string, string>, protocol?: 'cli' | 'acp', args?: string[]): Promise<TestLauncherResult>
  detectActorModels(): Promise<Record<string, string | undefined>>
  listAcpModels(actor: string, cwd?: string, context?: import('../../shared/types').ModelListContext): Promise<AcpModelList>
  updateTaskText(taskId: string, workspaceKey: string, taskText: string): Promise<void>
  updateTaskLauncherModel(taskId: string, workspaceKey: string, actor: string, model: string): Promise<TaskSettings>
  checkAcpGlobalAdapters(): Promise<GlobalAcpAdaptersStatus> | GlobalAcpAdaptersStatus

  getLibrarySnapshot?(force?: boolean): Promise<import('../../shared/library').LibrarySnapshot>
  refreshLibrary?(force?: boolean): Promise<import('../../shared/library').LibrarySnapshot>
  importLibrarySkills?(discoveryIds: string[]): Promise<import('../../shared/library').LibraryBatchResult>
  setLibrarySkillAssignment?(skillId: string, targetId: string, enabled: boolean): Promise<import('../../shared/library').LibraryOpResult>
  ejectLibraryServer?(serverId: string): Promise<import('../../shared/library').LibraryOpResult>
  ejectLibrarySkill?(skillId: string): Promise<import('../../shared/library').LibraryOpResult>
  addLibraryServer?(name: string, raw: Record<string, unknown>): Promise<import('../../shared/library').LibraryOpResult>
  importLibraryServers?(discoveryIds: string[]): Promise<import('../../shared/library').LibraryBatchResult>
  setLibraryServerAssignment?(serverId: string, targetId: string, enabled: boolean): Promise<import('../../shared/library').LibraryOpResult>
  openLibraryAuthGuidance?(targetId: string, serverName: string): Promise<{ title: string; steps: string[] }>
  openLibraryDir?(): Promise<string>
  openLibraryBackupsDir?(): Promise<string>
  ensureLibraryAcpHome?(agentId: string): Promise<{ home: string; notes: string[] }>
}

type IpcHandle = Pick<IpcMain, 'handle'>

export function registerBuddyHandlers(ipcMain: IpcHandle, service: BuddyHandlerService): void {
  for (const method of ['getAgentInventory','refreshLocalAgents','getAgentUpdateState','startAgentUpdates','listCliModels','listLocalAgents','configureAgent','probeLocalAgent','checkAgentUpdates','updateLocalAgents','getAgentUpdateJobs','cancelAgentUpdates'] as const) {
    ipcMain.handle('buddy:'+method, (_event, ...args: unknown[]) => {
      const fn = service[method] as ((...input: unknown[])=>unknown) | undefined
      if(!fn) throw new Error('Agent service unavailable')
      return fn.apply(service,args)
    })
  }
  for (const method of [
    'getLibrarySnapshot','refreshLibrary','importLibrarySkills','setLibrarySkillAssignment','ejectLibrarySkill',
    'ejectLibraryServer','addLibraryServer','importLibraryServers','setLibraryServerAssignment','openLibraryAuthGuidance','openLibraryDir',
    'openLibraryBackupsDir','ensureLibraryAcpHome'
  ] as const) {
    ipcMain.handle('buddy:'+method, (_event, ...args: unknown[]) => {
      const fn = service[method] as ((...input: unknown[])=>unknown) | undefined
      if(!fn) throw new Error('Library service unavailable')
      return fn.apply(service,args)
    })
  }
  ipcMain.handle('buddy:checkHealth', () => service.checkHealth())
  ipcMain.handle('buddy:bootstrap', () => service.bootstrap())
  ipcMain.handle('buddy:getTasks', () => service.getTasks())
  ipcMain.handle('buddy:searchTasks',(_event,query:string)=>service.searchTasks(query))
  ipcMain.handle('buddy:setTaskArchived',(_event,taskId:string,workspaceKey:string,archived:boolean)=>service.setTaskArchived(taskId,workspaceKey,archived))
  ipcMain.handle('buddy:getTaskUpdate',(_event,taskId:string,workspaceKey:string,cursor?:import('../../shared/types').TaskUpdateCursor)=>service.getTaskUpdate(taskId,workspaceKey,cursor))
  ipcMain.handle('buddy:getTaskDetail', (_event, taskId: string, workspaceKey?: string) =>
    service.getTaskDetail(taskId, workspaceKey)
  )
  ipcMain.handle('buddy:createTask', (_event, input: CreateTaskInput) =>
    service.createTask(input)
  )
  ipcMain.handle('buddy:deleteTask', (_event, taskId: string, workspaceKey?: string) =>
    service.deleteTask(taskId, workspaceKey)
  )
  ipcMain.handle('buddy:setScheduledRetry', (_event,taskId:string,workspaceKey:string,enabled:boolean)=>service.setScheduledRetry(taskId,workspaceKey,enabled))
  ipcMain.handle('buddy:startTask', (_event, taskId: string, input: StartTaskInput) =>
    service.startTask(taskId, input)
  )
  ipcMain.handle('buddy:sendMessage', (_event, taskId: string, input: SendMessageInput) =>
    service.sendMessage(taskId, input)
  )
  ipcMain.handle('buddy:skipCountdown', (_event, taskId: string, input: CountdownInput) =>
    service.skipCountdown(taskId, input)
  )
  ipcMain.handle('buddy:pauseCountdown', (_event, taskId: string, input: CountdownInput) =>
    service.pauseCountdown(taskId, input)
  )
  ipcMain.handle('buddy:interrupt', (_event, taskId: string, workspaceKey?: string) =>
    service.interrupt(taskId, workspaceKey)
  )
  ipcMain.handle('buddy:cancelTask', (_event, taskId: string, workspaceKey?: string) =>
    service.cancelTask(taskId, workspaceKey)
  )
  ipcMain.handle('buddy:enqueueInstruction', (_event, taskId: string, workspaceKey: string, content: string, attachments?: AttachmentMeta[]) =>
    service.enqueueInstruction(taskId, workspaceKey, content, attachments)
  )
  ipcMain.handle('buddy:dequeueInstruction', (_event, taskId: string, workspaceKey: string, itemId: string) =>
    service.dequeueInstruction(taskId, workspaceKey, itemId)
  )
  ipcMain.handle('buddy:clearInstructionQueue', (_event, taskId: string, workspaceKey: string) =>
    service.clearInstructionQueue(taskId, workspaceKey)
  )
  ipcMain.handle('buddy:interruptAndInsert', (_event, taskId: string, workspaceKey: string, queueItemId: string) =>
    service.interruptAndInsert(taskId, workspaceKey, queueItemId)
  )
  ipcMain.handle('buddy:getEvents', (_event, taskId: string, since: number, workspaceKey?: string) =>
    service.getEvents(taskId, since, workspaceKey)
  )
  ipcMain.handle('buddy:getLiveReply', (_event, workspace: string, task: string, run: string) =>
    service.getLiveReply?.(workspace, task, run)
  )
  ipcMain.handle('buddy:getRoundEvents', (_event, taskId: string, runId: string, workspaceKey?: string, actor?: string) =>
    service.getRoundEvents(taskId, runId, workspaceKey, actor)
  )
  ipcMain.handle('buddy:getTaskStats', (_event, taskId: string, workspaceKey?: string,range?:import('../../shared/types').TaskStatsRange) =>
    service.getTaskStats(taskId, workspaceKey,range)
  )
  ipcMain.handle('buddy:updateGlobalSettings', (_event, settings: GlobalSettings) =>
    service.updateGlobalSettings(settings)
  )
  ipcMain.handle('buddy:gitStatus', (_event, repoRoot: string) =>
    service.gitStatus(repoRoot)
  )
  ipcMain.handle('buddy:gitStageAll', (_event, repoRoot: string) =>
    service.gitStageAll(repoRoot)
  )
  ipcMain.handle('buddy:gitStageFiles', (_event, repoRoot: string, paths: string[]) =>
    service.gitStageFiles(repoRoot, paths)
  )
  ipcMain.handle('buddy:gitCommitAndPush', (_event, repoRoot: string, message: string, remote: string, push?: boolean) =>
    service.gitCommitAndPush(repoRoot, message, remote, push)
  )
  ipcMain.handle('buddy:gitDiffForCommitMessage', (_event, repoRoot: string, paths?: string[]) =>
    service.gitDiffForCommitMessage(repoRoot, paths)
  )
  ipcMain.handle('buddy:gitFileDiff', (_event, repoRoot: string, filePath: string) =>
    service.gitFileDiff(repoRoot, filePath)
  )
  ipcMain.handle('buddy:gitBranches', (_event, repoRoot: string) =>
    service.gitBranches(repoRoot)
  )
  ipcMain.handle('buddy:gitCheckout', (_event, repoRoot: string, branch: string) =>
    service.gitCheckout(repoRoot, branch)
  )
  ipcMain.handle('buddy:gitCreateBranch', (_event, repoRoot: string, branch: string) =>
    service.gitCreateBranch(repoRoot, branch)
  )
  ipcMain.handle('buddy:gitPushAvailability', (_event, repoRoot: string, remote: string) =>
    service.gitPushAvailability(repoRoot, remote)
  )
  ipcMain.handle('buddy:gitPush', (_event, repoRoot: string, remote: string) =>
    service.gitPush(repoRoot, remote)
  )
  ipcMain.handle('buddy:generateCommitMessage', (_event, input: { repoRoot: string; actor: string; model?: string; lang?: string; paths: string[]; taskSettings?: unknown }) =>
    service.generateCommitMessage(input as { repoRoot: string; actor: string; model?: string; lang?: string; paths: string[]; taskSettings?: import('../../shared/types').TaskSettings | null })
  )
  ipcMain.handle('buddy:cancelGenerateCommitMessage', () =>
    service.cancelGenerateCommitMessage()
  )
  ipcMain.handle(
    'buddy:testLauncher',
    (_event, actor: string, command: string, env?: Record<string, string>, ...rest: unknown[]) =>
      (service.testLauncher as (...args: unknown[]) => Promise<TestLauncherResult>)(actor, command, env, ...rest)
  )
  ipcMain.handle('buddy:detectActorModels', () =>
    service.detectActorModels()
  )
  ipcMain.handle('buddy:listAcpModels', (_event, actor: string, cwd?: string, context?: import('../../shared/types').ModelListContext) =>
    service.listAcpModels(actor, cwd, context)
  )
  // listCliModels is registered via the generic method loop; signature accepts optional context.
  ipcMain.handle('buddy:updateTaskText', (_event, taskId: string, workspaceKey: string, taskText: string) =>
    service.updateTaskText(taskId, workspaceKey, taskText)
  )
  ipcMain.handle('buddy:updateTaskLauncherModel', (_event, taskId: string, workspaceKey: string, actor: string, model: string) =>
    service.updateTaskLauncherModel(taskId, workspaceKey, actor, model)
  )
  ipcMain.handle('buddy:checkAcpGlobalAdapters', () =>
    service.checkAcpGlobalAdapters()
  )
}

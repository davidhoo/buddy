import type {
  AcpModelList,
  AttachmentMeta,
  BootstrapResponse,
  CountdownInput,
  CreateTaskInput,
  CreateTaskResult,
  Event,
  GitCommitPushResult,
  GlobalAcpAdaptersStatus,
  GlobalSettings,
  InstructionQueueItem,
  RoundEventSummary,
  SendMessageInput,
  StartTaskInput,
  Task,
  TaskDetail,
  TaskSettings,
  TaskEventEnvelope,
  TaskStats,
  TestLauncherResult
} from '../shared/types'

type Listener = (event: unknown, payload: TaskEventEnvelope) => void

interface IpcLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  on(channel: string, listener: Listener): void
  removeListener(channel: string, listener: Listener): void
}

export function createBuddyPreloadApi(ipc: IpcLike) {
  const subscribe = <T>(channel:string,callback:(payload:T)=>void) => {
    const listener:Listener=(_event,payload)=>callback(payload as unknown as T)
    ipc.on(channel,listener)
    return ()=>ipc.removeListener(channel,listener)
  }
  return {
    getAgentInventory: () => ipc.invoke('buddy:getAgentInventory') as Promise<import('../shared/agents').AgentInventorySnapshot>,
    refreshLocalAgents: (mode:'all'|'scan'|'updates'='all') => ipc.invoke('buddy:refreshLocalAgents',mode) as Promise<import('../shared/agents').AgentInventorySnapshot>,
    getAgentUpdateState: () => ipc.invoke('buddy:getAgentUpdateState') as Promise<import('../shared/agents').AgentUpdateSnapshot>,
    startAgentUpdates: (ids:string[],requestId:string) => ipc.invoke('buddy:startAgentUpdates',ids,requestId) as Promise<import('../shared/agents').AgentUpdateSnapshot>,
    onAgentInventory: (callback:(state:import('../shared/agents').AgentInventorySnapshot)=>void) => subscribe('buddy:agent-inventory',callback),
    onAgentUpdate: (callback:(state:import('../shared/agents').AgentUpdateSnapshot)=>void) => subscribe('buddy:agent-update',callback),
    onModelCatalog: (callback:(update:import('../shared/types').ModelCatalogUpdate)=>void) =>
      subscribe('buddy:model-catalog', callback),
    onOpenAgentUpdates: (callback:()=>void) => subscribe('buddy:open-agents',callback),
    listCliModels: (id:string, context?: import('../shared/types').ModelListContext) =>
      ipc.invoke('buddy:listCliModels', id, context) as Promise<AcpModelList>,
    listLocalAgents: (force=false) => ipc.invoke('buddy:listLocalAgents',force) as Promise<import('../shared/agents').LocalAgent[]>,
    configureAgent: (id:string,config:import('../shared/agents').AgentConfiguration) => ipc.invoke('buddy:configureAgent',id,config) as Promise<void>,
    probeLocalAgent: (id:string) => ipc.invoke('buddy:probeLocalAgent',id) as Promise<import('../shared/agents').LocalAgent>,
    checkAgentUpdates: (force=false) => ipc.invoke('buddy:checkAgentUpdates',force) as Promise<import('../shared/agents').LocalAgent[]>,
    updateLocalAgents: (ids:string[]) => ipc.invoke('buddy:updateLocalAgents',ids) as Promise<import('../shared/agents').AgentUpdateJob[]>,
    getAgentUpdateJobs: () => ipc.invoke('buddy:getAgentUpdateJobs') as Promise<import('../shared/agents').AgentUpdateJob[]>,
    cancelAgentUpdates: () => ipc.invoke('buddy:cancelAgentUpdates') as Promise<void>,

    getLibrarySnapshot: (force=false) =>
      ipc.invoke('buddy:getLibrarySnapshot', force) as Promise<import('../shared/library').LibrarySnapshot>,
    refreshLibrary: (force=false) =>
      ipc.invoke('buddy:refreshLibrary', force) as Promise<import('../shared/library').LibrarySnapshot>,
    importLibrarySkills: (discoveryIds: string[]) =>
      ipc.invoke('buddy:importLibrarySkills', discoveryIds) as Promise<import('../shared/library').LibraryBatchResult>,
    setLibrarySkillAssignment: (skillId: string, targetId: string, enabled: boolean) =>
      ipc.invoke('buddy:setLibrarySkillAssignment', skillId, targetId, enabled) as Promise<import('../shared/library').LibraryOpResult>,
    ejectLibraryServer: (serverId: string) =>
      ipc.invoke('buddy:ejectLibraryServer', serverId) as Promise<import('../shared/library').LibraryOpResult>,
    ejectLibrarySkill: (skillId: string) =>
      ipc.invoke('buddy:ejectLibrarySkill', skillId) as Promise<import('../shared/library').LibraryOpResult>,
    addLibraryServer: (name: string, raw: Record<string, unknown>) =>
      ipc.invoke('buddy:addLibraryServer', name, raw) as Promise<import('../shared/library').LibraryOpResult>,
    importLibraryServers: (discoveryIds: string[]) =>
      ipc.invoke('buddy:importLibraryServers', discoveryIds) as Promise<import('../shared/library').LibraryBatchResult>,
    setLibraryServerAssignment: (serverId: string, targetId: string, enabled: boolean) =>
      ipc.invoke('buddy:setLibraryServerAssignment', serverId, targetId, enabled) as Promise<import('../shared/library').LibraryOpResult>,
    openLibraryAuthGuidance: (targetId: string, serverName: string) =>
      ipc.invoke('buddy:openLibraryAuthGuidance', targetId, serverName) as Promise<{ title: string; steps: string[] }>,
    openLibraryDir: () => ipc.invoke('buddy:openLibraryDir') as Promise<string>,
    openLibraryBackupsDir: () => ipc.invoke('buddy:openLibraryBackupsDir') as Promise<string>,
    ensureLibraryAcpHome: (agentId: string) =>
      ipc.invoke('buddy:ensureLibraryAcpHome', agentId) as Promise<{ home: string; notes: string[] }>,

    checkHealth: (): Promise<boolean> =>
      ipc.invoke('buddy:checkHealth') as Promise<boolean>,
    bootstrap: (): Promise<BootstrapResponse> =>
      ipc.invoke('buddy:bootstrap') as Promise<BootstrapResponse>,
    getTasks: (): Promise<Task[]> =>
      ipc.invoke('buddy:getTasks') as Promise<Task[]>,
    searchTasks:(query:string):Promise<import('../shared/types').TaskSearchResult>=>ipc.invoke('buddy:searchTasks',query) as Promise<import('../shared/types').TaskSearchResult>,
    setTaskArchived:(taskId:string,workspaceKey:string,archived:boolean):Promise<void>=>ipc.invoke('buddy:setTaskArchived',taskId,workspaceKey,archived) as Promise<void>,
    getTaskUpdate: (taskId:string,workspaceKey:string,cursor?:import('../shared/types').TaskUpdateCursor):Promise<import('../shared/types').TaskUpdate>=>ipc.invoke('buddy:getTaskUpdate',taskId,workspaceKey,cursor) as Promise<import('../shared/types').TaskUpdate>,
    getTaskDetail: (taskId: string, workspaceKey?: string): Promise<TaskDetail> =>
      ipc.invoke('buddy:getTaskDetail', taskId, workspaceKey) as Promise<TaskDetail>,
    createTask: (input: CreateTaskInput): Promise<CreateTaskResult> =>
      ipc.invoke('buddy:createTask', input) as Promise<CreateTaskResult>,
    deleteTask: (taskId: string, workspaceKey?: string): Promise<void> =>
      ipc.invoke('buddy:deleteTask', taskId, workspaceKey) as Promise<void>,
    setScheduledRetry: (taskId:string,workspaceKey:string,enabled:boolean):Promise<void>=>ipc.invoke('buddy:setScheduledRetry',taskId,workspaceKey,enabled) as Promise<void>,
    startTask: (taskId: string, input: StartTaskInput): Promise<void> =>
      ipc.invoke('buddy:startTask', taskId, input) as Promise<void>,
    sendMessage: (taskId: string, input: SendMessageInput): Promise<void> =>
      ipc.invoke('buddy:sendMessage', taskId, input) as Promise<void>,
    skipCountdown: (taskId: string, input: CountdownInput): Promise<void> =>
      ipc.invoke('buddy:skipCountdown', taskId, input) as Promise<void>,
    pauseCountdown: (taskId: string, input: CountdownInput): Promise<void> =>
      ipc.invoke('buddy:pauseCountdown', taskId, input) as Promise<void>,
    interrupt: (taskId: string, workspaceKey?: string): Promise<void> =>
      ipc.invoke('buddy:interrupt', taskId, workspaceKey) as Promise<void>,
    cancelTask: (taskId: string, workspaceKey?: string): Promise<void> =>
      ipc.invoke('buddy:cancelTask', taskId, workspaceKey) as Promise<void>,
    enqueueInstruction: (taskId: string, workspaceKey: string, content: string, attachments?: AttachmentMeta[]): Promise<InstructionQueueItem> =>
      ipc.invoke('buddy:enqueueInstruction', taskId, workspaceKey, content, attachments) as Promise<InstructionQueueItem>,
    dequeueInstruction: (taskId: string, workspaceKey: string, itemId: string): Promise<void> =>
      ipc.invoke('buddy:dequeueInstruction', taskId, workspaceKey, itemId) as Promise<void>,
    clearInstructionQueue: (taskId: string, workspaceKey: string): Promise<void> =>
      ipc.invoke('buddy:clearInstructionQueue', taskId, workspaceKey) as Promise<void>,
    interruptAndInsert: (taskId: string, workspaceKey: string, queueItemId: string): Promise<void> =>
      ipc.invoke('buddy:interruptAndInsert', taskId, workspaceKey, queueItemId) as Promise<void>,
    getEvents: (taskId: string, since: number, workspaceKey?: string): Promise<{ events: Event[] }> =>
      ipc.invoke('buddy:getEvents', taskId, since, workspaceKey) as Promise<{ events: Event[] }>,
    getLiveReply: (workspace: string, task: string, run: string) =>
      ipc.invoke('buddy:getLiveReply', workspace, task, run) as Promise<import('../shared/live-reply').LiveReply | undefined>,
    getRoundEvents: (taskId: string, runId: string, workspaceKey?: string, actor?: string): Promise<RoundEventSummary | null> =>
      ipc.invoke('buddy:getRoundEvents', taskId, runId, workspaceKey, actor) as Promise<RoundEventSummary | null>,
    getTaskStats: (taskId: string, workspaceKey?: string,range?:import('../shared/types').TaskStatsRange): Promise<TaskStats | null> =>
      ipc.invoke('buddy:getTaskStats', taskId, workspaceKey,range) as Promise<TaskStats | null>,
    updateGlobalSettings: (settings: GlobalSettings): Promise<GlobalSettings> =>
      ipc.invoke('buddy:updateGlobalSettings', settings) as Promise<GlobalSettings>,
    gitStatus: (repoRoot: string): Promise<unknown> =>
      ipc.invoke('buddy:gitStatus', repoRoot),
    gitStageAll: (repoRoot: string): Promise<void> =>
      ipc.invoke('buddy:gitStageAll', repoRoot) as Promise<void>,
    gitStageFiles: (repoRoot: string, paths: string[]): Promise<void> =>
      ipc.invoke('buddy:gitStageFiles', repoRoot, paths) as Promise<void>,
    gitCommitAndPush: (repoRoot: string, message: string, remote: string, push?: boolean): Promise<GitCommitPushResult> =>
      ipc.invoke('buddy:gitCommitAndPush', repoRoot, message, remote, push) as Promise<GitCommitPushResult>,
    gitDiffForCommitMessage: (repoRoot: string, paths?: string[]): Promise<string> =>
      ipc.invoke('buddy:gitDiffForCommitMessage', repoRoot, paths) as Promise<string>,
    gitFileDiff: (repoRoot: string, filePath: string): Promise<string> =>
      ipc.invoke('buddy:gitFileDiff', repoRoot, filePath) as Promise<string>,
    gitBranches: (repoRoot: string): Promise<string[]> =>
      ipc.invoke('buddy:gitBranches', repoRoot) as Promise<string[]>,
    gitCheckout: (repoRoot: string, branch: string): Promise<void> =>
      ipc.invoke('buddy:gitCheckout', repoRoot, branch) as Promise<void>,
    gitCreateBranch: (repoRoot: string, branch: string): Promise<void> =>
      ipc.invoke('buddy:gitCreateBranch', repoRoot, branch) as Promise<void>,
    gitPushAvailability: (repoRoot: string, remote: string): Promise<import('../shared/types').GitPushAvailability> =>
      ipc.invoke('buddy:gitPushAvailability', repoRoot, remote) as Promise<import('../shared/types').GitPushAvailability>,
    gitPush: (repoRoot: string, remote: string): Promise<import('../shared/types').GitPushResult> =>
      ipc.invoke('buddy:gitPush', repoRoot, remote) as Promise<import('../shared/types').GitPushResult>,
    generateCommitMessage: (input: { repoRoot: string; actor: string; model?: string; lang?: string; paths: string[]; taskSettings?: import('../shared/types').TaskSettings | null }): Promise<{ message: string }> =>
      ipc.invoke('buddy:generateCommitMessage', input) as Promise<{ message: string }>,
    cancelGenerateCommitMessage: (): Promise<void> =>
      ipc.invoke('buddy:cancelGenerateCommitMessage') as Promise<void>,
    testLauncher: (
      actor: string,
      command: string,
      env?: Record<string, string>,
      ...rest: unknown[]
    ): Promise<TestLauncherResult> =>
      (ipc.invoke as (...args: unknown[]) => Promise<TestLauncherResult>)(
        'buddy:testLauncher',
        actor,
        command,
        env,
        ...rest
      ),
    detectActorModels: (): Promise<Record<string, string | undefined>> =>
      ipc.invoke('buddy:detectActorModels') as Promise<Record<string, string | undefined>>,
    listAcpModels: (actor: string, cwd?: string, context?: import('../shared/types').ModelListContext): Promise<AcpModelList> =>
      ipc.invoke('buddy:listAcpModels', actor, cwd, context) as Promise<AcpModelList>,
    updateTaskText: (taskId: string, workspaceKey: string, taskText: string): Promise<void> =>
      ipc.invoke('buddy:updateTaskText', taskId, workspaceKey, taskText) as Promise<void>,
    updateTaskLauncherModel: (taskId: string, workspaceKey: string, actor: string, model: string): Promise<TaskSettings> =>
      ipc.invoke('buddy:updateTaskLauncherModel', taskId, workspaceKey, actor, model) as Promise<TaskSettings>,
    checkAcpGlobalAdapters: (): Promise<GlobalAcpAdaptersStatus> =>
      ipc.invoke('buddy:checkAcpGlobalAdapters') as Promise<GlobalAcpAdaptersStatus>,
    onTaskEvent: (callback: (payload: TaskEventEnvelope) => void): (() => void) => {
      const listener: Listener = (_event, payload) => callback(payload)
      ipc.on('buddy:event', listener)
      return () => ipc.removeListener('buddy:event', listener)
    }
  }
}

export type BuddyPreloadApi = ReturnType<typeof createBuddyPreloadApi>

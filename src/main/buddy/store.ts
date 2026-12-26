import {
  access,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import type {
  CreateTaskInput,
  AttachmentMeta,
  CreateTaskResult,
  Event,
  GlobalSettings,
  InstructionQueueItem,
  Launcher,
  RoundEventEntry,
  RoundEventSummary,
  Task,
  TaskActorStats,
  TaskDetail,
  TaskUpdateCursor,
  TaskUpdate,
  TaskSearchResult,
  TaskSettings,
  TaskState,
  TaskStats,
  TaskStatsRange,
  TranscriptEntry
} from '../../shared/types'
import { normalizeGlobalSettings, normalizeLauncher, normalizeLaunchers } from '../../shared/defaults'
import { AGENT_RECIPES } from '../../shared/agents'
import { validateTaskId } from '../../shared/task-id'
import { canonicalRepoRoot, createBuddyPaths, taskDir, workspaceKeyForRepo } from './paths'
import { readCodeBuddyRounds, type UsageWindow } from './codebuddy-usage'
import { normalizeTokenUsage } from './token-usage'
import { redactJsonValue } from './redact'
import { detectModelFromConfig } from './model-detect'
import { readKimiSessionInsight, readOpencodeSessionModel } from './session-insight'
import { parseJsonlBuffer } from './parsers'
import { LiveRun } from './live-reply'
import { BuddyEventBus } from './events'
import { JsonlCache } from './jsonl-cache'
import {makeTaskUpdate} from '../../shared/task-update'
import type { LiveReply } from '../../shared/live-reply'
import { commandKindFor, parserActorForKind } from './launchers'
import { parseEventLine, parseGlobalSettings, parseTaskSettings, parseTaskState } from './schemas'

interface TaskMeta {
  task_text?: string
  context_text?: string
}

// Preserve the existing initial-state contract for legacy Python consumers.
const ACTORS = [
  'claude', 'codex', 'cursor', 'agy', 'opencode', 'kimi', 'dsh',
  'wecode_claude', 'wecode_codex', 'wecode_opencode'
] as const

export class BuddyStore {
  private readonly writeTails = new Map<string, Promise<unknown>>()
  private readonly eventCache=new JsonlCache<Event>(line=>[parseEventLine(line) as Event])
  private readonly transcriptCache=new JsonlCache<TranscriptEntry>(line=>transcriptEntryFromJson(JSON.parse(line)))
  private readonly roundUsageCache=new Map<string,{signature:string;summary:RoundEventSummary}>()
  private readonly summaryCache=new Map<string,{signature:string;task:Task}>()
  constructor(public readonly dataRoot: string,private readonly eventBus?:BuddyEventBus) {}

  private async serializeTaskWrite<T>(taskId:string,workspaceKey:string,operation:()=>Promise<T>):Promise<T> {
    const key=JSON.stringify([workspaceKey,taskId])
    const previous=this.writeTails.get(key)??Promise.resolve()
    const next=previous.catch(()=>{}).then(operation)
    this.writeTails.set(key,next)
    try { return await next } finally { if(this.writeTails.get(key)===next)this.writeTails.delete(key) }
  }

  async getTasks(onlyWorkspace?:string): Promise<Task[]> {
    const paths = createBuddyPaths(this.dataRoot)
    const workspaceKeys = onlyWorkspace?[onlyWorkspace]:await listDirectoryNames(paths.workspacesDir)
    const tasks: Task[] = []

    for (const workspaceKey of workspaceKeys) {
      const tasksDir = join(paths.workspacesDir, workspaceKey, 'tasks')
      const taskIds = await listDirectoryNames(tasksDir)
      for (const taskId of taskIds) {
        try {
          const path=this.statePath(taskId,workspaceKey)
          const st=await stat(path)
          const signature=JSON.stringify([st.ino,st.mtimeMs,st.size])
          const cached=this.summaryCache.get(path)
          if(cached?.signature===signature){tasks.push(cached.task);continue}
          const state = await this.readTaskState(taskId, workspaceKey)
          const summary:Task={
            task_id: taskId,
            workspace_key: workspaceKey,
            task_dir: this.taskDirectory(taskId, workspaceKey),
            status: state.status,
            updated_at: state.updated_at ?? '',
            repo_root: state.repo_root ?? '',
            round: state.round,
            active_run: state.active_run ?? null,
            execution_mode: state.execution_mode ?? 'immediate',
            queue: state.queue,
            created_at: state.created_at,
            archived_at:state.archived_at,
            pending_confirmation:!!state.pending_break?.actor
          }
          tasks.push(summary)
          this.summaryCache.delete(path);this.summaryCache.set(path,{signature,task:summary})
          if(this.summaryCache.size>2000)this.summaryCache.delete(this.summaryCache.keys().next().value!)
        } catch {
          // Ignore unreadable task directories; schema errors surface on detail load.
        }
      }
    }

    return tasks.sort((a, b) => b.updated_at.localeCompare(a.updated_at))
  }

  /** User-initiated local search. Never reads hidden context, tool logs or
   * sends task content off-device. Results are bounded and ordered by recency. */
  async searchTasks(query:string,aborted:()=>boolean=()=>false):Promise<TaskSearchResult>{
    const term=query.trim().slice(0,200).toLocaleLowerCase()
    if(!term)return {hits:[],truncated:false}
    const hits:TaskSearchResult['hits']=[]
    const found=(text:string)=>text.toLocaleLowerCase().includes(term)
    const excerpt=(text:string)=>{
      const index=text.toLocaleLowerCase().indexOf(term)
      return (index>40?'…':'')+text.slice(Math.max(0,index-40),index+term.length+80).replace(/\s+/g,' ').trim()+(text.length>index+term.length+80?'…':'')
    }
    for(const task of await this.getTasks()){
      if(aborted())break
      if(hits.length>=150)return {hits,truncated:true}
      const base={task_id:task.task_id,workspace_key:task.workspace_key}
      if(found(task.task_id)){hits.push({...base,field:'title',snippet:excerpt(task.task_id)});continue}
      const dir=this.taskDirectory(task.task_id,task.workspace_key)
      let brief=await readOptionalText(join(dir,'task.md'))
      if(!brief){try{brief=(await readJson(join(dir,'task.json')) as TaskMeta).task_text??''}catch{}}
      if(found(brief)){hits.push({...base,field:'brief',snippet:excerpt(brief)});continue}
      const raw=await readOptionalText(this.transcriptJsonlPath(task.task_id,task.workspace_key))
      const rows=raw.split(/\r?\n/).flatMap(line=>{try{return transcriptEntryFromJson(JSON.parse(line))}catch{return []}})
      for(let i=rows.length-1;i>=0;i--){
        const row=rows[i]
        if(row.role!=='system'&&found(row.content)){hits.push({...base,field:'transcript',snippet:excerpt(row.content),transcriptIndex:i});break}
      }
    }
    return {hits,truncated:false}
  }

  async setTaskArchived(taskId:string,workspaceKey:string,archived:boolean):Promise<void>{
    await this.updateTaskState(taskId,workspaceKey,state=>{
      if(archived&&!['DONE','CANCELLED'].includes(state.status))throw new Error('Only completed or cancelled tasks can be archived')
      return {...state,archived_at:archived?state.archived_at??utcNow():null}
    })
    await this.appendTaskEvent(taskId,workspaceKey,{type:archived?'task.archived':'task.unarchived',payload:{}})
  }

  async getTaskDetail(taskId: string, workspaceKey: string): Promise<TaskDetail> {
    const state = await this.readTaskState(taskId, workspaceKey)
    const settings = await this.readTaskSettings(taskId, workspaceKey)
    const meta = await this.readTaskMeta(taskId, workspaceKey)
    const events = await this.readEvents(taskId, workspaceKey)
    const transcript=await this.readTranscript(taskId,workspaceKey)
    const eventRev=this.eventCache.revision(this.eventsPath(taskId,workspaceKey))
    const transcriptRev=this.transcriptCache.revision(this.transcriptJsonlPath(taskId,workspaceKey))
    const log_revision=JSON.stringify([eventRev??null,transcriptRev??null])

    return {
      task_id: taskId,
      workspace_key: workspaceKey,
      state,
      settings,
      task_text: meta.task_text ?? '',
      context_text: meta.context_text ?? '',
      transcript,
      events,
      log_revision,
      latest_failure: state.latest_failure ?? state.last_error ?? null
    }
  }

  async getTaskUpdate(taskId:string,workspaceKey:string,cursor?:TaskUpdateCursor):Promise<TaskUpdate>{
    return makeTaskUpdate(await this.getTaskDetail(taskId,workspaceKey),cursor)
  }

  async getEvents(taskId: string, since: number, workspaceKey: string): Promise<{ events: Event[] }> {
    const events = await this.readEvents(taskId, workspaceKey)
    return { events: events.filter((event) => event.seq > since) }
  }

  async createTask(input: CreateTaskInput): Promise<CreateTaskResult> {
    const validation = validateTaskId(input.task_id)
    if (validation.reason) {
      throw new Error(`Invalid task ID: ${validation.reason}`)
    }
    const requestedTaskId = validation.value
    const repoRoot = canonicalRepoRoot(input.repo_root ?? '')
    const workspaceKey = workspaceKeyForRepo(repoRoot || requestedTaskId)
    const taskId = await deduplicateTaskId(requestedTaskId, this.taskDirectory.bind(this), workspaceKey)
    const dir = this.taskDirectory(taskId, workspaceKey)
    const now = utcNow()
    const taskText = taskMarkdownContent(input.task_text ?? '')
    const contextText = contextMarkdownContent(input.context_text ?? '')

    const globalSettings = await this.readGlobalSettings()
    const settings = defaultTaskSettings(globalSettings, input.settings)
    const executionMode: 'immediate' | 'queued' = input.execution_mode ?? 'immediate'
    const state = defaultTaskState(taskId, repoRoot, settings, contextText, now)
    if (executionMode === 'queued') {
      state.status = 'QUEUED'
      state.execution_mode = 'queued'
      state.queue = {
        state: 'waiting',
        enqueued_at: now
      }
    } else {
      state.execution_mode = 'immediate'
    }
    state.event_seq = 1

    await mkdir(join(dir, 'rounds'), { recursive: true })
    await mkdir(join(dir, 'artifacts'), { recursive: true })
    await this.writeWorkspaceMetadata(workspaceKey, repoRoot, now)
    await atomicWriteText(join(dir, 'task.md'), taskText)
    await atomicWriteText(join(dir, 'context.md'), contextText)
    await atomicWriteJson(join(dir, 'settings.json'), settings)
    await atomicWriteJson(join(dir, 'state.json'), state)
    await atomicWriteText(join(dir, 'status'), `${state.status}\n`)
    await atomicAppendText(join(dir, '.buddy.lock'), '')
    const initialEvent: Omit<Event, 'seq' | 'ts'> & Partial<Pick<Event, 'seq' | 'ts'>> = {
      task_id: taskId,
      type: 'task.created',
      payload: {
        task_id: taskId,
        execution_mode: executionMode
      }
    }
    await appendEventLine(join(dir, 'events.jsonl'), {
      ...initialEvent,
      seq: 1,
      ts: now
    } as Event)
    if (executionMode === 'queued') {
      await appendEventLine(join(dir, 'events.jsonl'), {
        seq: 2,
        task_id: taskId,
        type: 'task.queued',
        ts: now,
        payload: {
          workspace_key: workspaceKey,
          task_id: taskId,
          enqueued_at: now
        }
      })
    }

    return { task: taskId, path: dir, workspace_key: workspaceKey }
  }

  async deleteTask(taskId: string, workspaceKey: string): Promise<void> {
    await rm(this.taskDirectory(taskId, workspaceKey), { recursive: true, force: true })
  }

  async updateGlobalSettings(settings: GlobalSettings): Promise<GlobalSettings> {
    const path = createBuddyPaths(this.dataRoot).globalSettings
    const normalized = normalizeGlobalSettings(settings)
    await atomicWriteJson(path, normalized)
    return normalized
  }

  async readGlobalSettings(): Promise<GlobalSettings> {
    const path = createBuddyPaths(this.dataRoot).globalSettings
    const legacyPath = join(this.dataRoot, 'global_settings.json')
    try {
      const parsed = parseGlobalSettings(await readJson(path)) as GlobalSettings
      return normalizeGlobalSettings(parsed)
    } catch (error) {
      if (!isNotFoundError(error)) throw error
    }

    try {
      const parsed = parseGlobalSettings(await readJson(legacyPath)) as GlobalSettings
      return normalizeGlobalSettings(parsed)
    } catch (error) {
      if (isNotFoundError(error)) return normalizeGlobalSettings()
      throw error
    }
  }

  async recordLauncherTest(actor: string, report: unknown): Promise<void> {
    const filePath = join(this.dataRoot, 'diagnostics', `launcher-test-${actor}.json`)
    await atomicWriteJson(filePath, report)
  }

  async readTaskState(taskId: string, workspaceKey: string): Promise<TaskState> {
    return parseTaskState(await readJson(this.statePath(taskId, workspaceKey))) as TaskState
  }

  async readTaskSettings(taskId: string, workspaceKey: string): Promise<TaskSettings> {
    return parseTaskSettings(await readJson(this.settingsPath(taskId, workspaceKey))) as TaskSettings
  }

  async updateTaskState(
    taskId: string,
    workspaceKey: string,
    update: (state: TaskState) => TaskState
  ): Promise<TaskState> {
    return this.serializeTaskWrite(taskId,workspaceKey,async()=>{
      const next = update(await this.readTaskState(taskId, workspaceKey))
      return this.writeTaskState(taskId, workspaceKey, next)
    })
  }

  async appendTaskEvent(
    taskId: string,
    workspaceKey: string,
    event: Omit<Event, 'seq' | 'ts'> & Partial<Pick<Event, 'seq' | 'ts'>>
  ): Promise<Event> {
    return this.serializeTaskWrite(taskId,workspaceKey,async()=>{
      const events = await this.readEvents(taskId, workspaceKey)
      const state = await this.readTaskState(taskId, workspaceKey)
      const next: Event = {
        seq: event.seq ?? Math.max(
          state.event_seq ?? 0,
          events.reduce((max, item) => Math.max(max, item.seq), 0)
        ) + 1,
        task_id: taskId,
        ts: event.ts ?? utcNow(),
        type: event.type,
        actor: event.actor,
        run_id: event.run_id,
        payload: event.payload
      }
      const redacted = redactJsonValue(next)
      await appendEventLine(this.eventsPath(taskId, workspaceKey), redacted)
      await this.writeTaskState(taskId, workspaceKey, {
        ...state,
        event_seq: next.seq
      })
      this.eventBus?.publish({workspace_key:workspaceKey,task_id:taskId,event:redacted})
      return redacted
    })
  }

  async appendTranscript(
    taskId: string,
    workspaceKey: string,
    role: TranscriptEntry['role'],
    content: string,
    meta: Record<string, unknown> = {}
  ): Promise<TranscriptEntry> {
    return this.serializeTaskWrite(taskId,workspaceKey,async()=>{
      const state = await this.readTaskState(taskId, workspaceKey)
      const seq = (state.transcript_seq ?? 0) + 1
      const row = {
        seq,
        ts: utcNow(),
        role,
        content,
        meta
      }
      await atomicAppendText(
        this.transcriptJsonlPath(taskId, workspaceKey),
        `${stringifyPythonJsonLine(row)}\n`
      )
      await this.writeTaskState(taskId, workspaceKey, {
        ...state,
        transcript_seq: seq
      })
      return row
    })
  }

  async enqueueInstruction(
    taskId: string,
    workspaceKey: string,
    content: string,
    attachments?: AttachmentMeta[]
  ): Promise<InstructionQueueItem> {
    const item: InstructionQueueItem = {
      id: `qi_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`,
      content,
      created_at: utcNow(),
      attachments: attachments && attachments.length > 0 ? attachments : undefined
    }
    await this.updateTaskState(taskId, workspaceKey, (state) => ({
      ...state,
      instruction_queue: [...(state.instruction_queue ?? []), item]
    }))
    return item
  }

  async dequeueInstruction(
    taskId: string,
    workspaceKey: string,
    itemId: string
  ): Promise<void> {
    await this.updateTaskState(taskId, workspaceKey, (state) => ({
      ...state,
      instruction_queue: (state.instruction_queue ?? []).filter((item) => item.id !== itemId)
    }))
  }

  async clearInstructionQueue(
    taskId: string,
    workspaceKey: string
  ): Promise<void> {
    await this.updateTaskState(taskId, workspaceKey, (state) => ({
      ...state,
      instruction_queue: []
    }))
  }

  async drainInstructionQueue(
    taskId: string,
    workspaceKey: string
  ): Promise<InstructionQueueItem[]> {
    return this.serializeTaskWrite(taskId,workspaceKey,async()=>{
      const state = await this.readTaskState(taskId, workspaceKey)
      const items = state.instruction_queue ?? []
      if (items.length === 0) return []
      await this.writeTaskState(taskId, workspaceKey, {
        ...state,
        instruction_queue: []
      })
      return items
    })
  }

  taskDirectory(taskId: string, workspaceKey: string): string {
    return taskDir(createBuddyPaths(this.dataRoot), workspaceKey, taskId)
  }

  statePath(taskId: string, workspaceKey: string): string {
    return join(this.taskDirectory(taskId, workspaceKey), 'state.json')
  }

  settingsPath(taskId: string, workspaceKey: string): string {
    return join(this.taskDirectory(taskId, workspaceKey), 'settings.json')
  }

  eventsPath(taskId: string, workspaceKey: string): string {
    return join(this.taskDirectory(taskId, workspaceKey), 'events.jsonl')
  }

  transcriptJsonlPath(taskId: string, workspaceKey: string): string {
    return join(this.taskDirectory(taskId, workspaceKey), 'transcript.jsonl')
  }

  private async codeBuddyHistory(taskId: string, workspaceKey: string, transcript?: TranscriptEntry[]) {
    const session = await this.actorSessionId(taskId, workspaceKey, 'codebuddy')
    const windows: UsageWindow[] = []
    if (session) {
      // Use the whole transcript even for a stage query to reject ambiguous matches.
      for (const entry of transcript ?? await this.readTranscriptJsonl(taskId, workspaceKey)) {
        const meta = entry.meta
        if (entry.role !== 'codebuddy' || typeof meta?.run_id !== 'string' ||
            typeof meta.elapsed_ms !== 'number' || meta.elapsed_ms <= 0) continue
        const end = Date.parse(entry.ts)
        // Buddy timestamps are truncated to seconds, CodeBuddy uses milliseconds.
        if (Number.isFinite(end)) windows.push({ runId: meta.run_id, start: end - meta.elapsed_ms, end: end + 1000 })
      }
    }
    const settings = await this.readTaskSettings(taskId, workspaceKey).catch(() => undefined)
    return readCodeBuddyRounds(session, windows, settings?.launchers?.codebuddy?.env?.CODEBUDDY_CONFIG_DIR)
  }

  async getRoundEvents(taskId: string, runId: string, workspaceKey: string, actor?: string, command?: string,
    includeTimeline = true, history = () => this.codeBuddyHistory(taskId, workspaceKey)): Promise<RoundEventSummary | null> {
    const summary = await this.readRoundEvents(taskId, runId, workspaceKey, actor, command, includeTimeline)
    if (actor !== 'codebuddy' || (summary?.credits != null && summary.tokenAvailability?.input &&
        summary.tokenAvailability.output && summary.tokenAvailability.cache)) return summary

    // Enrich a copy outside the event-file cache: a session file can appear or
    // grow independently. Never add local counters to already reported totals.
    const usage = (await history()).get(runId)?.totals()
    if (!usage) return summary
    const available = summary?.tokenAvailability
    return {
      runId, events: [], ...summary,
      inputTokens: summary && available?.input ? summary.inputTokens : usage.input ?? summary?.inputTokens ?? 0,
      outputTokens: summary && available?.output ? summary.outputTokens : usage.output ?? summary?.outputTokens ?? 0,
      cacheReadTokens: summary && available?.cache ? summary.cacheReadTokens : usage.cache ?? summary?.cacheReadTokens ?? 0,
      tokenAvailability: {
        input: available?.input || usage.input != null,
        output: available?.output || usage.output != null,
        cache: available?.cache || usage.cache != null
      },
      credits: summary?.credits ?? usage.credits,
      ...(usage.model && summary?.modelSource !== 'reported' ? { model: usage.model, modelSource: 'reported' as const } : {})
    }
  }

  private async readRoundEvents(taskId: string, runId: string, workspaceKey: string, actor?: string, command?: string, includeTimeline = true): Promise<RoundEventSummary | null> {
    if(!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,199}$/.test(runId)||runId.includes('..'))throw Error('Invalid run ID')
    const dir = this.taskDirectory(taskId, workspaceKey)
    const eventsPath = join(dir, 'artifacts', `${runId}-events.jsonl`)
    const usageKey=JSON.stringify([eventsPath,actor,command])
    let usageSignature:string|undefined
    if(!includeTimeline){
      try{
        const st=await stat(eventsPath);usageSignature=JSON.stringify([st.ino,st.mtimeMs,st.size])
        const cached=this.roundUsageCache.get(usageKey)
        if(cached?.signature===usageSignature)return cached.summary
      }catch{}
    }
    const raw = await readOptionalText(eventsPath)
    let timeline: LiveReply | undefined
    if(includeTimeline){
      try {
        const stored=await readOptionalText(join(dir,'artifacts',runId+'-timeline.json'))
        const candidate=stored&&stored.length<2*1024*1024?JSON.parse(stored):undefined
        if(candidate&&Array.isArray(candidate.segments)&&Array.isArray(candidate.actions)&&typeof candidate.text==='string') timeline=candidate
      } catch { /* legacy/malformed sidecar falls back to raw events */ }
    }
    if (!raw.trim()&&!timeline) return null
    // Reconstruct older recordings only when the user expands this turn.
    const parser=actor?parserActorForKind(actor,commandKindFor(actor,command??'')):'codex'
    const replay=includeTimeline&&!timeline&&raw.length<16*1024*1024?
      new LiveRun(new BuddyEventBus(),workspaceKey,taskId,runId,actor??'agent',1,new AbortController().signal,false,()=>undefined):undefined

    const events: RoundEventEntry[] = []
    let inputTokens = 0
    let outputTokens = 0
    let cacheReadTokens = 0
    let durationMs: number | undefined
    let costUsd: number | undefined
    let credits: number | undefined
    let model: string | undefined
    const tokenAvailability = { input: false, output: false, cache: false }
    let firstTs: number | undefined
    let lastTs: number | undefined

    for (const event of parseJsonlBuffer(raw)) {
      if(replay)try{replay.line(parser,JSON.stringify(event))}catch{}
      const usageSources = [event.usage, objectValue(event.response)?.usage,
        objectValue(event.result)?.usage, objectValue(event.step_update)?.usage,
        event.type === 'step_finish' ? objectValue(event.part)?.tokens : undefined]
      for (const source of usageSources) {
        const normalized = normalizeTokenUsage(source)
        for (const key of ['input', 'output', 'cache'] as const) {
          if (normalized[key] != null) tokenAvailability[key] = true
        }
      }
      if (event.type === 'acp.result' || event.type === 'acp.usage' || event.type === 'turn.completed') {
        // Final turn counters supersede streamed snapshots; do not add both.
        const usage = normalizeTokenUsage(event.usage)
        if (actor === 'codebuddy' && typeof event.model === 'string') model = event.model
        const credit = objectValue(event.usage)?.credits
        if (actor === 'codebuddy' && typeof credit === 'number' && Number.isFinite(credit) && credit >= 0) credits = credit
        if (usage.input != null) inputTokens = usage.input
        if (usage.output != null) outputTokens = usage.output
        if (usage.cache != null) cacheReadTokens = usage.cache
      }
      // Track timestamps for duration calculation
      const ts = event.timestamp ?? event.ts
      if (typeof ts === 'number') {
        if (firstTs == null || ts < firstTs) firstTs = ts
        if (lastTs == null || ts > lastTs) lastTs = ts
      } else if (typeof ts === 'string') {
        const ms = new Date(ts).getTime()
        if (!Number.isNaN(ms)) {
          if (firstTs == null || ms < firstTs) firstTs = ms
          if (lastTs == null || ms > lastTs) lastTs = ms
        }
      }

      // Claude stream-json format
      if (event.type === 'system' && event.subtype === 'init') {
        model = event.model as string | undefined
      }

      if (event.type === 'assistant' && Array.isArray((event.message as Record<string, unknown>)?.content)) {
        for (const part of (event.message as Record<string, unknown>).content as Record<string, unknown>[]) {
          if (part.type === 'thinking') {
            events.push({ type: 'thinking', thinkingLength: (part.thinking as string)?.length ?? 0 })
          } else if (part.type === 'text') {
            events.push({ type: 'text', text: part.text as string })
          } else if (part.type === 'tool_use') {
            events.push({ type: 'tool_use', toolName: part.name as string, toolInput: part.input as Record<string, unknown> })
          }
        }
      }

      if (event.type === 'user' && Array.isArray((event.message as Record<string, unknown>)?.content)) {
        for (const part of (event.message as Record<string, unknown>).content as Record<string, unknown>[]) {
          if (part.type === 'tool_result') {
            const preview = typeof part.content === 'string'
              ? part.content.slice(0, 200)
              : JSON.stringify(part.content).slice(0, 200)
            events.push({ type: 'tool_result', toolResultPreview: preview, isError: part.is_error as boolean | undefined })
          }
        }
      }

      if (event.type === 'result') {
        if (event.usage) {
          const u = event.usage as Record<string, unknown>
          // Claude uses snake_case while Cursor uses camelCase in its final
          // result event. Keep the cache column aligned with the existing
          // cache-read-only semantics used for Claude, OpenCode, and Kimi.
          inputTokens = (u.input_tokens as number) ?? (u.inputTokens as number) ?? inputTokens
          outputTokens = (u.output_tokens as number) ?? (u.outputTokens as number) ?? outputTokens
          cacheReadTokens = (u.cache_read_input_tokens as number) ?? (u.cacheReadTokens as number) ?? cacheReadTokens
        }
        if (event.duration_ms != null) durationMs = event.duration_ms as number
        if (event.total_cost_usd != null) costUsd = event.total_cost_usd as number
        if (event.model) model = event.model as string
        // Claude's result event has modelUsage with model name as key
        // e.g. modelUsage: { "thudm-glm-5.1": { inputTokens: ..., ... } }
        if (!model && event.modelUsage && typeof event.modelUsage === 'object') {
          const keys = Object.keys(event.modelUsage as Record<string, unknown>)
          if (keys.length > 0) model = keys[0]
        }
      }

      // Antigravity CLI (`agy`) stream-json shape only: top-level key is `event`
      // (init|step_update|result), not `type`. Other actors use `type` and will not
      // hit these branches — keep that invariant if another CLI also emits `event`.
      if (event.event === 'result') {
        const result = objectValue(event.result)
        if (result) {
          const u = objectValue(result.usage)
          if (u) {
            inputTokens = (u.input_tokens as number) ?? inputTokens
            outputTokens = (u.output_tokens as number) ?? outputTokens
            cacheReadTokens = (u.cache_read_tokens as number) ?? cacheReadTokens
          }
          // Do NOT use result.duration_seconds for per-run duration. agy reports
          // conversation lifetime (monotonic across resumes), not this turn —
          // summing it across rounds produced multi-day fake totals in task stats.
          // Wall-clock elapsed_ms from the transcript is the source of truth.
          const response = textValue(result.response)
          if (response) events.push({ type: 'text', text: response })
          const errorText = textValue(result.error)
          if (errorText) events.push({ type: 'text', text: errorText })
        }
      }
      if (event.event === 'step_update') {
        const step = objectValue(event.step_update)
        if (step) {
          const stepType = textValue(step.step_type)
          if (stepType === 'tool') {
            const toolName = textValue(step.tool_name) ?? 'tool'
            const toolInfo = objectValue(step.tool_info)
            const toolInput = objectValue(toolInfo?.parameters) ?? toolInfo
            events.push({ type: 'tool_use', toolName, toolInput: toolInput as Record<string, unknown> | undefined })
            const output = textValue(toolInfo?.output)
            if (output) {
              events.push({
                type: 'tool_result',
                toolResultPreview: output.slice(0, 200),
                isError: undefined
              })
            }
          }
          // Prefer result.response for final text; skip agent_response deltas here
          // to avoid duplicating the same reply in the round event summary.
          const u = objectValue(step.usage)
          if (u) {
            inputTokens = (u.input_tokens as number) ?? inputTokens
            outputTokens = (u.output_tokens as number) ?? outputTokens
            cacheReadTokens = (u.cache_read_tokens as number) ?? cacheReadTokens
          }
        }
      }

      // Codex format: content array with tool_call / text
      if (Array.isArray(event.content)) {
        for (const part of event.content as Record<string, unknown>[]) {
          if (part.type === 'tool_call' && part.name) {
            events.push({ type: 'tool_use', toolName: part.name as string, toolInput: part.input as Record<string, unknown> | undefined })
          } else if (part.type === 'text' && part.text) {
            events.push({ type: 'text', text: part.text as string })
          }
        }
      }
      if (event.type === 'response.completed' && event.response) {
        const resp = event.response as Record<string, unknown>
        if (resp.usage) {
          inputTokens = (resp.usage as Record<string, unknown>).input_tokens as number ?? inputTokens
          outputTokens = (resp.usage as Record<string, unknown>).output_tokens as number ?? outputTokens
          cacheReadTokens = normalizeTokenUsage(resp.usage).cache ?? cacheReadTokens
        }
        if (resp.model) model = resp.model as string
      }

      // Kimi format: role=assistant with content
      if (event.role === 'assistant' && typeof event.content === 'string' && event.content.trim()) {
        events.push({ type: 'text', text: event.content })
      }
      // Kimi tool calls
      if (Array.isArray(event.tool_calls)) {
        for (const tc of event.tool_calls as Record<string, unknown>[]) {
          events.push({ type: 'tool_use', toolName: (tc.function ?? tc.name) as string | undefined, toolInput: tc.arguments as Record<string, unknown> | undefined })
        }
      }
      // Kimi/OpenAI-compatible: usage and model in final response
      if (event.usage && typeof event.usage === 'object') {
        const u = event.usage as Record<string, unknown>
        if (u.input_tokens != null) inputTokens = (u.input_tokens as number) ?? inputTokens
        if (u.prompt_tokens != null) inputTokens = (u.prompt_tokens as number) ?? inputTokens
        if (u.output_tokens != null) outputTokens = (u.output_tokens as number) ?? outputTokens
        if (u.completion_tokens != null) outputTokens = (u.completion_tokens as number) ?? outputTokens
        const cache = normalizeTokenUsage(u).cache
        if (cache != null && !(event.type === 'status' && event.phase === 'step_end')) cacheReadTokens = cache
      }
      if (event.model && typeof event.model === 'string' && !model) {
        model = event.model as string
      }

      // OpenCode format: tool_use events with part.tool, input in part.state.input
      if (event.type === 'tool_use') {
        const part = objectValue(event.part)
        const toolName = (part?.tool ?? 'tool') as string
        // OpenCode stores tool input in part.state.input, not part.input
        const state = objectValue(part?.state)
        const toolInput = (state?.input ?? part?.input) as Record<string, unknown> | undefined
        events.push({ type: 'tool_use', toolName, toolInput })
        // OpenCode tool result is in part.state.output
        if (state?.output) {
          const preview = typeof state.output === 'string'
            ? state.output.slice(0, 200)
            : JSON.stringify(state.output).slice(0, 200)
          const isError = state.status === 'error' || (state.metadata as Record<string, unknown>)?.exit !== 0 && (state.metadata as Record<string, unknown>)?.exit != null
          events.push({ type: 'tool_result', toolResultPreview: preview, isError: isError as boolean | undefined })
        }
      }
      if (event.type === 'text') {
        const part = objectValue(event.part)
        // OpenCode/Kimi nest the text under `part`; dsh carries it top-level.
        const t = (part?.text as string | undefined) ?? textValue(event.text)
        if (t) events.push({ type: 'text', text: t })
      }
      // OpenCode step_finish: tokens in part.tokens, cost in part.cost, model in part.respondedModelID
      if (event.type === 'step_finish') {
        const part = objectValue(event.part)
        const tokens = objectValue(part?.tokens)
        if (tokens) {
          const cacheRead = (objectValue(tokens.cache)?.read as number) ?? 0
          inputTokens += numberValue(tokens.input) ?? 0
          cacheReadTokens += cacheRead
          outputTokens += numberValue(tokens.output) ?? 0
        }
        if (typeof part?.cost === 'number') costUsd = (costUsd ?? 0) + part.cost
        if (part?.respondedModelID) model = part.respondedModelID as string
        else if (part?.requestedModelID) model = part.requestedModelID as string
      }

      // DeepSeek Harness (`dsh headless --json`) projection: committed
      // reasoning/text arrive at step boundaries, tool events carry call ids,
      // and per-step usage is reported on status/step_end.
      if (event.type === 'thinking') {
        const thinking = textValue(event.text)
        if (thinking) events.push({ type: 'thinking', thinkingLength: thinking.length })
      }
      if (event.type === 'tool_call') {
        const toolName = textValue(event.tool) ?? 'tool'
        events.push({ type: 'tool_use', toolName, toolInput: objectValue(event.input) })
      }
      if (event.type === 'tool_result') {
        const result = textValue(event.result)
        events.push({
          type: 'tool_result',
          toolResultPreview: result?.slice(0, 200),
          isError: event.status === 'error'
        })
      }
      if (event.type === 'status' && event.phase === 'step_end') {
        const usage = objectValue(event.usage)
        if (usage) {
          inputTokens += numberValue(usage.inputTokens) ?? 0
          outputTokens += numberValue(usage.outputTokens) ?? 0
          cacheReadTokens += numberValue(usage.cacheReadTokens) ?? 0
        }
      }

      // Generic: item.text
      if (event.item && typeof event.item === 'object' && !Array.isArray(event.item)) {
        const item = event.item as Record<string, unknown>
        const itemText = typeof item.text === 'string' ? item.text : undefined
        if (itemText && (item.type === 'agent_message' || item.type === 'message' || item.type == null)) events.push({ type: 'text', text: itemText })
        else if (itemText && item.type === 'reasoning') events.push({ type: 'thinking', thinkingLength: itemText.length })
      }

      // ACP format
      if (event.type === 'acp.thinking') {
        const len = typeof event.thinking === 'string' ? event.thinking.length : ((event.thinkingLength as number) ?? 0)
        events.push({ type: 'thinking', thinkingLength: len })
      }
      if (event.type === 'acp.tool_use') {
        const name = (event.toolName ?? event.name) as string
        const input = (event.toolInput ?? event.input) as Record<string, unknown> | undefined
        if (name) {
          events.push({ type: 'tool_use', toolName: name, toolInput: input })
        }
      }
      if (event.type === 'acp.tool_result') {
        const preview = (event.toolResultPreview ?? event.preview ?? (typeof event.result === 'string' ? event.result : JSON.stringify(event.result))) as string | undefined
        events.push({ type: 'tool_result', toolResultPreview: preview?.slice(0, 200), isError: event.isError as boolean | undefined })
      }
    }

    // Fallback: compute duration from event timestamps if not provided by actor
    if (durationMs == null && firstTs != null && lastTs != null && lastTs > firstTs) {
      durationMs = lastTs - firstTs
    }

    const reportedModel=Boolean(model)
    // Fallback: detect model from actor session state / config file when not available in streaming output
    if (!model && actor) {
      // If command wasn't provided by caller, try reading it from task settings
      if (!command) {
        try {
          const settings = await this.readTaskSettings(taskId, workspaceKey)
          const launcher = settings.launchers?.[actor]
          if (launcher?.command) command = launcher.command
        } catch {
          // Settings may not exist — that's fine
        }
      }
      // kimi/opencode stdout carries no model — read it from their session state
      const sessionId = await this.actorSessionId(taskId, workspaceKey, actor)
      if (actor === 'kimi' && sessionId) {
        const insight = await readKimiSessionInsight(sessionId)
        if (insight?.model) model = insight.model
      } else if (actor === 'opencode' && sessionId) {
        model = await readOpencodeSessionModel(sessionId)
      }
      if (!model) {
        model = await detectModelFromConfig(actor, command)
      }
    }

    if (!timeline && replay?.current()?.segments?.length) timeline=replay.current()
    const summary:RoundEventSummary={ runId, events, tokenAvailability, inputTokens, outputTokens, cacheReadTokens, durationMs, costUsd, credits, model, ...(model?{modelSource:reportedModel?'reported' as const:'inferred' as const}:{}), ...(timeline?{timeline}:{}), ...(includeTimeline&&raw.trim()?{rawLogPath:eventsPath}:{}) }
    if(!includeTimeline&&usageSignature){
      const compact={...summary,events:[]}
      this.roundUsageCache.delete(usageKey);this.roundUsageCache.set(usageKey,{signature:usageSignature,summary:compact})
      if(this.roundUsageCache.size>2000)this.roundUsageCache.delete(this.roundUsageCache.keys().next().value!)
      return compact
    }
    return summary
  }

  /** Session id an actor used for this task, from persisted task state. */
  private async actorSessionId(taskId: string, workspaceKey: string, actor: string): Promise<string | undefined> {
    try {
      const state = await this.readTaskState(taskId, workspaceKey)
      if (state.actor_sessions?.[actor]) {
        return state.actor_sessions[actor]
      }
      const field = actor === 'kimi' ? 'kimi_session_id'
        : actor === 'dsh' ? 'dsh_session_id'
        : actor === 'opencode' ? 'opencode_session_id'
        : actor === 'claude' ? 'claude_session_id'
        : actor === 'codex' ? 'codex_thread_id'
        : actor === 'cursor' ? 'cursor_session_id'
        : actor === 'agy' ? 'agy_session_id'
        : actor === 'wecode_claude' ? 'wecode_claude_session_id'
        : actor === 'wecode_codex' ? 'wecode_codex_thread_id'
        : actor === 'wecode_opencode' ? 'wecode_opencode_session_id'
        : null
      if (!field) return undefined
      const value = (state as unknown as Record<string, unknown>)[field]
      return typeof value === 'string' && value ? value : undefined
    } catch {
      return undefined
    }
  }

  async getTaskStats(taskId: string, workspaceKey: string, range?:TaskStatsRange): Promise<TaskStats | null> {
    const transcript = await this.readTranscriptJsonl(taskId, workspaceKey)
    if (transcript.length === 0) return null

    // Collect run_ids grouped by actor, and track elapsed_ms per run
    const actorRuns = new Map<string, { runId: string; elapsedMs: number; endTs: number | undefined }[]>()

    for (const entry of transcript) {
      if (entry.role === 'human' || entry.role === 'system') continue
      const meta = entry.meta as Record<string, unknown> | undefined
      const runId = meta?.run_id as string | undefined
      if (!runId) continue
      const round=typeof meta?.round==='number'?meta.round:undefined
      if(range && (round==null||(range.afterRound!=null&&round<=range.afterRound)||(range.throughRound!=null&&round>range.throughRound)))continue
      const elapsedMs = (meta?.elapsed_ms as number) ?? 0
      const parsedTs = Date.parse(entry.ts ?? '')
      const endTs = Number.isNaN(parsedTs) ? undefined : parsedTs
      if (!actorRuns.has(entry.role)) {
        actorRuns.set(entry.role, [])
      }
      actorRuns.get(entry.role)!.push({ runId, elapsedMs, endTs })
    }

    if (actorRuns.size === 0) return null

    const actors: TaskActorStats[] = []
    let history: ReturnType<typeof readCodeBuddyRounds> | undefined
    const getHistory = () => history ??= this.codeBuddyHistory(taskId, workspaceKey, transcript)

    for (const [actor, runs] of actorRuns) {
      let inputTokens = 0
      let outputTokens = 0
      let cacheReadTokens = 0
      let durationMs = 0
      let costUsd: number | undefined
      let costAvailable=true
      let credits: number | undefined
      let creditsAvailable = true
      let model: string | undefined
      let modelSource:TaskActorStats['modelSource']

      const tokenAvailability = { input: true, output: true, cache: true }
      for (const run of runs) {
        durationMs += run.elapsedMs
        const summary = await this.getRoundEvents(taskId, run.runId, workspaceKey, actor, undefined, false, getHistory)
        if (summary?.credits != null) credits = (credits ?? 0) + summary.credits
        else creditsAvailable = false
        for (const key of ['input', 'output', 'cache'] as const) {
          tokenAvailability[key] &&= summary?.tokenAvailability?.[key] ?? false
        }
        if (summary) {
          inputTokens += summary.inputTokens
          outputTokens += summary.outputTokens
          cacheReadTokens += summary.cacheReadTokens
          if (summary.durationMs != null && summary.durationMs > 0) {
            // Prefer actor-reported duration when it looks like a per-run value.
            // Reject session-cumulative figures (e.g. historical agy duration_seconds)
            // that dwarf Buddy's wall-clock elapsed_ms for the same run.
            const reported = summary.durationMs
            const plausible =
              run.elapsedMs <= 0 || reported <= run.elapsedMs * 2 + 5_000
            if (plausible) {
              durationMs = durationMs - run.elapsedMs + reported
            }
          }
          if (summary.costUsd != null && Number.isFinite(summary.costUsd)) {
            costUsd = (costUsd ?? 0) + summary.costUsd
          } else costAvailable=false
          if (summary.model) {model=summary.model;modelSource=summary.modelSource}
        } else costAvailable=false
      }

      // kimi stdout carries no usage events — attribute wire.jsonl usage
      // records to runs by their [endTs - elapsedMs, endTs] time windows.
      if (actor === 'kimi' && inputTokens + outputTokens + cacheReadTokens === 0) {
        const sessionId = await this.actorSessionId(taskId, workspaceKey, actor)
        const insight = sessionId ? await readKimiSessionInsight(sessionId) : undefined
        if (insight) {
          const WINDOW_SLACK_MS = 5_000
          const matchedRuns = new Set<string>()
          for (const record of insight.records) {
            const run = runs.find((r) =>
              r.endTs != null &&
              record.timeMs >= r.endTs - r.elapsedMs - WINDOW_SLACK_MS &&
              record.timeMs <= r.endTs + WINDOW_SLACK_MS
            )
            if (!run) continue
            matchedRuns.add(run.runId)
            inputTokens += record.inputTokens
            outputTokens += record.outputTokens
            cacheReadTokens += record.cacheReadTokens
          }
          tokenAvailability.input = tokenAvailability.output = tokenAvailability.cache = matchedRuns.size === runs.length
          if (!model && insight.model) model = insight.model
        }
      }

      actors.push({
        tokenAvailability,
        costAvailable,
        ...(credits != null ? { credits: Math.round(credits * 100) / 100, creditsAvailable } : {}),
        actor,
        model,
        modelSource,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        durationMs,
        costUsd,
        rounds: runs.length
      })
    }

    const totalInputTokens = actors.reduce((s, a) => s + a.inputTokens, 0)
    const totalOutputTokens = actors.reduce((s, a) => s + a.outputTokens, 0)
    const totalCacheReadTokens = actors.reduce((s, a) => s + a.cacheReadTokens, 0)
    const totalDurationMs = actors.reduce((s, a) => s + a.durationMs, 0)
    const totalRounds = actors.reduce((s, a) => s + a.rounds, 0)
    const codeBuddy = actors.find(a => a.actor === 'codebuddy')
    const hasCost = actors.some(a => a.costUsd != null)
    const totalCostUsd = hasCost ? actors.reduce((s, a) => s + (a.costUsd ?? 0), 0) : undefined

    return {
      actors,
      tokenAvailability: {
        input: actors.every(a => a.tokenAvailability?.input),
        output: actors.every(a => a.tokenAvailability?.output),
        cache: actors.every(a => a.tokenAvailability?.cache)
      },
      totalInputTokens,
      totalOutputTokens,
      totalCacheReadTokens,
      totalDurationMs,
      totalCostUsd,
      ...(codeBuddy?.credits != null ? { totalCredits: codeBuddy.credits, creditsAvailable: codeBuddy.creditsAvailable } : {}),
      costAvailable:actors.every(a=>a.costAvailable===true),
      totalRounds
    }
  }

  private async writeWorkspaceMetadata(workspaceKey: string, repoRoot: string, now: string): Promise<void> {
    await atomicWriteJson(join(createBuddyPaths(this.dataRoot).workspacesDir, workspaceKey, 'workspace.json'), {
      protocol_version: '1',
      workspace_key: workspaceKey,
      default_repo_root: repoRoot,
      updated_at: now
    })
  }

  async updateTaskText(taskId: string, workspaceKey: string, taskText: string): Promise<void> {
    const dir = this.taskDirectory(taskId, workspaceKey)
    await atomicWriteText(join(dir, 'task.md'), taskMarkdownContent(taskText))
  }

  async updateTaskLauncherModel(
    taskId: string,
    workspaceKey: string,
    actor: string,
    model: string
  ): Promise<TaskSettings> {
    const trimmedActor = actor.trim()
    if (!trimmedActor) throw new Error('actor is required')
    const settings = await this.readTaskSettings(taskId, workspaceKey)
    const existing = settings.launchers?.[trimmedActor]
    const launcher: Launcher = existing
      ? { ...existing, env: { ...existing.env } }
      : normalizeLauncher(trimmedActor)
    const trimmedModel = typeof model === 'string' ? model.trim() : ''
    if (trimmedModel) launcher.model = trimmedModel
    else delete launcher.model
    const next: TaskSettings = {
      ...settings,
      launchers: {
        ...settings.launchers,
        [trimmedActor]: launcher
      }
    }
    await atomicWriteJson(this.settingsPath(taskId, workspaceKey), next)
    return next
  }

  private async readTaskMeta(taskId: string, workspaceKey: string): Promise<TaskMeta> {
    const markdown = await this.readMarkdownTaskMeta(taskId, workspaceKey)
    if (markdown) return markdown

    const path = join(this.taskDirectory(taskId, workspaceKey), 'task.json')
    try {
      return await readJson(path) as TaskMeta
    } catch {
      return { task_text: '', context_text: '' }
    }
  }

  private async readMarkdownTaskMeta(taskId: string, workspaceKey: string): Promise<TaskMeta | null> {
    const dir = this.taskDirectory(taskId, workspaceKey)
    const [taskText, contextText] = await Promise.all([
      readOptionalText(join(dir, 'task.md')),
      readOptionalText(join(dir, 'context.md'))
    ])
    if (!taskText && !contextText) return null
    return {
      task_text: taskText,
      context_text: contextText
    }
  }

  private async readEvents(taskId:string,workspaceKey:string):Promise<Event[]>{
    return this.eventCache.read(this.eventsPath(taskId,workspaceKey))
  }

  private async readTranscript(
    taskId: string,
    workspaceKey: string
  ): Promise<TranscriptEntry[]> {
    return this.readTranscriptJsonl(taskId, workspaceKey)
  }

  async readTranscriptJsonl(taskId:string,workspaceKey:string):Promise<TranscriptEntry[]>{
    return this.transcriptCache.read(this.transcriptJsonlPath(taskId,workspaceKey))
  }

  private async writeTaskState(taskId: string, workspaceKey: string, state: TaskState): Promise<TaskState> {
    const current = await readOptionalJson(this.statePath(taskId, workspaceKey)) as Partial<TaskState>
    const next = {
      ...state,
      protocol_version: '1',
      event_seq: Math.max(numberValue(state.event_seq) ?? 0, numberValue(current?.event_seq) ?? 0),
      transcript_seq: Math.max(numberValue(state.transcript_seq) ?? 0, numberValue(current?.transcript_seq) ?? 0),
      updated_at: utcNow()
    } as TaskState
    await atomicWriteJson(this.statePath(taskId, workspaceKey), next)
    await atomicWriteText(join(this.taskDirectory(taskId, workspaceKey), 'status'), `${next.status}\n`)
    return next
  }
}

const TRANSCRIPT_ROLES = new Set<string>(['human', 'system', ...AGENT_RECIPES.map(recipe => recipe.id)])

function transcriptEntryFromJson(value: unknown): TranscriptEntry[] {
  const row = objectValue(value)
  if (!row) return []
  const meta = objectValue(row.meta) ?? {}
  const role = normalizeTranscriptRole(row.role, meta)
  const content = textValue(row.content)
  if (!role || !content) return []
  const entry: TranscriptEntry & { seq?: number } = {
    role,
    content,
    ts: textValue(row.ts) ?? '',
    meta
  }
  const seq = numberValue(row.seq)
  if (seq != null) entry.seq = seq
  return [entry]
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function normalizeTranscriptRole(value: unknown, meta: Record<string, unknown>): TranscriptEntry['role'] | null {
  if (typeof value !== 'string') return null
  const role = value.trim().toLowerCase()
  // Agent identity is an extensible string. Preserve historical runs even if an
  // actor is no longer registered; a run ID distinguishes them from malformed rows.
  const recordedAgent = /^[a-z][a-z0-9_-]{0,127}$/.test(role) && typeof meta.run_id === 'string' && meta.run_id.length > 0
  return TRANSCRIPT_ROLES.has(role) || recordedAgent ? role : null
}

function textValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

async function listDirectoryNames(path: string): Promise<string[]> {
  try {
    const entries = await readdir(path, { withFileTypes: true })
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch {
    return []
  }
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8'))
}

async function readOptionalJson(path: string): Promise<unknown> {
  try {
    return await readJson(path)
  } catch {
    return {}
  }
}

async function readOptionalText(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return ''
  }
}

export async function atomicWriteJson(path: string, value: unknown): Promise<void> {
  await atomicWriteText(path, stringifyJson(value))
}

async function atomicWriteText(path: string, value: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${Date.now()}-${Math.random().toString(16).slice(2)}`
  await writeFile(tmp, value)
  await rename(tmp, path)
}

async function appendEventLine(path: string, event: Event): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${stringifyJsonLine(event)}\n`, { flag: 'a' })
}

async function atomicAppendText(path: string, value: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, value, { flag: 'a' })
}

function defaultTaskSettings(
  globalSettings: GlobalSettings,
  overrides: Record<string, unknown> = {}
): TaskSettings {
  const normalizedGlobal = normalizeGlobalSettings(globalSettings)
  const { launchers: overrideLaunchers, ...restOverrides } = overrides
  const launchers = normalizeLaunchers({
    ...normalizedGlobal.launchers,
    ...coerceLauncherOverrides(overrideLaunchers, normalizedGlobal.launchers)
  })

  return {
    protocol_version: normalizedGlobal.protocol_version ?? '1',
    flow_policy: 'claude_then_codex',
    role_mode: 'claude_implements',
    max_consecutive_failures: normalizedGlobal.max_consecutive_failures,
    launchers,
    seed_claude_session_id: normalizedGlobal.seed_claude_session_id ?? '',
    seed_codex_thread_id: normalizedGlobal.seed_codex_thread_id ?? '',
    seed_cursor_session_id: normalizedGlobal.seed_cursor_session_id ?? '',
    seed_agy_session_id: normalizedGlobal.seed_agy_session_id ?? '',
    seed_opencode_session_id: normalizedGlobal.seed_opencode_session_id ?? '',
    seed_kimi_session_id: normalizedGlobal.seed_kimi_session_id ?? '',
    seed_dsh_session_id: normalizedGlobal.seed_dsh_session_id ?? '',
    seed_wecode_claude_session_id: normalizedGlobal.seed_wecode_claude_session_id ?? '',
    seed_wecode_codex_thread_id: normalizedGlobal.seed_wecode_codex_thread_id ?? '',
    seed_wecode_opencode_session_id: normalizedGlobal.seed_wecode_opencode_session_id ?? '',
    ...restOverrides
  } as TaskSettings
}

function coerceLauncherOverrides(
  value: unknown,
  globalLaunchers?: Record<string, Launcher>
): Record<string, Partial<Launcher>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {}
  }

  const launchers: Record<string, Partial<Launcher>> = {}
  for (const [actor, raw] of Object.entries(value)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const candidate = raw as Partial<Launcher>
    const globalLauncher = globalLaunchers?.[actor]
    const obj: Partial<Launcher> = {
      command: candidate.command,
      env: candidate.env,
      timeout_seconds: candidate.timeout_seconds
    }
    if (typeof candidate.model === 'string' && candidate.model.trim()) {
      obj.model = candidate.model.trim()
    }

    const isNpxOrAcp =
      candidate.command === 'npx' ||
      (typeof candidate.command === 'string' && candidate.command.includes('acp')) ||
      (Array.isArray(candidate.args) && candidate.args.some((a) => a.toLowerCase().includes('acp')))

    if (candidate.protocol) {
      obj.protocol = candidate.protocol
    } else if (globalLauncher?.protocol === 'acp' && (candidate.command === globalLauncher.command || isNpxOrAcp)) {
      obj.protocol = 'acp'
    } else if (isNpxOrAcp) {
      obj.protocol = 'acp'
    }

    if (Array.isArray(candidate.args)) {
      obj.args = candidate.args
    } else if (obj.protocol === 'acp' && globalLauncher?.args && globalLauncher.args.length > 0) {
      obj.args = [...globalLauncher.args]
    }

    launchers[actor] = obj
  }
  return launchers
}

function isNotFoundError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

async function directoryExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

async function deduplicateTaskId(
  baseId: string,
  taskDirOf: (id: string, ws: string) => string,
  workspaceKey: string
): Promise<string> {
  if (!await directoryExists(taskDirOf(baseId, workspaceKey))) return baseId
  for (let i = 2; i <= 999; i++) {
    const candidate = `${baseId}_${i}`
    if (!await directoryExists(taskDirOf(candidate, workspaceKey))) return candidate
  }
  throw new Error(`Cannot deduplicate task ID: ${baseId}`)
}

function defaultTaskState(
  taskId: string,
  repoRoot: string,
  settings: TaskSettings,
  contextText: string,
  now: string
): TaskState {
  const initialActor = settings.implementer_actor
    || (settings.role_mode === 'codex_implements' ? 'codex' : 'claude')
  return {
    protocol_version: '1',
    task_id: taskId,
    repo_root: repoRoot,
    status: 'READY',
    round: 0,
    rounds_in_window: 0,
    next_actor: initialActor,
    claude_session_id: null,
    codex_thread_id: null,
    cursor_session_id: null,
    agy_session_id: null,
    opencode_session_id: null,
    kimi_session_id: null,
    dsh_session_id: null,
    wecode_claude_session_id: null,
    wecode_codex_thread_id: null,
    wecode_opencode_session_id: null,
    actor_sessions: {},
    context_hash: sha256Hex(contextText),
    context_sent: Object.fromEntries(ACTORS.map((actor) => [actor, false])),
    active_run: null,
    instruction_queue: [],
    countdown: null,
    last_error: null,
    latest_failure: null,
    event_seq: 0,
    transcript_seq: 0,
    consecutive_failures: 0,
    created_at: now,
    updated_at: now,
    pending_break: null,
    break_rejected_by: null,
    health_check: null,
    execution_mode: 'immediate'
  }
}

function taskMarkdownContent(value: string): string {
  return `${value.trimEnd()}\n`
}

function contextMarkdownContent(value: string): string {
  const trimmed = value.trimEnd()
  return trimmed ? `${trimmed}\n` : ''
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function utcNow(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
}

function stringifyJson(value: unknown): string {
  return `${JSON.stringify(sortJsonValue(value), null, 2)}\n`
}

function stringifyJsonLine(value: unknown): string {
  return JSON.stringify(sortJsonValue(value))
}

function stringifyPythonJsonLine(value: unknown): string {
  return stringifyPythonJsonValue(sortJsonValue(value))
}

function stringifyPythonJsonValue(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stringifyPythonJsonValue).join(', ')}]`
  }
  if (!value || typeof value !== 'object') {
    return JSON.stringify(value)
  }

  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}: ${stringifyPythonJsonValue(item)}`)
    .join(', ')}}`
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJsonValue)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, item]) => [key, sortJsonValue(item)])
  )
}

import { LiveRun } from './live-reply'
import { reconcileTimeline } from '../../shared/live-reply'
import { redactJsonValue, redactSensitiveText } from './redact'
import { CodeBuddyUsage, readCodeBuddyRounds } from './codebuddy-usage'
import { normalizeTokenUsage } from './token-usage'
import { acquireAgentUse } from './agents/locks'
import { access, appendFile, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  AttachmentMeta,
  CountdownInput,
  Failure,
  GlobalSettings,
  InstructionQueueItem,
  SendMessageInput,
  StartTaskInput,
  TaskSettings,
  TaskStats,
  TranscriptEntry,
  TaskState,
  Launcher
} from '../../shared/types'
import { defaultLauncherFor } from '../../shared/defaults'
import { createLineSplitter, supportsClaudePartials, buildLauncherCommand, commandKindFor, isLauncherConfigError, kindNeedsPty, LauncherTimeoutError, parserActorForKind, runLauncher, runLauncherWithPty, type LauncherCommandKind, type LauncherRunResult } from './launchers'
import { createRunLock, removeRunLock } from './locks'
import { extractActorOutput, parseActorLine, parseActorEvents, parseAcpReply, parseBuddyMessage, parseJsonlBuffer, ParsedActorLine } from './parsers'
import { buildActorPrompt, buildPingPrompt, hashText, nextActor as nextActorForSettings, implementerActor as resolveImplementerActor, actorDisplayName } from './prompts'
import { BuddyStore } from './store'
import { classifyFailure } from './failure-policy'
import { evaluateRunBudget } from './run-budget'
import {planFromActions} from '../../shared/task-progress'
import {captureWorktreeSnapshot} from './worktree-snapshot'
import { TaskServiceManager, type ServiceRun } from './task-services'
import { BuddyEventBus } from './events'
import type { TaskNotifier } from './notifications'
import { AcpClient, AcpStdioTransport, applyAcpSessionModel, defaultAcpArgs, prepareAcpEnvironment, resolveAcpBinary } from './acp'

const ACTOR_STATUS: Record<string, TaskState['status']> = {
  claude: 'RUNNING_CLAUDE',
  codex: 'RUNNING_CODEX',
  cursor: 'RUNNING_CURSOR',
  agy: 'RUNNING_AGY',
  opencode: 'RUNNING_OPENCODE',
  kimi: 'RUNNING_KIMI',
  dsh: 'RUNNING_DSH',
  wecode_claude: 'RUNNING_WECODE_CLAUDE',
  wecode_codex: 'RUNNING_WECODE_CODEX',
  wecode_opencode: 'RUNNING_WECODE_OPENCODE'
}

const PING_TIMEOUT_SECONDS = 120

/** Canonical phrase used in both throw sites and the regex pattern below — keep in sync */
const CONTEXT_EXHAUSTED_PHRASE = 'context window exhausted'

/** Patterns that indicate an actor hit the context window limit */
const CONTEXT_WINDOW_LIMIT_PATTERNS = [
  /context window limit/i,
  /context length exceeded/i,
  /context\.length\.exceeded/i,
  /context[_ .]+length/i,
  /context[_ .]+window/i,
  /context[_ .]+overflow/i,
  /maximum context length/i,
  /max.*context.*length/i,
  /token limit/i,
  /too many tokens/i,
  /exceeds.*token/i,
  /exceeded.*token/i,
  /input.*too long/i,
  /prompt[_ ]too[_ ]long/i,
  /request too large/i,
  /max_tokens/i,
  /context window.*exhausted/i,
  // Chinese error messages from models like GLM, Qwen, DeepSeek
  /对话内容太长/i,
  /超出.*处理能力/i,
  /超出.*上下文/i,
  /超出.*模型.*能力/i,
  /上下文.*超限/i,
  /上下文.*超出/i,
  /内容过长/i,
  /超出.*长度/i
]

/** Bare ACP/LLM prompt stopReason values that mean the input/context overflowed */
const ACP_OVERFLOW_STOP_REASONS = new Set([
  'max_tokens',
  'max_token',
  'context_length',
  'context_length_exceeded',
  'context_window',
  'context_window_exceeded',
  'context_overflow',
  'prompt_too_long'
])

const DEFAULT_MAX_COMPACT_RETRIES = 3

interface RunnerOptions {
  executeLaunchers?: boolean
  events?: BuddyEventBus
  notifier?: TaskNotifier
}
const DEFAULT_MAX_UPGRADE_RETRIES = 3
const UPGRADE_WAIT_MS = 5000

/** Patterns that indicate the child process exited because it is auto-upgrading */
const UPGRADE_PATTERNS = [
  /upgrade.*complete/i,
  /updated.*restart/i,
  /restart.*required/i,
  /new version/i,
  /auto.?update/i,
  /自动更新/i,
  /自动升级/i,
  /升级完成/i,
  /请重启/i,
  /已更新(?:到|至)(?:最新版本|\s*v?\d)/i
]

/** Check if an error/stderr message indicates the child exited for an auto-upgrade */
export function isUpgradeExitError(message: string): boolean {
  return message.split(/\r?\n/).some((line) => {
    // CLI upgrade banners are plain diagnostics. Stream-json records contain
    // prompts, assistant replies and tool output, none of which proves an upgrade.
    if (line.trimStart().startsWith('{')) return false // also ignore truncated NDJSON
    try {
      JSON.parse(line)
      return false
    } catch {
      return UPGRADE_PATTERNS.some((p) => p.test(line))
    }
  })
}

/** native_cursor finished without a usable successful result — never auto-retry. */
export const CURSOR_MISSING_RESULT_CODE = 'CURSOR_MISSING_RESULT' as const

export class CursorMissingResultError extends Error {
  readonly code = CURSOR_MISSING_RESULT_CODE

  constructor(message = 'Cursor actor exited without a successful result event') {
    super(message)
    this.name = 'CursorMissingResultError'
  }
}

export function isCursorMissingResultError(error: unknown): boolean {
  if (error instanceof CursorMissingResultError) return true
  if (!error || typeof error !== 'object') return false
  return (error as { code?: unknown }).code === CURSOR_MISSING_RESULT_CODE
}

/** native_agy finished without a usable SUCCESS result — never auto-retry. */
export const AGY_MISSING_RESULT_CODE = 'AGY_MISSING_RESULT' as const

export class AgyMissingResultError extends Error {
  readonly code = AGY_MISSING_RESULT_CODE

  constructor(message = 'Antigravity actor exited without a successful result event') {
    super(message)
    this.name = 'AgyMissingResultError'
  }
}

export function isAgyMissingResultError(error: unknown): boolean {
  if (error instanceof AgyMissingResultError) return true
  if (!error || typeof error !== 'object') return false
  return (error as { code?: unknown }).code === AGY_MISSING_RESULT_CODE
}

/**
 * The actor streamed raw events (e.g. tool calls) but no assistant text. This
 * is a missing reply, not a context-window or upgrade condition: the diagnostic
 * detail quotes arbitrary tool data, which may happen to contain those phrases.
 */
export const EMPTY_ACTOR_REPLY_CODE = 'EMPTY_ACTOR_REPLY' as const

export class EmptyActorReplyError extends Error {
  readonly code = EMPTY_ACTOR_REPLY_CODE

  constructor(detail?: string) {
    super(detail ? `Actor exited without an assistant reply: ${detail}` : 'Actor exited without an assistant reply')
    this.name = 'EmptyActorReplyError'
  }
}

export function isEmptyActorReplyError(error: unknown): boolean {
  if (error instanceof EmptyActorReplyError) return true
  if (!error || typeof error !== 'object') return false
  return (error as { code?: unknown }).code === EMPTY_ACTOR_REPLY_CODE
}

export function isMissingResultError(error: unknown): boolean {
  return isCursorMissingResultError(error) || isAgyMissingResultError(error) || isEmptyActorReplyError(error)
}

export class BuddyRunner {
  readonly services: TaskServiceManager
  private readonly pendingTasks = new Map<string, Set<Promise<unknown>>>()
  private readonly cancelling = new Set<string>()
  private readonly healthControllers = new Map<string, AbortController>()
  private readonly executeLaunchers: boolean
  private readonly events?: BuddyEventBus
  private readonly streams = new Map<string, LiveRun>()
  // Last interrupted/failed visible reply per task; not written to transcript or
  // fed into the next agent's context. Bounded to avoid long-session memory growth.
  private readonly unfinished = new Map<string, { run: string; reply: NonNullable<ReturnType<LiveRun['current']>> }>()

  getLiveReply(workspace: string, task: string, run: string) {
    const active = this.streams.get(JSON.stringify([workspace, task, run]))?.current()
    const previous = this.unfinished.get(JSON.stringify([workspace, task]))
    return active ?? (previous?.run === run ? previous.reply : undefined)
  }

  private openStream(workspace: string, task: string, run: string, actor: string, signal: AbortSignal, incremental: boolean) {
    if (!this.events || signal.aborted) return
    const key = JSON.stringify([workspace, task, run])
    this.unfinished.delete(JSON.stringify([workspace, task]))
    const attempt = (this.streams.get(key)?.current()?.attempt ?? 0) + 1
    const stream = new LiveRun(this.events, workspace, task, run, actor, attempt, signal, incremental)
    this.streams.set(key, stream)
    return stream
  }

  private readonly notifier?: TaskNotifier
  /** In-memory abort handles for live runs; keyed by workspace+task (not runId alone). */
  private readonly runControllers = new Map<string, {
    runId: string
    controller: AbortController
  }>()
  /** Optional callback invoked after a task reaches a terminal-ish state (DONE/PAUSED/FAILED). */
  onTaskTerminal?: (workspaceKey: string) => void

  constructor(
    private readonly store: BuddyStore,
    options: RunnerOptions = {}
  ) {
    this.services = new TaskServiceManager(store)
    this.executeLaunchers = options.executeLaunchers ?? true
    this.events = options.events
    this.notifier = options.notifier
  }

  private runControllerKey(workspaceKey: string, taskId: string): string {
    return `${workspaceKey}::${taskId}`
  }

  private registerRunController(
    workspaceKey: string,
    taskId: string,
    runId: string,
    controller: AbortController
  ): void {
    this.runControllers.set(this.runControllerKey(workspaceKey, taskId), { runId, controller })
    this.events?.publish({ workspace_key: workspaceKey, task_id: taskId,
      event: { seq: 0, type: 'run.active', run_id: runId, ts: new Date().toISOString(), payload: {} } })
  }

  private clearRunController(workspaceKey: string, taskId: string, runId: string): void {
    const key = this.runControllerKey(workspaceKey, taskId)
    const entry = this.runControllers.get(key)
    if (entry?.runId === runId) {
      this.runControllers.delete(key)
    }
  }

  private abortRunController(workspaceKey: string, taskId: string, runId: string): void {
    const entry = this.runControllers.get(this.runControllerKey(workspaceKey, taskId))
    if (entry?.runId === runId) {
      entry.controller.abort()
    }
  }

  async startTask(taskId: string, input: StartTaskInput): Promise<{ run_id: string }> {
    const key = this.runControllerKey(input.workspace_key ?? '', taskId)
    if (this.cancelling.has(key)) throw new Error('Task cancellation is in progress')
    const releaseAgentUse = await acquireAgentUse()
    const promise = this.startTaskInner(taskId, input)
    const pending = this.pendingTasks.get(key) ?? new Set<Promise<unknown>>()
    pending.add(promise); this.pendingTasks.set(key, pending)
    try { return await promise } finally {
      releaseAgentUse()
      pending.delete(promise)
      if (!pending.size) this.pendingTasks.delete(key)
    }
  }

  private async startTaskInner(taskId: string, input: StartTaskInput): Promise<{ run_id: string }> {
    if (!input.workspace_key) throw new Error('workspace_key is required')
    const workspaceKey = input.workspace_key
    const detail = await this.store.getTaskDetail(taskId, workspaceKey)

    if(detail.state.archived_at)throw new Error('Unarchive the task before starting it')
    if (detail.state.status === 'CANCELLED') throw new Error('Task has been cancelled')
    // Health check: on first start (round 0, no sessions, no prior health check), ping both actors.
    // Skip when an explicit actor is requested (caller knows what they want) or in test mode.
    // Also re-run when the previous attempt failed connectivity (FAILED + health_check) so the
    // user can retry connectivity directly without resuming an actor run.
    if (this.executeLaunchers && !input.actor && needsHealthCheck(detail.state, detail.settings)) {
      const implementer = resolveImplementerActor(detail.settings)
      const reviewer = nextActorForSettings(implementer, detail.settings)
      // Clear the stale failed health_check result so the retry can re-trigger.
      await this.store.updateTaskState(taskId, workspaceKey, (state) => {
        if (!canStartFrom(state.status) || !needsHealthCheck(state,detail.settings)) throw new Error('Connectivity check already started')
        return {...state,status:'PINGING',health_check:null,retry_schedule:null,latest_failure:null,last_error:null}
      })
      const key = this.runControllerKey(workspaceKey, taskId)
      const controller = new AbortController()
      this.healthControllers.set(key, controller)
      if (this.cancelling.has(key)) controller.abort()
      try {
        const healthRunId = await this.runHealthCheck(taskId, workspaceKey, implementer, reviewer, controller.signal)
        return { run_id: healthRunId }
      } finally { this.healthControllers.delete(key) }
    }

    const globalSettings = await this.store.readGlobalSettings()
    const actor = input.actor
      ?? (detail.state.status === 'FAILED' ? (detail.state.latest_failure?.actor ?? detail.state.last_error?.actor) : undefined)
      ?? detail.state.next_actor
      ?? 'claude'
    const status = ACTOR_STATUS[actor] ?? (detail.settings.launchers?.[actor] ? 'RUNNING_AGENT' : undefined)
    if (!status) throw new Error(`Unsupported actor: ${actor}`)
    if (!canStartFrom(detail.state.status)) {
      throw new Error(`Cannot start task from ${detail.state.status}`)
    }
    const maxRounds = detail.settings.run_budget?.max_rounds ?? globalSettings.max_rounds ?? 9999
    const roundsInWindow = detail.state.rounds_in_window ?? 0
    const exhausted=maxRounds>0&&roundsInWindow>=maxRounds
    if(detail.state.status==='PAUSED' && (exhausted||detail.state.pause_reason)){
      // A deliberate Continue starts a fresh bounded window; no reset on
      // automatic actor handoff, failure retry, or app restart.
      await this.store.updateTaskState(taskId,workspaceKey,state=>({...state,
        budget_start_round:state.round,rounds_in_window:0,pause_reason:null}))
      await this.store.appendTaskEvent(taskId,workspaceKey,{
        type:'round_window.reset',payload:{previous_rounds_in_window:roundsInWindow,max_rounds:maxRounds}
      })
    }else if(exhausted){
      await this.store.updateTaskState(taskId,workspaceKey,state=>({...state,status:'PAUSED',pause_reason:'budget_rounds',active_run:null,countdown:null}))
      await this.store.appendTaskEvent(taskId,workspaceKey,{type:'round_window.paused',payload:{max_rounds:maxRounds,rounds_in_window:roundsInWindow}})
      throw new Error(`本次自动推进已达到自动轮次上限。点击“继续”可以再推进 ${maxRounds} 轮。`)
    }

    const runId = `run_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`
    const startedAt = new Date().toISOString()
    const sessionIdBefore = sessionIdForActor(actor, detail.state, detail.settings)

    await this.store.updateTaskState(taskId, workspaceKey, (state) => {
      if (state.archived_at || !canStartFrom(state.status)) {
        throw new Error(`Cannot start task from ${state.archived_at?'archived':state.status}`)
      }
      return {
        ...state,
        status,
        active_run: {
          run_id: runId,
          actor,
          started_at: startedAt,
          status: 'running',
          session_id_before: sessionIdBefore ?? null,
          session_id_after: null,
          ...(detail.state.latest_failure?.ts ? {retry_of: detail.state.latest_failure.run_id ?? detail.state.latest_failure.ts} : {})
        },
        countdown: null,
        retry_schedule: null,
        latest_failure: null,
        last_error: null,
        updated_at: startedAt
      }
    })
    await this.store.appendTaskEvent(taskId, workspaceKey, {
      type: 'actor.started',
      actor,
      run_id: runId,
      payload: { run_id: runId, mode: sessionIdBefore ? 'resume' : 'start' }
    })

    if (!this.executeLaunchers) {
      return { run_id: runId }
    }

    const controller = new AbortController()
    this.registerRunController(workspaceKey, taskId, runId, controller)
    if (this.cancelling.has(this.runControllerKey(workspaceKey, taskId))) controller.abort()
    try {
      await this.executeActor(taskId, workspaceKey, actor, runId, input.message ?? '', controller.signal)
    } finally {
      const streamKey = JSON.stringify([workspaceKey, taskId, runId])
      const partial = this.streams.get(streamKey)?.current()
      // Successful completion already deleted the stream after transcript append.
      if (partial?.text) {
        const key = JSON.stringify([workspaceKey, taskId])
        this.unfinished.set(key, { run: runId, reply: partial })
        if (this.unfinished.size > 24) this.unfinished.delete(this.unfinished.keys().next().value!)
      }
      this.streams.delete(streamKey)
      this.clearRunController(workspaceKey, taskId, runId)
      this.events?.publish({ workspace_key: workspaceKey, task_id: taskId,
        event: { seq: 0, type: 'run.settled', run_id: runId, ts: new Date().toISOString(), payload: {} } })
    }
    return { run_id: runId }
  }

  async sendMessage(taskId: string, input: SendMessageInput): Promise<void> {
    if (!input.workspace_key) throw new Error('workspace_key is required')
    if((await this.store.readTaskState(taskId,input.workspace_key)).archived_at)throw Error('Unarchive the task before sending a message')
    const message = input.message ?? ''
    if (!message.trim()) throw new Error('message is required')
    const meta: Record<string, unknown> = { source: 'run_once' }
    if (input.attachmentMeta && input.attachmentMeta.length > 0) {
      meta.attachments = input.attachmentMeta
    }
    await this.store.appendTranscript(
      taskId,
      input.workspace_key,
      'human',
      message,
      meta
    )
    await this.store.appendTaskEvent(taskId, input.workspace_key, {
      type: 'human.message',
      actor: input.actor,
      payload: { content: message }
    })
    await this.startTask(taskId, {
      workspace_key: input.workspace_key,
      actor: input.actor,
      message
    })
  }

  async pauseCountdown(taskId: string, input: CountdownInput): Promise<void> {
    if (!input.workspace_key) throw new Error('workspace_key is required')
    const detail = await this.store.getTaskDetail(taskId, input.workspace_key)
    if (detail.state.status !== 'COUNTDOWN') return
    const actor = input.next_actor ?? detail.state.next_actor ?? detail.state.countdown?.default_next_actor ?? 'claude'
    await this.store.updateTaskState(taskId, input.workspace_key, (state) => {
      const countdown = state.countdown ?? { status: 'running' as const, remaining: 0, default_next_actor: actor }
      return {
        ...state,
        status: 'READY',
        next_actor: actor,
        countdown: { ...countdown, status: 'paused' },
        updated_at: new Date().toISOString()
      }
    })
    await this.store.appendTaskEvent(taskId, input.workspace_key, {
      type: 'countdown.paused',
      payload: { next_actor: actor }
    })
  }

  async skipCountdown(taskId: string, input: CountdownInput): Promise<{ run_id: string }> {
    if (!input.workspace_key) throw new Error('workspace_key is required')
    const detail = await this.store.getTaskDetail(taskId, input.workspace_key)
    if (detail.state.status !== 'COUNTDOWN') throw new Error(`当前任务不在倒计时中：${taskId}`)
    const actor = input.next_actor ?? detail.state.next_actor ?? detail.state.countdown?.default_next_actor
    if (!actor) throw new Error('next actor is required')
    await this.store.updateTaskState(taskId, input.workspace_key, (state) => ({
      ...state,
      status: 'READY',
      next_actor: actor,
      countdown: state.countdown ? { ...state.countdown, status: 'skipped' } : undefined,
      updated_at: new Date().toISOString()
    }))
    await this.store.appendTaskEvent(taskId, input.workspace_key, {
      type: 'countdown.skipped',
      payload: { next_actor: actor }
    })
    return this.startTask(taskId, { workspace_key: input.workspace_key, actor })
  }

  async interrupt(taskId: string, workspaceKey: string): Promise<void> {
    const state = await this.store.readTaskState(taskId, workspaceKey)
    if (state.status === 'DONE' || state.status === 'CANCELLED') return
    await this.pauseAndAbortRun(taskId, workspaceKey, {})
  }

  async cleanupServices(taskId: string, workspaceKey: string): Promise<boolean> {
    await this.store.updateTaskState(taskId, workspaceKey, state => ({ ...state, service_cleanup_pending: true }))
    const failures = await this.services.cleanupTask(taskId, workspaceKey).catch(error => [String(error)])
    await this.store.updateTaskState(taskId, workspaceKey, state => ({ ...state, service_cleanup_pending: failures.length > 0 }))
    if (failures.length) {
      await this.store.appendTaskEvent(taskId, workspaceKey, { type: 'service.cleanup_failed', payload: { errors: failures } })
      await this.store.appendTranscript(taskId, workspaceKey, 'system', `后台服务清理未完成，已暂停，保留记录供重试：${failures.join('; ')}`, { kind: 'service_cleanup_failed' })
      return false
    }
    await this.store.appendTaskEvent(taskId, workspaceKey, { type: 'service.cleanup_completed', payload: { retained: 'external_or_explicitly_kept' } })
    return true
  }

  async cancelTask(taskId: string, workspaceKey: string): Promise<void> {
    const key = this.runControllerKey(workspaceKey, taskId)
    if (this.cancelling.has(key)) throw new Error('Task cancellation is already in progress')
    this.cancelling.add(key)
    try {
      await this.pauseAndAbortRun(taskId, workspaceKey, { reason: 'task_cancelled' })
      // Do not delete task files or release its queue slot until live actor writes settle.
      await Promise.allSettled([...(this.pendingTasks.get(key) ?? [])])
      const cleaned = await this.cleanupServices(taskId, workspaceKey)
      await this.store.updateTaskState(taskId, workspaceKey, state => ({
        ...state, status: cleaned ? 'CANCELLED' : 'PAUSED', active_run: null,
        countdown: null, pending_break: null, health_check: null, instruction_queue: [], retry_schedule: null,
        updated_at: new Date().toISOString()
      }))
      if (!cleaned) throw new Error('Task services could not be cleaned up; task records were preserved')
      this.unfinished.delete(JSON.stringify([workspaceKey, taskId]))
      await this.store.appendTaskEvent(taskId, workspaceKey, { type: 'task.cancelled', payload: {} })
      this.onTaskTerminal?.(workspaceKey)
    } finally { this.cancelling.delete(key) }
  }

  async interruptAndInsert(taskId: string, workspaceKey: string, queueItemId: string): Promise<void> {
    // Remove the instruction from the queue first
    const state = await this.store.readTaskState(taskId, workspaceKey)
    const item = (state.instruction_queue ?? []).find((i) => i.id === queueItemId)
    if (!item) throw new Error('Instruction not found in queue')
    await this.store.dequeueInstruction(taskId, workspaceKey, queueItemId)
    await this.pauseAndAbortRun(taskId, workspaceKey, {
      reason: 'interrupt_and_insert',
      instruction_id: queueItemId
    })
    // Send the instruction as a human message and start the next actor
    await this.sendMessage(taskId, {
      workspace_key: workspaceKey,
      message: item.content,
      attachmentMeta: item.attachments
    })
  }

  /**
   * Persist PAUSED + clear active_run, emit actor.interrupted, then abort the matching in-memory controller.
   * Order matters: state must be paused before SIGTERM callbacks can race markFailed/completeActor.
   */
  private async pauseAndAbortRun(
    taskId: string,
    workspaceKey: string,
    payload: Record<string, unknown>
  ): Promise<void> {
    const state = await this.store.readTaskState(taskId, workspaceKey)
    const runId = state.active_run?.run_id ?? null
    await this.store.updateTaskState(taskId, workspaceKey, (current) => ({
      ...current,
      status: 'PAUSED',
      active_run: null,
      updated_at: new Date().toISOString()
    }))
    await this.store.appendTaskEvent(taskId, workspaceKey, {
      type: 'actor.interrupted',
      payload: { ...payload, run_id: runId }
    })
    if (runId) {
      this.abortRunController(workspaceKey, taskId, runId)
    }
    this.healthControllers.get(this.runControllerKey(workspaceKey, taskId))?.abort()
  }

  async enqueueInstruction(taskId: string, workspaceKey: string, content: string, attachments?: AttachmentMeta[]): Promise<InstructionQueueItem> {
    return this.store.enqueueInstruction(taskId, workspaceKey, content, attachments)
  }

  async dequeueInstruction(taskId: string, workspaceKey: string, itemId: string): Promise<void> {
    return this.store.dequeueInstruction(taskId, workspaceKey, itemId)
  }

  async clearInstructionQueue(taskId: string, workspaceKey: string): Promise<void> {
    return this.store.clearInstructionQueue(taskId, workspaceKey)
  }

  /**
   * Run an actor command, using PTY when required (e.g. opencode needs a TTY).
   * Centralizes the runLauncher vs runLauncherWithPty decision.
   */
  private async runActorCommand(
    command: { command: string; args: string[]; env?: Record<string, string>; kind: LauncherCommandKind; stdinText?: string },
    cwd: string,
    env: Record<string, string>,
    timeoutMs: number,
    actor: string,
    workspaceKey: string,
    taskId: string,
    runId: string,
    outputLines: string[],
    stderrLines: string[],
    signal?: AbortSignal,
    live?: LiveRun
  ): Promise<LauncherRunResult> {
    const parser = parserActorForKind(actor, command.kind)
    let checkpointWritten = false
    let checkpoint = Promise.resolve()
    const onLine = (line: string) => {
      outputLines.push(line)
      if (!checkpointWritten && runId.startsWith('run_')) {
        try {
          const parsed = parseActorLine(parser,line)
          const sid = parsed.threadId ?? parsed.sessionId
          if (sid) {
            checkpointWritten = true
            checkpoint = this.recordSessionCheckpoint(taskId,workspaceKey,runId,actor,sid).catch(()=>{})
          }
        } catch { /* a progress line is not a checkpoint */ }
      }
      // Malformed progress must not terminate a process or change the final reply.
      try { live?.line(parser, line) } catch { /* unsupported event */ }
    }
    const options = { command: command.command, args: command.args, cwd,
      env: { ...env, ...(command.env ?? {}) }, timeoutMs, signal }
    try {
      if (kindNeedsPty(command.kind)) {
        const splitter = createLineSplitter(onLine)
        try { return await runLauncherWithPty({ ...options, onData: splitter.push }) }
        finally { splitter.flush() }
      }
      return await runLauncher({ ...options, stdinText: command.stdinText,
        onStdout: onLine, onStderr: line => stderrLines.push(line) })
    } finally { await checkpoint }
  }

  private async recordSessionCheckpoint(taskId:string,workspaceKey:string,runId:string,actor:string,sessionId:string):Promise<void> {
    await this.store.updateTaskState(taskId,workspaceKey,state=>{
      if(state.active_run?.run_id!==runId || state.active_run.actor!==actor) return state
      return {...state,actor_sessions:{...state.actor_sessions,[actor]:sessionId},
        active_run:{...state.active_run,session_id_after:sessionId}}
    })
  }

  private async executePing(
    taskId: string,
    workspaceKey: string,
    actor: string,
    signal?: AbortSignal
  ): Promise<{ success: boolean; sessionId?: string; threadId?: string; error?: string }> {
    const globalSettings = await this.store.readGlobalSettings()
    const maxUpgradeRetries = globalSettings.max_upgrade_retries ?? DEFAULT_MAX_UPGRADE_RETRIES

    let upgradeRetries = 0
    // wecode/claude and similar CLIs may exit on first launch to auto-upgrade themselves,
    // then expect to be relaunched. A connectivity ping that hits this used to fail the
    // health check outright, forcing a manual retry. Mirror executeActorInner: detect the
    // upgrade exit (across stderr+stdout, since wecode prints upgrade progress to stdout
    // and the failure reason to stderr), wait for it to settle, and retry the ping.
    for (;;) {
      if (signal?.aborted) return { success: false, error: 'Health check cancelled' }
      const attempt = await this.executePingAttempt(taskId, workspaceKey, actor, signal)
      if (signal?.aborted) return { success: false, error: 'Health check cancelled' }
      if (attempt.success) return attempt

      const combined = `${attempt.stderr ?? ''}\n${attempt.stdout ?? ''}`.trim()
      if (!attempt.timedOut && upgradeRetries < maxUpgradeRetries && isUpgradeExitError(combined)) {
        upgradeRetries++
        await this.store.appendTaskEvent(taskId, workspaceKey, {
          type: 'health_check.actor_upgrade_retry',
          actor,
          payload: { retry_attempt: upgradeRetries, max_retries: maxUpgradeRetries, error: (attempt.error ?? '').slice(0, 500) }
        })
        await this.store.appendTranscript(
          taskId,
          workspaceKey,
          'system',
          `${actorDisplayName(actor)} 连通性检查检测到自动升级，等待升级完成后重试 (${upgradeRetries}/${maxUpgradeRetries})...`,
          { kind: 'health_check_upgrade_retry', retry_attempt: upgradeRetries, actor }
        )
        await new Promise((resolve) => setTimeout(resolve, UPGRADE_WAIT_MS))
        continue
      }
      return { success: false, error: attempt.error, sessionId: attempt.sessionId, threadId: attempt.threadId }
    }
  }

  private resolveEffectiveLauncher(
    actor: string,
    taskLaunchers?: Record<string, Launcher>,
    globalLaunchers?: Record<string, Launcher>
  ): Launcher {
    const fromTask = taskLaunchers?.[actor]
    const fromGlobal = globalLaunchers?.[actor]
    const fallback = defaultLauncherFor(actor)
    const base: Launcher = fromTask ?? fromGlobal ?? fallback
    const isNpxOrAcp =
      base.command === 'npx' ||
      (typeof base.command === 'string' && base.command.includes('acp')) ||
      (Array.isArray(base.args) && base.args.some((a) => a.toLowerCase().includes('acp')))

    const protocol =
      base.protocol ??
      (fromGlobal?.protocol === 'acp' && (base.command === fromGlobal.command || isNpxOrAcp)
        ? 'acp'
        : isNpxOrAcp
          ? 'acp'
          : undefined)

    const args =
      base.args && base.args.length > 0
        ? [...base.args]
        : protocol === 'acp' && fromGlobal?.args && fromGlobal.args.length > 0
          ? [...fromGlobal.args]
          : undefined

    return {
      command: base.command,
      env: { ...(base.env ?? {}) },
      timeout_seconds: base.timeout_seconds ?? fallback.timeout_seconds,
      ...(protocol ? { protocol } : {}),
      ...(args ? { args } : {}),
      ...(base.model ? { model: base.model } : {})
    }
  }

  private async executePingAttempt(
    taskId: string,
    workspaceKey: string,
    actor: string,
    signal?: AbortSignal
  ): Promise<{ success: boolean; sessionId?: string; threadId?: string; error?: string; stderr?: string; stdout?: string; timedOut?: boolean }> {
    const detail = await this.store.getTaskDetail(taskId, workspaceKey)
    const globalSettings = await this.store.readGlobalSettings()
    const launcher = this.resolveEffectiveLauncher(actor, detail.settings.launchers, globalSettings.launchers)

    if (launcher.protocol === 'acp') {
      const cwd = await existingCwd(detail.state.repo_root)
      const baseArgs = Array.isArray(launcher.args) ? launcher.args : defaultAcpArgs(launcher.command, actor)
      const resolved = resolveAcpBinary(launcher.command, baseArgs)
      const acpEnv = await prepareAcpEnvironment(actor, launcher.env, this.store.dataRoot)
      const transport = new AcpStdioTransport({
        command: resolved.command,
        args: resolved.args,
        cwd,
        env: acpEnv
      })
      try {
        transport.start()
        const client = new AcpClient(transport, { timeoutMs: launcher.timeout_seconds * 1000 })
        await client.initialize()
        await client.close()
        return { success: true }
      } catch (err) {
        await transport.close().catch(() => {})
        return { success: false, error: err instanceof Error ? err.message : String(err) }
      }
    }

    const taskDirectory = this.store.taskDirectory(taskId, workspaceKey)
    const artifactsDir = join(taskDirectory, 'artifacts')
    await mkdir(artifactsDir, { recursive: true })

    const runId = `ping_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`
    const prompt = buildPingPrompt(actor)
    const promptFile = join(artifactsDir, `${runId}-prompt.md`)
    const outputFile = join(artifactsDir, `${runId}-output.md`)
    const eventFile = join(artifactsDir, `${runId}-events.jsonl`)
    await writeFile(promptFile, prompt)

    const cwd = await existingCwd(detail.state.repo_root)
    const commandKind = commandKindFor(actor, launcher.command)
    const command = buildLauncherCommand({
      actor,
      command: launcher.command,
      args: (launcher as import('../../shared/types').Launcher).args,
        model: (launcher as import('../../shared/types').Launcher).model,
      mode: 'start',
      promptFile,
      promptText: prompt,
      eventFile,
      outputFile,
      repoRoot: cwd,
      taskDir: taskDirectory,
      runId,
      timeoutSeconds: launcher.timeout_seconds
    })

    const outputLines: string[] = []
    const stderrLines: string[] = []

    try {
      const result = await this.runActorCommand(
        command, cwd, launcher.env, PING_TIMEOUT_SECONDS * 1000,
        actor, workspaceKey, taskId, runId,
        outputLines, stderrLines, signal
      )

      const stdoutText = outputLines.join('\n')
      const rawEvents = await collectRawEvents(eventFile, stdoutText, command.kind)
      const outputText = await collectOutputText(actor, command.kind, outputFile, stdoutText)
      const parsedLines = parseActorEvents(parserActorForKind(actor, command.kind), rawEvents)
      const stderrText = stderrLines.join('\n').trim()

      if (result.timedOut) {
        return { success: false, timedOut: true, error: new LauncherTimeoutError(PING_TIMEOUT_SECONDS * 1000).message, stderr: stderrText, stdout: stdoutText }
      }

      if (result.exitCode !== 0) {
        const error = stderrText || outputText.trim() || exitErrorMessage(result.exitCode, result.signal)
        return { success: false, error: error.slice(0, 300), stderr: stderrText, stdout: stdoutText }
      }

      // Verify the actor responded with a valid buddy message
      const message = parseBuddyMessage(outputText)
      const hasContent = message.kind === 'message'
        ? message.text.trim().length > 0
        : message.content.trim().length > 0
      if (!hasContent) {
        return { success: false, error: 'Actor responded with empty content', stderr: stderrText, stdout: stdoutText }
      }

      const sessionId = lastValue(parsedLines.map((line) => line.sessionId))
      const threadId = lastValue(parsedLines.map((line) => line.threadId))
      return { success: true, sessionId, threadId }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const stderrText = stderrLines.join('\n').trim()
      const isOnlyWarning = stderrText && isCliWarningOnly(stderrText)
      return {
        success: false,
        error: (message || (!isOnlyWarning ? stderrText : 'Actor exited without producing any output')).slice(0, 300),
        stderr: stderrText,
        stdout: outputLines.join('\n')
      }
    }
  }

  private async runHealthCheck(
    taskId: string,
    workspaceKey: string,
    implementer: string,
    reviewer: string,
    signal?: AbortSignal
  ): Promise<string> {
    const actors = [implementer, reviewer]
    const actorResults: Record<string, 'pending' | 'running' | 'passed' | 'failed'> = {}
    for (const a of actors) actorResults[a] = 'pending'

    const now = new Date().toISOString()
    await this.store.updateTaskState(taskId, workspaceKey, (state) => ({
      ...state,
      status: 'PINGING' as const,
      health_check: { actors: actorResults },
      updated_at: now
    }))
    await this.store.appendTaskEvent(taskId, workspaceKey, {
      type: 'health_check.started',
      payload: { actors }
    })
    await this.store.appendTranscript(
      taskId,
      workspaceKey,
      'system',
      'health_check.started',
      { kind: 'health_check', actors }
    )

    const runningResults = { ...actorResults }
    for (const a of actors) runningResults[a] = 'running'
    await this.store.updateTaskState(taskId, workspaceKey, (state) => ({
      ...state,
      health_check: { actors: runningResults },
      updated_at: new Date().toISOString()
    }))

    const pingResults = await Promise.allSettled(
      actors.map((actor) => this.executePing(taskId, workspaceKey, actor, signal))
    )
    if (signal?.aborted) return `ping_cancelled_${Date.now()}`

    let allPassed = true
    let failedActor: string | undefined
    let failedReason: string | undefined
    const finalResults = { ...runningResults }
    const sessionUpdates: Partial<TaskState> = {}

    for (let i = 0; i < actors.length; i++) {
      const actor = actors[i]
      const settled = pingResults[i]
      if (settled.status === 'fulfilled' && settled.value.success) {
        finalResults[actor] = 'passed'
        const sid = settled.value.sessionId
        const tid = settled.value.threadId
        if (actor === 'claude' && sid) sessionUpdates.claude_session_id = sid
        if (actor === 'codex' && (tid ?? sid)) sessionUpdates.codex_thread_id = tid ?? sid
        if (actor === 'cursor' && sid) sessionUpdates.cursor_session_id = sid
        if (actor === 'agy' && sid) sessionUpdates.agy_session_id = sid
        if (actor === 'opencode' && sid) sessionUpdates.opencode_session_id = sid
        if (actor === 'kimi' && sid) sessionUpdates.kimi_session_id = sid
        if (actor === 'dsh' && sid) sessionUpdates.dsh_session_id = sid
        if (actor === 'wecode_claude' && sid) sessionUpdates.wecode_claude_session_id = sid
        if (actor === 'wecode_codex' && (tid ?? sid)) sessionUpdates.wecode_codex_thread_id = tid ?? sid
        if (actor === 'wecode_opencode' && sid) sessionUpdates.wecode_opencode_session_id = sid
        const displayId = (actor === 'codex' || actor === 'wecode_codex') ? (tid ?? sid) : sid
        if (displayId) {
          sessionUpdates.actor_sessions = { ...(sessionUpdates.actor_sessions ?? {}), [actor]: displayId }
        }
        await this.store.appendTaskEvent(taskId, workspaceKey, {
          type: 'health_check.actor_passed',
          actor,
          payload: { session_id: displayId ?? null }
        })
      } else {
        allPassed = false
        finalResults[actor] = 'failed'
        if (!failedActor) {
          failedActor = actor
          failedReason = settled.status === 'fulfilled'
            ? settled.value.error
            : (settled.reason instanceof Error ? settled.reason.message : String(settled.reason))
        }
        await this.store.appendTaskEvent(taskId, workspaceKey, {
          type: 'health_check.actor_failed',
          actor,
          payload: { error: failedReason ?? 'Unknown error' }
        })
      }
    }

    if (allPassed) {
      await this.store.updateTaskState(taskId, workspaceKey, (state) => ({
        ...state,
        status: 'READY',
        health_check: null,
        ...sessionUpdates,
        actor_sessions: { ...(state.actor_sessions ?? {}), ...(sessionUpdates.actor_sessions ?? {}) },
        updated_at: new Date().toISOString()
      }))
      await this.store.appendTaskEvent(taskId, workspaceKey, {
        type: 'health_check.passed',
        payload: {}
      })
      await this.store.appendTranscript(
        taskId,
        workspaceKey,
        'system',
        'health_check.passed',
        { kind: 'health_check', actors, session_ids: actors.map(a => {
          const sid = (a === 'codex' || a === 'wecode_codex')
            ? (sessionUpdates.codex_thread_id ?? sessionUpdates.wecode_codex_thread_id)
            : (a === 'claude' ? sessionUpdates.claude_session_id
              : a === 'cursor' ? sessionUpdates.cursor_session_id
                : a === 'agy' ? sessionUpdates.agy_session_id
                  : a === 'opencode' ? sessionUpdates.opencode_session_id
                    : a === 'kimi' ? sessionUpdates.kimi_session_id
                      : a === 'dsh' ? sessionUpdates.dsh_session_id
                      : a === 'wecode_claude' ? sessionUpdates.wecode_claude_session_id
                        : a === 'wecode_opencode' ? sessionUpdates.wecode_opencode_session_id
                          : sessionUpdates.actor_sessions?.[a])
          return { actor: a, session_id: (sid as string | undefined) ?? null }
        }) }
      )

      if (this.executeLaunchers) {
        const runId = `run_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`
        await this.startTask(taskId, { workspace_key: workspaceKey, actor: implementer })
        return runId
      }
      return `ping_ok_${Date.now()}`
    } else {
      const failedAt = new Date().toISOString()
      const failureRecord: Failure = {
        actor: failedActor ?? undefined,
        message: `连通性检查失败：${failedActor ? actorDisplayName(failedActor) : '未知'} — ${failedReason ?? '未知错误'}`,
        ts: failedAt,
        ...classifyFailure(failedReason ?? '', new Date(failedAt))
      }
      await this.store.updateTaskState(taskId, workspaceKey, (state) => ({
        ...state,
        status: 'FAILED',
        active_run: null,
        latest_failure: failureRecord,
        last_error: failureRecord,
        health_check: { actors: finalResults, failed_actor: failedActor, failed_reason: failedReason },
        ...sessionUpdates,
        updated_at: failedAt
      }))
      await this.store.appendTaskEvent(taskId, workspaceKey, {
        type: 'health_check.failed',
        payload: { failed_actor: failedActor, failed_reason: failedReason }
      })
      await this.store.appendTranscript(
        taskId,
        workspaceKey,
        'system',
        'health_check.failed',
        { kind: 'health_check_failed', failed_actor: failedActor ?? '', failed_reason: failedReason ?? '' }
      )
      // Send system notification for health check failure
      if (this.notifier) {
        await this.notifier.notifyTaskFailed(taskId, workspaceKey, failedActor ?? 'unknown', `健康检查失败：${failedReason ?? '未知错误'}`)
      }
      throw new Error(`连通性检查失败：${actorDisplayName(failedActor)} — ${failedReason ?? '未知错误'}`)
    }
  }

  private async drainAllInstructions(taskId: string, workspaceKey: string): Promise<InstructionQueueItem[]> {
    const state = await this.store.readTaskState(taskId, workspaceKey)
    const queue = state.instruction_queue ?? []
    if (queue.length === 0) return []
    await this.store.clearInstructionQueue(taskId, workspaceKey)
    return queue
  }

  private async sendQueuedInstructions(
    taskId: string,
    workspaceKey: string,
    items: InstructionQueueItem[],
    nextActor: string
  ): Promise<void> {
    const combinedContent = items.map(item => item.content).join('\n\n')
    for (const item of items) {
      const meta: Record<string, unknown> = { source: 'instruction_queue', queue_item_id: item.id }
      if (item.attachments && item.attachments.length > 0) {
        meta.attachments = item.attachments
      }
      await this.store.appendTranscript(taskId, workspaceKey, 'human', item.content, meta)
      await this.store.appendTaskEvent(taskId, workspaceKey, {
        type: 'human.message',
        payload: { content: item.content, source: 'instruction_queue' }
      })
    }
    await this.startTask(taskId, {
      workspace_key: workspaceKey,
      actor: nextActor,
      message: combinedContent
    })
  }

  private async executeActor(
    taskId: string,
    workspaceKey: string,
    actor: string,
    runId: string,
    userMessage = '',
    signal: AbortSignal,
    compactRetries = 0
  ): Promise<void> {
    const detail = await this.store.getTaskDetail(taskId, workspaceKey)
    const globalSettings = await this.store.readGlobalSettings()
    const launcher = this.resolveEffectiveLauncher(actor, detail.settings.launchers, globalSettings.launchers)
    if (launcher.protocol === 'acp') {
      return this.executeAcpActor(taskId, workspaceKey, actor, runId, userMessage, signal, compactRetries)
    }
    return this.executeActorInner(taskId, workspaceKey, actor, runId, userMessage, signal, compactRetries, 0)
  }

  private async executeAcpActor(
    taskId: string,
    workspaceKey: string,
    actor: string,
    runId: string,
    userMessage: string,
    signal: AbortSignal,
    compactRetries = 0
  ): Promise<void> {
    const detail = await this.store.getTaskDetail(taskId, workspaceKey)
    const globalSettings = await this.store.readGlobalSettings()
    const launcher = this.resolveEffectiveLauncher(actor, detail.settings.launchers, globalSettings.launchers)
    const cwd = await existingCwd(detail.state.repo_root)
    const existingSessionId = sessionIdForActor(actor, detail.state, detail.settings)
    const args = Array.isArray(launcher.args) ? launcher.args : defaultAcpArgs(launcher.command, actor)

    const prompt = buildActorPrompt({
      actor,
      round: detail.state.round,
      repoRoot: detail.state.repo_root ?? '',
      taskText: detail.task_text,
      contextText: detail.context_text,
      transcript: detail.transcript,
      settings: detail.settings,
      state: detail.state,
      globalSettings,
      userMessage,
      cursorSingleTurn: false,
      managedServices: true
    })

    const lockPath = await createRunLock(this.store.dataRoot, {
      workspace_key: workspaceKey,
      task_id: taskId,
      run_id: runId,
      pid: process.pid
    })

    let serviceRun: ServiceRun | undefined
    let client: AcpClient | undefined
    let transport: AcpStdioTransport | undefined

    try {
      if (signal.aborted) return
      serviceRun = await this.services.openRun(taskId, workspaceKey, runId, launcher.env)
      const startedAtMs = Date.now()

      const acpEnv = await prepareAcpEnvironment(
        actor,
        { ...launcher.env, ...serviceRun.env },
        this.store.dataRoot,
        existingSessionId || undefined
      )
      const baseArgs = Array.isArray(launcher.args) ? launcher.args : defaultAcpArgs(launcher.command, actor)
      const resolved = resolveAcpBinary(launcher.command, baseArgs)
      transport = new AcpStdioTransport({
        command: resolved.command,
        args: resolved.args,
        cwd,
        env: acpEnv
      })
      transport.start()

      client = new AcpClient(transport, {
        timeoutMs: launcher.timeout_seconds * 1000
      })

      const onAbort = () => {
        client?.close().catch(() => {})
      }
      signal.addEventListener('abort', onAbort, { once: true })

      // 1. Initialize
      await client.initialize()

      // 2. Session
      let sessionId = existingSessionId
      let sessionResult: unknown
      let availableModes: Array<{ id: string }> | undefined
      if (sessionId) {
        try {
          const loaded = await client.loadSession({ sessionId, cwd })
          sessionId = loaded.sessionId || sessionId
          availableModes = (loaded as { modes?: { availableModes?: Array<{ id: string }> } }).modes?.availableModes
          sessionResult = loaded
        } catch (error) {
          const failure=classifyFailure(error instanceof Error?error.message:String(error))
          if (failure.category!=='unknown') throw error
          const created = await client.newSession({ cwd })
          sessionId = created.sessionId
          availableModes = created.modes?.availableModes
          sessionResult = created
        }
      } else {
        const created = await client.newSession({ cwd })
        sessionId = created.sessionId
        availableModes = created.modes?.availableModes
        sessionResult = created
      }

      await this.recordSessionCheckpoint(taskId,workspaceKey,runId,actor,sessionId)

      const autoMode = availableModes?.find(
        (m) => m.id === 'bypassPermissions' || m.id === 'acceptEdits'
      )?.id
      if (autoMode) {
        await client.setSessionMode(sessionId, autoMode).catch(() => {})
      }

      if (launcher.model) {
        await applyAcpSessionModel(client, sessionId, launcher.model, sessionResult)
      }

      // 3. Prompt turn
      const taskDirectory = this.store.taskDirectory(taskId, workspaceKey)
      const artifactsDir = join(taskDirectory, 'artifacts')
      await mkdir(artifactsDir, { recursive: true })
      const promptFile = join(artifactsDir, `${runId}-prompt.md`)
      const outputFile = join(artifactsDir, `${runId}-output.md`)
      const eventFile = join(artifactsDir, `${runId}-events.jsonl`)
      await writeFile(promptFile, prompt)

      let outputText = ''
      let breakReason: string | undefined
      let usageWrites = Promise.resolve()
      const codeBuddy = actor === 'codebuddy' ? new CodeBuddyUsage() : undefined
      const persistUsage = (type: string, raw: unknown, local?: CodeBuddyUsage): Promise<void> => {
        const usage = normalizeTokenUsage(raw)
        const reported = type === 'acp.result' ? codeBuddy?.totals(local) : undefined
        return appendFile(eventFile, JSON.stringify({ type, model: reported?.model, usage: {
          inputTokens: usage.input ?? reported?.input, outputTokens: usage.output ?? reported?.output,
          cachedReadTokens: usage.cache ?? reported?.cache, credits: reported?.credits
        } }) + '\n')
      }

      const live = this.openStream(workspaceKey, taskId, runId, actor, signal, true)
      const logAction = (data: Record<string, unknown>) => {
        usageWrites = usageWrites.then(() => appendFile(eventFile, JSON.stringify(redactJsonValue(data)) + '\n')).catch(() => {})
      }
      const promptResult = await client.prompt(
        { sessionId, prompt },
        {
          onContentDelta: (text) => {
            outputText += text
            live?.delta(text, 'acp')
          },
          onUsageMeta: (meta, source) => {
            if (!source || source === sessionId) codeBuddy?.observe(meta)
          },
          onUsage: (usage) => {
            usageWrites = usageWrites.then(() => persistUsage('acp.usage', usage))
          },
          onThinkingDelta: thinking => {
            logAction({ type: 'acp.thinking', thinkingLength: thinking.length })
          },
          onToolCall: (id, name, input) => {
            logAction({ type: 'acp.tool_use', id, toolName: name, toolInput: input })
            live?.tool(name,'running',id,input,undefined)
          },
          onToolResult: (id, result, isError) => {
            const preview = typeof result === 'string' ? result : JSON.stringify(result) ?? ''
            logAction({ type: 'acp.tool_result', id, isError, toolResultPreview: redactSensitiveText(preview).slice(0, 200) })
            live?.tool('Tool',isError?'error':'done',id,undefined,result)
          },
          onBreak: (reason) => {
            breakReason = reason || 'Task completed'
            void appendFile(eventFile, JSON.stringify({ type: 'acp.tool_use', toolName: 'buddy_propose_break', toolInput: { reason: breakReason } }) + '\n').catch(() => {})
          }
        }
      )

      // Persist the completed turn even when the agent omits usage. Never
      // persist the whole response: extensions may contain sensitive data.
      await usageWrites
      const history = codeBuddy && await readCodeBuddyRounds(sessionId,
        [{ runId, start: startedAtMs, end: Date.now() + 1 }], launcher.env?.CODEBUDDY_CONFIG_DIR)
      await persistUsage('acp.result', promptResult.usage, history?.get(runId))

      if (isAcpPromptContextOverflow(promptResult)) {
        throw new Error(describeAcpPromptOverflow(promptResult))
      }

      await writeFile(outputFile, outputText)

      signal.removeEventListener('abort', onAbort)
      const elapsedMs = Date.now() - startedAtMs

      if (breakReason) {
        outputText = JSON.stringify({ type: 'break', content: breakReason })
      }

      await this.completeActor(
        taskId,
        workspaceKey,
        actor,
        runId,
        outputText,
        [{ text: outputText, sessionId }],
        elapsedMs,
        0,
        'acp'
      )
    } catch (error) {
      // User interrupt: pauseAndAbortRun already cleared active_run and aborted the signal.
      if (signal.aborted) return

      const failureMessage = error instanceof Error ? error.message : String(error)
      const maxCompactRetries = globalSettings.max_compact_retries ?? DEFAULT_MAX_COMPACT_RETRIES
      if (isContextWindowLimitError(failureMessage) && compactRetries < maxCompactRetries) {
        const overflowSessionId = sessionIdForActor(actor, detail.state, detail.settings)
        if (overflowSessionId) {
          await this.store.appendTaskEvent(taskId, workspaceKey, {
            type: 'actor.context_limit_detected',
            actor,
            run_id: runId,
            payload: { error: failureMessage, reset_attempt: compactRetries + 1, max_reset_attempts: maxCompactRetries }
          })

          await this.store.appendTranscript(
            taskId,
            workspaceKey,
            'system',
            `${actorDisplayName(actor)} 达到上下文窗口限制，正在重置会话并注入精简上下文 (${compactRetries + 1}/${maxCompactRetries})...`,
            { kind: 'session_reset', reset_attempt: compactRetries + 1 }
          )
          await this.resetSessionForActor(taskId, workspaceKey, actor, detail)
          return this.executeAcpActor(taskId, workspaceKey, actor, runId, userMessage, signal, compactRetries + 1)
        }
      }

      await this.markFailed(taskId, workspaceKey, actor, failureMessage, runId)
      throw error
    } finally {
      await client?.close().catch(() => {})
      serviceRun?.close()
      await removeRunLock(lockPath)
    }
  }

  private async executeActorInner(
    taskId: string,
    workspaceKey: string,
    actor: string,
    runId: string,
    userMessage: string,
    signal: AbortSignal,
    compactRetries: number,
    upgradeRetries: number
  ): Promise<void> {
    const detail = await this.store.getTaskDetail(taskId, workspaceKey)
    const globalSettings = await this.store.readGlobalSettings()
    const launcher = detail.settings.launchers[actor] ?? {
      command: actor,
      env: {},
      timeout_seconds: 600
    }
    const taskDirectory = this.store.taskDirectory(taskId, workspaceKey)
    const artifactsDir = join(taskDirectory, 'artifacts')
    await mkdir(artifactsDir, { recursive: true })
    const prompt = buildActorPrompt({
      actor,
      round: detail.state.round,
      repoRoot: detail.state.repo_root ?? '',
      taskText: detail.task_text,
      contextText: detail.context_text,
      transcript: detail.transcript,
      settings: detail.settings,
      state: detail.state,
      globalSettings,
      userMessage,
      cursorSingleTurn: commandKindFor(actor, launcher.command) === 'native_cursor',
      managedServices: true
    })
    const promptFile = join(artifactsDir, `${runId}-prompt.md`)
    const outputFile = join(artifactsDir, `${runId}-output.md`)
    const eventFile = join(artifactsDir, `${runId}-events.jsonl`)
    await writeFile(promptFile, prompt)
    const cwd = await existingCwd(detail.state.repo_root)
    const existingSessionId = sessionIdForActor(actor, detail.state, detail.settings)
    const commandKind = commandKindFor(actor, launcher.command)
    const sessionId = actor === 'kimi' && commandKind === 'native_kimi'
      ? existingSessionId
      : (existingSessionId ?? undefined)
    const outputLines: string[] = []
    const stderrLines: string[] = []

    // buildLauncherCommand / createRunLock must sit inside this try: a config
    // validation throw happens after the task is already RUNNING_*, and skipping
    // markFailed leaves active_run stuck with an empty failure.
    let lockPath: string | undefined
    let serviceRun: ServiceRun | undefined
    try {
      if (signal.aborted) return
      const command = buildLauncherCommand({
        actor,
        command: launcher.command,
      args: (launcher as import('../../shared/types').Launcher).args,
        model: (launcher as import('../../shared/types').Launcher).model,
        mode: existingSessionId ? 'resume' : 'start',
        promptFile,
        promptText: prompt,
        eventFile,
        outputFile,
        repoRoot: cwd,
        taskDir: taskDirectory,
        runId,
        sessionId,
        timeoutSeconds: launcher.timeout_seconds
      })
      lockPath = await createRunLock(this.store.dataRoot, {
        workspace_key: workspaceKey,
        task_id: taskId,
        run_id: runId,
        pid: process.pid
      })
      serviceRun = await this.services.openRun(taskId, workspaceKey, runId, launcher.env)
      const startedAtMs = Date.now()
      if (command.kind === 'native_claude' && !command.args.includes('--include-partial-messages')
        && await supportsClaudePartials(command.command, launcher.env)) {
        command.args.push('--include-partial-messages')
      }
      const incremental = command.args.includes('--include-partial-messages') ||
        command.kind === 'native_cursor' || command.kind === 'native_agy'
      const live = this.openStream(workspaceKey, taskId, runId, actor, signal, incremental)
      const result = await this.runActorCommand(
        command, cwd, { ...launcher.env, ...serviceRun.env }, launcher.timeout_seconds * 1000,
        actor, workspaceKey, taskId, runId,
        outputLines, stderrLines, signal, live
      )
      serviceRun.close()
      const elapsedMs = Date.now() - startedAtMs

      const stdoutText = outputLines.join('\n')
      const rawEvents = await collectRawEvents(eventFile, stdoutText, command.kind)
      let outputText = await collectOutputText(actor, command.kind, outputFile, stdoutText)
      const parsedLines = parseActorEvents(parserActorForKind(actor, command.kind), rawEvents)
      // Persist the raw output above, but never accept partial text or retry a
      // deadline as an upgrade/context reset, even if the child exits with code 0.
      if (result.timedOut) throw new LauncherTimeoutError(launcher.timeout_seconds * 1000)
      if (actor === 'kimi' && sessionId && !parsedLines.some((line) => line.sessionId)) {
        parsedLines.push({ sessionId })
      }

      const errorOnlyOutput = parsedLines.some((l) => l.rawType === 'error')
        && !parsedLines.some((l) => l.rawType !== 'error' && l.text)
      if (result.exitCode !== 0 || errorOnlyOutput) {
        const parts: string[] = []
        const stderrText = stderrLines.join('\n').trim()
        if (stderrText) parts.push(stderrText)
        const eventError = parsedLines.filter((l) => l.rawType === 'error' && l.text).map((l) => l.text).join('\n')
        if (eventError) parts.push(eventError)
        if (outputText.trim()) parts.push(outputText.trim())
        throw new Error(parts.join('\n\n') || exitErrorMessage(result.exitCode, result.signal))
      }

      // native_cursor / native_agy: require a successful result event. Never promote
      // streamed assistant/tool text into a completed round when the CLI did not finish.
      if (command.kind === 'native_cursor') {
        const hasSuccessResult = parseJsonlBuffer(rawEvents).some((event) => (
          event.type === 'result'
          && event.subtype === 'success'
          && typeof event.result === 'string'
          && event.result.trim().length > 0
        ))
        if (!hasSuccessResult) {
          throw new CursorMissingResultError()
        }
      }
      if (command.kind === 'native_agy') {
        // agy silently opens a new conversation when --conversation id is stale.
        // Warn before the success gate so failed rounds still surface context loss.
        if (existingSessionId) {
          const returnedId = lastValue(parsedLines.map((line) => line.sessionId))
          if (returnedId && returnedId !== existingSessionId) {
            await this.store.appendTaskEvent(taskId, workspaceKey, {
              type: 'session.mismatch',
              actor,
              run_id: runId,
              payload: {
                requested_session_id: existingSessionId,
                returned_session_id: returnedId,
                message: 'agy resumed with a different conversation_id; prior context may be lost'
              }
            })
          }
        }

        let explicitError: string | undefined
        const hasSuccessResult = parseJsonlBuffer(rawEvents).some((event) => {
          if (event.event === 'result') {
            const payload = event.result
            if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false
            const result = payload as Record<string, unknown>
            if (typeof result.error === 'string' && result.error.trim()) {
              explicitError = result.error.trim()
            }
            // Antigravity CLI sets status: 'SUCCESS' on clean runs. However, when resuming a
            // conversation where an earlier turn encountered an error (such as a temporary quota
            // limit), the CLI trajectory metadata retains status: 'ERROR' and the stale error text,
            // even though the current turn succeeded completely and emitted a valid response.
            // If a non-empty response was produced, treat the turn as successful.
            return typeof result.response === 'string' && result.response.trim().length > 0
          }
          // --output-format json fallback (single object)
          if (typeof event.error === 'string' && event.error.trim()) {
            explicitError = event.error.trim()
          }
          return typeof event.response === 'string' && event.response.trim().length > 0
        })
        if (!hasSuccessResult) {
          const eventError = parsedLines.find((l) => l.rawType === 'error' && l.text)?.text
          const detail = explicitError || eventError
          throw new AgyMissingResultError(detail ? `Antigravity error: ${detail}` : undefined)
        }
      }

      // Ghost output: raw events exist but nothing was extracted (unrecognized error format)
      // However, if parsedLines contain text (e.g. step_start placeholders), use those instead of throwing
      // Skip noise events (system/hook/step_start) that carry no actor content
      const nonNoiseEvents = rawEvents.trim().split(/\r?\n/).filter((line) => {
        if (!line.trim()) return false
        try {
          const obj = JSON.parse(line)
          // Filter out system/hook noise events
          if (obj.type === 'system' && typeof obj.subtype === 'string' && (obj.subtype as string).startsWith('hook_')) return false
          // Filter out other system events that carry no actor content (e.g. init, warning)
          if (obj.type === 'system' && obj.subtype !== undefined) return false
          // Filter out step_start noise events (context-exhausted actors emit only these)
          if (obj.type === 'step_start') return false
          // Filter out step_finish noise events (lifecycle events, no actor content)
          if (obj.type === 'step_finish') return false
          return true
        } catch {
          return true // keep non-JSON lines
        }
      })
      const nonNoiseRaw = nonNoiseEvents.join('\n')
      // Text the actor actually wrote. Tool lines are display-only: their
      // arguments/output can quote an example buddy envelope, so promoting them
      // to the reply would let command output forge a `break` confirmation.
      const replyParsedText = parsedLines.filter((l) => l.text && !l.noise && !l.tool).map((l) => l.text).join('\n').trim()
      const nonNoiseParsedText = parsedLines.filter((l) => l.text && !l.noise).map((l) => l.text).join('\n').trim()
      const hasOnlyNoiseOutput = !outputText.trim() && !nonNoiseParsedText && parsedLines.some((l) => l.noise && l.text)
      if (hasOnlyNoiseOutput) {
        throw new Error(`Actor exited with only noise events (likely ${CONTEXT_EXHAUSTED_PHRASE})`)
      } else if (!outputText.trim() && replyParsedText) {
        outputText = replyParsedText
      } else if (!outputText.trim() && !nonNoiseRaw.trim()) {
        throw new Error('Actor exited without producing any output')
      } else if (!outputText.trim()) {
        // Raw events exist but no assistant text came out. A tool-only stream
        // still means "no reply" — raise instead of feeding tool text forward.
        throw new EmptyActorReplyError(nonNoiseRaw.trim().slice(0, 500))
      }

      await this.completeActor(taskId, workspaceKey, actor, runId, outputText, parsedLines, elapsedMs, result.exitCode ?? 0)
    } catch (error) {
      // User interrupt: pauseAndAbortRun already cleared active_run and aborted the signal.
      // Treat SIGTERM / abort as a normal stop — no failure, retry, or handoff.
      if (signal.aborted) return

      const message = error instanceof Error ? error.message : String(error)
      // Prefer the actual error message over stderr; only use stderr as fallback
      // and filter out known CLI warnings that are not real errors
      const stderrText = stderrLines.join('\n').trim()
      const isOnlyWarning = stderrText && isCliWarningOnly(stderrText)
      const failureMessage = message || (!isOnlyWarning ? stderrText : 'Actor exited without producing any output')
      // Missing/invalid Cursor/Agy results, deadlines, and pre-spawn config errors must fail
      // immediately. Do not let stdout chatter (e.g. the words "new version") trip upgrade or
      // context-window retries — and never auto-retry a bad launcher command.
      const skipAutoRetry = isMissingResultError(error)
        || error instanceof LauncherTimeoutError
        || isLauncherConfigError(error)

      // Auto-reset session on context window limit errors
      // Note: /compact does NOT work in -p (pipe) mode — it's treated as plain text input,
      // not a slash command. So we skip /compact entirely and go straight to session reset.
      const maxCompactRetries = globalSettings.max_compact_retries ?? DEFAULT_MAX_COMPACT_RETRIES
      if (!skipAutoRetry && isContextWindowLimitError(failureMessage) && compactRetries < maxCompactRetries) {
        const sessionId = sessionIdForActor(actor, detail.state, detail.settings)
        if (sessionId) {
          await this.store.appendTaskEvent(taskId, workspaceKey, {
            type: 'actor.context_limit_detected',
            actor,
            run_id: runId,
            payload: { error: failureMessage, reset_attempt: compactRetries + 1, max_reset_attempts: maxCompactRetries }
          })

          await this.store.appendTranscript(
            taskId,
            workspaceKey,
            'system',
            `${actorDisplayName(actor)} 达到上下文窗口限制，正在重置会话并注入精简上下文 (${compactRetries + 1}/${maxCompactRetries})...`,
            { kind: 'session_reset', reset_attempt: compactRetries + 1 }
          )
          await this.resetSessionForActor(taskId, workspaceKey, actor, detail)
          return this.executeActorInner(taskId, workspaceKey, actor, runId, userMessage, signal, compactRetries + 1, upgradeRetries)
        }
      }

      // Auto-retry when the child process exits due to an auto-upgrade (e.g. wecode/codex).
      // The CLI detects a new version, exits to upgrade itself, then the user restarts.
      // We wait briefly for the upgrade to settle, then retry the same round (keeping
      // the existing session so the conversation continues seamlessly).
      const maxUpgradeRetries = globalSettings.max_upgrade_retries ?? DEFAULT_MAX_UPGRADE_RETRIES
      // Inspect CLI diagnostics, filtering stream-json records. failureMessage
      // contains extracted assistant/tool content and must not be scanned again.
      const combinedMessage = `${stderrText}\n${outputLines.join('\n')}`.trim()
      if (!skipAutoRetry && upgradeRetries < maxUpgradeRetries && isUpgradeExitError(combinedMessage)) {
        await this.store.appendTaskEvent(taskId, workspaceKey, {
          type: 'actor.upgrade_detected',
          actor,
          run_id: runId,
          payload: { retry_attempt: upgradeRetries + 1, max_retries: maxUpgradeRetries, error: failureMessage.slice(0, 500) }
        })
        await this.store.appendTranscript(
          taskId,
          workspaceKey,
          'system',
          `${actorDisplayName(actor)} 检测到自动升级，等待升级完成后重试 (${upgradeRetries + 1}/${maxUpgradeRetries})...`,
          { kind: 'upgrade_retry', retry_attempt: upgradeRetries + 1 }
        )
        await new Promise((resolve) => setTimeout(resolve, UPGRADE_WAIT_MS))
        return this.executeActorInner(taskId, workspaceKey, actor, runId, userMessage, signal, compactRetries, upgradeRetries + 1)
      }

      await this.markFailed(taskId, workspaceKey, actor, failureMessage, runId)
      throw error
    } finally {
      serviceRun?.close()
      if (lockPath) await removeRunLock(lockPath)
    }
  }

  private async completeActor(
    taskId: string,
    workspaceKey: string,
    actor: string,
    runId: string,
    outputText: string,
    parsedLines: ParsedActorLine[],
    elapsedMs: number,
    exitCode: number,
    protocol: 'cli' | 'acp' = 'cli'
  ): Promise<void> {
    // Guard: if the task was interrupted (active_run cleared or changed), skip completion
    const currentState = await this.store.readTaskState(taskId, workspaceKey)
    if (currentState.active_run?.run_id !== runId) {
      return
    }

    const text = outputText
    const sessionId = lastValue(parsedLines.map((line) => line.sessionId))
    const threadId = lastValue(parsedLines.map((line) => line.threadId))
    const message = protocol === 'acp' ? parseAcpReply(text) : parseBuddyMessage(text)

    // Degraded response detection: if the output consists only of noise placeholders
    // (e.g. "..." from step_start events) with no buddy protocol JSON, the actor's
    // context is likely exhausted. Treat this as a context window limit error so
    // the session reset / compact logic can kick in, instead of silently accepting
    // a meaningless "chat" message that would block break requests.
    // Skip this check when outputText itself contains a valid buddy message
    // (e.g. contract launchers write buddy JSON directly to the output file).
    const hasNonNoiseContent = parsedLines.some((l) => (l.text && !l.noise) || (l.rawType === 'result' && !l.noise))
    const hasBuddyJsonInOutput = message.kind === 'message' ? message.text !== text : true
    const isDegradedResponse = !hasNonNoiseContent && !hasBuddyJsonInOutput && message.kind === 'message'
    if (isDegradedResponse) {
      throw new Error(`Actor produced only noise events (${CONTEXT_EXHAUSTED_PHRASE} likely): ${text.slice(0, 200)}`)
    }

    const detail = await this.store.getTaskDetail(taskId, workspaceKey)
    const globalSettings = await this.store.readGlobalSettings()
    const nextActor = nextActorForSettings(actor, detail.settings)
    const round = (detail.state.round ?? 0) + 1
    const roundsInWindow = (detail.state.rounds_in_window ?? 0) + 1
    const maxRounds = detail.settings.run_budget?.max_rounds ?? globalSettings.max_rounds ?? 9999
    const roundWindowReached = maxRounds > 0 && roundsInWindow >= maxRounds
    const now = new Date().toISOString()
    const buddyType = message.kind === 'break' ? 'break' : 'chat'
    const transcriptContent = message.kind === 'break' ? message.content : message.text
    const pendingBreak = detail.state.pending_break
    const breakConfirmed = message.kind === 'break' && Boolean(pendingBreak?.actor && pendingBreak.actor !== actor)
    const breakPending = message.kind === 'break' && !breakConfirmed
    const breakRejected = message.kind !== 'break' && Boolean(pendingBreak?.actor)
    const hasQueuedInstructions = (currentState.instruction_queue?.length ?? 0) > 0
    const cleaned = !breakConfirmed || hasQueuedInstructions || await this.cleanupServices(taskId, workspaceKey)

    const liveReply = this.streams.get(JSON.stringify([workspaceKey, taskId, runId]))?.current()
    const reportedPlan=liveReply?planFromActions(liveReply.actions,actor,round):undefined
    if(liveReply?.segments?.length){
      // Persist only bounded, already-redacted detail. This sidecar is read on
      // expansion; the regular transcript and next actor context stay unchanged.
      const artifact=join(this.store.taskDirectory(taskId,workspaceKey),'artifacts',runId+'-timeline.json')
      await writeFile(artifact,JSON.stringify(reconcileTimeline(liveReply,transcriptContent)),{mode:0o600}).catch(()=>{})
    }
    await this.store.appendTranscript(taskId, workspaceKey, normalizeActorRole(actor), transcriptContent, {
      stream_mode: liveReply?.receivedDelta ? 'incremental' : 'block',
      round,
      run_id: runId,
      elapsed_ms: elapsedMs,
      buddy_type: buddyType
    })
    this.streams.delete(JSON.stringify([workspaceKey, taskId, runId]))
    await this.store.appendTaskEvent(taskId, workspaceKey, {
      type: 'actor.completed',
      actor,
      run_id: runId,
      payload: { run_id: runId, text: transcriptContent, raw_text: text, buddy_type: buddyType }
    })

    const needsContinuation=!breakConfirmed||hasQueuedInstructions
    const startRound=detail.state.budget_start_round??Math.max(0,detail.state.round-(detail.state.rounds_in_window??0))
    const budget=detail.settings.run_budget
    const usage=needsContinuation&&budget?.max_tokens?await this.store.getTaskStats(taskId,workspaceKey,{afterRound:startRound,throughRound:round}):null
    const history=[...detail.transcript,{role:actor,content:transcriptContent,ts:now,meta:{round,elapsed_ms:elapsedMs,buddy_type:buddyType}}]
    const pauseReason=needsContinuation?(roundWindowReached?'budget_rounds':evaluateRunBudget(budget,history,startRound,usage)):undefined

    await this.store.updateTaskState(taskId, workspaceKey, (state) => {
      const contextSent = { ...(state.context_sent ?? {}) }
      contextSent[actor] = true
      const next: TaskState = {
        ...state,
        active_run: null,
        round,
        rounds_in_window: roundsInWindow,
        budget_start_round:startRound,
        pause_reason:pauseReason??null,
        reported_plan:reportedPlan??state.reported_plan,
        next_actor: nextActor,
        context_hash: hashText(detail.context_text),
        context_sent: contextSent,
        latest_failure: null,
        last_error: null,
        consecutive_failures: 0,
        compact_retries: 0,
        updated_at: now
      }
      if (sessionId) {
        next.actor_sessions = { ...(next.actor_sessions ?? {}), [actor]: sessionId }
      }
      if (actor === 'claude' && sessionId) next.claude_session_id = sessionId
      if (actor === 'codex' && (threadId || sessionId)) next.codex_thread_id = (threadId || sessionId)
      if (actor === 'cursor' && sessionId) next.cursor_session_id = sessionId
      if (actor === 'agy' && sessionId) next.agy_session_id = sessionId
      if (actor === 'opencode' && sessionId) next.opencode_session_id = sessionId
      if (actor === 'kimi' && sessionId) next.kimi_session_id = sessionId
      if (actor === 'dsh' && sessionId) next.dsh_session_id = sessionId
      if (actor === 'wecode_claude' && sessionId) next.wecode_claude_session_id = sessionId
      if (actor === 'wecode_codex' && (threadId || sessionId)) next.wecode_codex_thread_id = (threadId || sessionId)
      if (actor === 'wecode_opencode' && sessionId) next.wecode_opencode_session_id = sessionId

      if (breakConfirmed) {
        return {
          ...next,
          status: hasQueuedInstructions ? (pauseReason?'PAUSED':'READY') : cleaned ? 'DONE' : 'PAUSED',
          countdown: null,
          pending_break: null,
          break_rejected_by: null
        }
      }

      if (breakPending) {
        return {
          ...next,
          status: pauseReason ? 'PAUSED' : 'READY',
          pending_break: { actor, round },
          break_rejected_by: null,
          countdown: null
        }
      }

      return {
        ...next,
        status: pauseReason ? 'PAUSED' : 'READY',
        pending_break: breakRejected ? null : next.pending_break,
        break_rejected_by: breakRejected ? { actor, round } : null,
        countdown: null
      }
    })

    if (breakConfirmed) {
      if (!cleaned) { this.onTaskTerminal?.(workspaceKey); return }
      await this.store.appendTaskEvent(taskId, workspaceKey, {
        type: 'actor.finished',
        actor,
        run_id: runId,
        payload: { elapsed_ms: elapsedMs, exit_code: exitCode, buddy_type: 'break_confirmed' }
      })

      const worktreeSnapshot=await captureWorktreeSnapshot(detail.state.repo_root)
      if (hasQueuedInstructions) {
        await this.store.appendTranscript(
          taskId,
          workspaceKey,
          'system',
          `${actorDisplayName(pendingBreak?.actor)} 和 ${actorDisplayName(actor)} 均确认当前阶段完成，但指令队列中仍有待执行指令，继续执行。`,
          { kind: 'round_notice', round,stage_done_reason:'dual_break_confirmed',...(worktreeSnapshot?{worktree_snapshot:worktreeSnapshot}:{}) }
        )
        // Fall through to auto-start logic (skip duplicate actor.finished)
      } else {
        const taskStats = await this.store.getTaskStats(taskId, workspaceKey)
        await this.store.appendTranscript(
          taskId,
          workspaceKey,
          'system',
          `${actorDisplayName(pendingBreak?.actor)} 和 ${actorDisplayName(actor)} 均确认任务完成，任务结束。`,
          { kind: 'round_notice', round, done_reason: 'dual_break_confirmed', ...(taskStats ? { stats: taskStats } : {}),...(worktreeSnapshot?{worktree_snapshot:worktreeSnapshot}:{}) }
        )
        await this.store.appendTaskEvent(taskId, workspaceKey, {
          type: 'task.done',
          payload: {
            reason: 'dual_break_confirmed',
            first_actor: pendingBreak?.actor,
            second_actor: actor,
            round
          }
        })
        // Send system notification for task completion
        if (this.notifier) {
          await this.notifier.notifyTaskDone(taskId, workspaceKey, 'dual_break_confirmed', {
            first: pendingBreak?.actor,
            second: actor
          })
        }
        this.onTaskTerminal?.(workspaceKey)
        return
      }
    }

    if (breakPending) {
      await this.store.appendTranscript(
        taskId,
        workspaceKey,
        'system',
        `${actorDisplayName(actor)} 请求结束任务，等待 ${actorDisplayName(nextActor)} 确认。`,
        { kind: 'round_notice', round }
      )
      await this.store.appendTaskEvent(taskId, workspaceKey, {
        type: 'break.pending',
        actor,
        run_id: runId,
        payload: {
          elapsed_ms: elapsedMs,
          exit_code: exitCode,
          buddy_type: 'break',
          pending_confirmation_from: nextActor
        }
      })
    } else if (breakRejected) {
      await this.store.appendTaskEvent(taskId, workspaceKey, {
        type: 'break.rejected',
        actor,
        run_id: runId,
        payload: { rejected_break_from: pendingBreak?.actor }
      })
      await this.store.appendTranscript(
        taskId,
        workspaceKey,
        'system',
        `${actorDisplayName(actor)} 认为任务尚未完成，${actorDisplayName(pendingBreak?.actor)} 的结束请求已撤回。`,
        { kind: 'round_notice', round }
      )
    }

    if (!breakConfirmed) {
      await this.store.appendTaskEvent(taskId, workspaceKey, {
        type: 'actor.finished',
        actor,
        run_id: runId,
        payload: { elapsed_ms: elapsedMs, exit_code: exitCode, buddy_type: buddyType }
      })
    }
    if (pauseReason) {
      const notices={budget_rounds:`${actorDisplayName(actor)} 已达到轮次上限，暂停等待确认。`,budget_time:'已达到任务执行时长预算，暂停等待确认。',budget_tokens:'已达到任务 Token 预算，暂停等待确认。',budget_usage_unknown:'有 Agent 未提供完整用量，无法安全核实当前 Token 预算，暂停等待确认。',stalled_dialogue:'检测到双方连续三轮分别回复相同内容，可能陷入循环，暂停等待人工检查。'}
      await this.store.appendTranscript(
        taskId,
        workspaceKey,
        'system',
        notices[pauseReason],
        { kind: 'round_notice', round, pause_reason:pauseReason }
      )
      await this.store.appendTaskEvent(taskId, workspaceKey, {
        type: pauseReason==='budget_rounds'?'round_window.paused':'budget.paused',
        payload: {
          reason:pauseReason,
          max_rounds: maxRounds,
          rounds_in_window: roundsInWindow,
          next_actor: nextActor
        }
      })
      this.onTaskTerminal?.(workspaceKey)
      return
    }
    if (this.executeLaunchers) {
      try {
        const queueItems = await this.drainAllInstructions(taskId, workspaceKey)
        if (queueItems.length > 0) {
          await this.sendQueuedInstructions(taskId, workspaceKey, queueItems, nextActor)
        } else {
          await this.startTask(taskId, { workspace_key: workspaceKey, actor: nextActor })
        }
      } catch {
        // Auto-start of next actor failed; task is already in READY state
      }
    }
    // NOTE: no onTaskTerminal here. A normal round that auto-advances to the next actor has not
    // reached a queue-relevant terminal state — the task is still mid-flight in the same queue
    // slot. Only true terminal transitions (DONE, blocking PAUSED/FAILED, round-window pause)
    // notify the coordinator, and those return early above. Notifying on every round unwind is
    // what caused the 40× reconcile burst on a 39-round task.
  }

  private async markFailed(
    taskId: string,
    workspaceKey: string,
    actor: string,
    message: string,
    runId?: string
  ): Promise<void> {
    // Guard: if the task was interrupted (active_run changed), skip marking failed
    if (runId) {
      const currentState = await this.store.readTaskState(taskId, workspaceKey)
      if (currentState.active_run?.run_id !== runId) {
        return
      }
    }
    const failure = {
      message,
      actor,
      run_id: runId,
      ts: new Date().toISOString(),
      ...classifyFailure(message)
    }
    const stateBefore = await this.store.readTaskState(taskId, workspaceKey)
    const pendingBreak = stateBefore.pending_break
    const otherActorBreak = pendingBreak?.actor && pendingBreak.actor !== actor ? pendingBreak : null

    // A process/API failure cannot attest to the other actor's work. Retain the
    // original pending break and queued instructions for the same actor's retry.
    // Never clean up or emit task.done without an explicit second confirmation.
    const newConsecutiveFailures = (stateBefore.consecutive_failures ?? 0) + 1
    const globalSettings = await this.store.readGlobalSettings()
    const maxConsecutiveFailures = globalSettings.max_consecutive_failures ?? 10
    const thresholdReached = newConsecutiveFailures >= maxConsecutiveFailures

    await this.store.updateTaskState(taskId, workspaceKey, (state) => ({
      ...state,
      status: thresholdReached ? 'PAUSED' : 'FAILED',
      active_run: null,
      next_actor: actor,
      consecutive_failures: newConsecutiveFailures,
      last_error: failure,
      latest_failure: failure,
      retry_schedule: null,
      compact_retries: 0,
      updated_at: failure.ts
    }))
    await this.store.appendTaskEvent(taskId, workspaceKey, {
      type: 'actor.failed',
      actor,
      run_id: runId,
      payload: { error: message, run_id: runId, category:failure.category, retry_at:failure.retry_at, ...(otherActorBreak ? { pending_confirmation: otherActorBreak.actor } : {}) }
    })
    if (otherActorBreak) {
      await this.store.appendTranscript(taskId, workspaceKey, 'system',
        `${actorDisplayName(otherActorBreak.actor)} 已请求结束任务，但 ${actorDisplayName(actor)} 执行失败，尚未完成确认。重试后将继续审查。`,
        { kind: 'break_confirmation_failed', round: stateBefore.round ?? 0, actor, pending_confirmation: otherActorBreak.actor })
    }
    if (thresholdReached) {
      await this.store.appendTranscript(
        taskId,
        workspaceKey,
        'system',
        `${actorDisplayName(actor)} 连续失败 ${newConsecutiveFailures} 次，已达到上限 (${maxConsecutiveFailures})，暂停等待用户处理。`,
        { kind: 'round_notice', round: stateBefore.round ?? 0 }
      )
      await this.store.appendTaskEvent(taskId, workspaceKey, {
        type: 'failure_threshold.reached',
        payload: { consecutive_failures: newConsecutiveFailures, max_consecutive_failures: maxConsecutiveFailures }
      })
      // Send system notification for task paused due to consecutive failures
      if (this.notifier) {
        await this.notifier.notifyTaskPaused(taskId, workspaceKey, actor, newConsecutiveFailures, maxConsecutiveFailures)
      }
    } else {
      // Send system notification for regular task failure
      if (this.notifier) {
        await this.notifier.notifyTaskFailed(taskId, workspaceKey, actor, message)
      }
    }
    this.onTaskTerminal?.(workspaceKey)
  }

  /**
   * Reset the session for an actor by clearing the session ID, marking context
   * as unsent, and generating a compact context summary via LLM so the next
   * executeActor call will start a fresh session with a slim, high-quality
   * context instead of the full one.
   */
  private async resetSessionForActor(
    taskId: string,
    workspaceKey: string,
    actor: string,
    detail: { state: TaskState; task_text: string; context_text: string; transcript: TranscriptEntry[]; settings: TaskSettings }
  ): Promise<void> {
    const sessionKey = actor === 'claude' ? 'claude_session_id'
      : actor === 'codex' ? 'codex_thread_id'
      : actor === 'cursor' ? 'cursor_session_id'
      : actor === 'agy' ? 'agy_session_id'
      : actor === 'opencode' ? 'opencode_session_id'
      : actor === 'kimi' ? 'kimi_session_id'
      : actor === 'dsh' ? 'dsh_session_id'
      : actor === 'wecode_claude' ? 'wecode_claude_session_id'
      : actor === 'wecode_codex' ? 'wecode_codex_thread_id'
      : actor === 'wecode_opencode' ? 'wecode_opencode_session_id'
      : null


    // Try to generate a summary via LLM first; fall back to simple truncation
    const taskDirectory = this.store.taskDirectory(taskId, workspaceKey)
    const cwd = await existingCwd(detail.state.repo_root)
    const launcher = detail.settings.launchers[actor] ?? {
      command: actor,
      env: {},
      timeout_seconds: 600
    }
    const summaryContext = await this.summarizeContextViaLLM(
      taskId, workspaceKey, actor, detail, cwd, launcher
    )

    // Use LLM summary if available, otherwise fall back to simple truncation
    const compactContext = summaryContext ?? buildCompactContextFallback(
      detail.task_text,
      detail.context_text,
      detail.transcript,
      actor
    )

    await this.store.updateTaskState(taskId, workspaceKey, (state) => {
      const contextSent = { ...(state.context_sent ?? {}) }
      // Mark context as not sent so the fresh session receives the compact context
      contextSent[actor] = false
      const actorSessions = { ...(state.actor_sessions ?? {}) }
      delete actorSessions[actor]
      return {
        ...state,
        ...(sessionKey ? {[sessionKey]:null} : {}),
        actor_sessions: actorSessions,
        context_sent: contextSent
      }
    })

    // Write the compact context to context.md so it gets picked up by
    // buildActorPrompt on the next executeActor call.
    // Backup the original context.md first so the full context is not lost.
    const contextFile = join(taskDirectory, 'context.md')
    const backupFile = join(taskDirectory, 'context.full.md')
    try {
      const original = await readFile(contextFile, 'utf-8')
      if (original.trim()) {
        await writeFile(backupFile, original, 'utf-8')
      }
    } catch { /* context.md may not exist yet */ }
    await writeFile(contextFile, compactContext, 'utf-8')

    await this.store.appendTaskEvent(taskId, workspaceKey, {
      type: 'actor.session_reset',
      actor,
      run_id: `reset_${Date.now()}`,
      payload: {
        reason: 'context_window_limit',
        session_key: sessionKey,
        summary_method: summaryContext ? 'llm' : 'truncation'
      }
    })
  }

  /**
   * Use an LLM to summarize the task context and transcript into a compact
   * summary for the fresh session. Returns the summary text, or null if
   * the LLM call fails (caller should fall back to simple truncation).
   */
  private async summarizeContextViaLLM(
    taskId: string,
    workspaceKey: string,
    actor: string,
    detail: { state: TaskState; task_text: string; context_text: string; transcript: TranscriptEntry[] },
    cwd: string,
    launcher: { command: string; env: Record<string, string>; timeout_seconds: number }
  ): Promise<string | null> {
    // Build the summarization prompt
    const summarizePrompt = buildSummarizePrompt(
      detail.task_text,
      detail.context_text,
      detail.transcript
    )

    // Pre-check: if the prompt is still very large after size limiting,
    // skip LLM summarization entirely and go straight to truncation fallback.
    // This avoids wasting an API call that would likely fail.
    // Rough estimate: 1 token ≈ 4 chars for English, ≈ 2 chars for CJK.
    // 50000 chars ≈ 12500-25000 tokens, which is safe for most models.
    const estimatedTokens = Math.ceil(summarizePrompt.length / 3)
    const maxTokensForSummarize = 100000 // conservative limit for the input
    if (estimatedTokens > maxTokensForSummarize) {
      await this.store.appendTaskEvent(taskId, workspaceKey, {
        type: 'actor.summarize_skipped',
        actor,
        run_id: `summarize_${Date.now()}`,
        payload: { reason: 'prompt_too_large', estimated_tokens: estimatedTokens, char_count: summarizePrompt.length }
      })
      return null
    }

    // Launch a fresh session (no --resume) with the summarization prompt.
    // Write the prompt to a temp file so contract launchers can find it too.
    const taskDirectory = this.store.taskDirectory(taskId, workspaceKey)
    const summarizePromptFile = join(taskDirectory, 'artifacts', `summarize_${Date.now()}-prompt.md`)
    await mkdir(join(taskDirectory, 'artifacts'), { recursive: true })
    await writeFile(summarizePromptFile, summarizePrompt, 'utf-8')

    const summarizeCommand = buildLauncherCommand({
      actor,
      command: launcher.command,
      args: (launcher as import('../../shared/types').Launcher).args,
        model: (launcher as import('../../shared/types').Launcher).model,
      mode: 'start', // fresh session, no resume
      promptText: summarizePrompt,
      promptFile: summarizePromptFile,
      repoRoot: cwd,
      taskDir: taskDirectory,
      runId: `summarize_${Date.now()}`,
      timeoutSeconds: Math.min(launcher.timeout_seconds, 120)
    })

    const outputLines: string[] = []
    const stderrLines: string[] = []

    try {
      const summarizeRunId = `summarize_${Date.now()}`
      const needsPty = kindNeedsPty(summarizeCommand.kind)
      let result: { exitCode: number | null; signal: string | null }

      if (needsPty) {
        result = await runLauncherWithPty({
          command: summarizeCommand.command,
          args: summarizeCommand.args,
          cwd,
          env: { ...launcher.env, ...(summarizeCommand.env ?? {}) },
          timeoutMs: 120000,
          onData: (data) => {
            for (const line of data.split(/\r?\n/).filter(Boolean)) {
              outputLines.push(line)
            }
          }
        })
      } else {
        result = await runLauncher({
          command: summarizeCommand.command,
          args: summarizeCommand.args,
          cwd,
          env: { ...launcher.env, ...(summarizeCommand.env ?? {}) },
          stdinText: summarizeCommand.stdinText,
          timeoutMs: 120000, // 2 minutes for summarization
          onStdout: (line) => outputLines.push(line),
          onStderr: (line) => stderrLines.push(line)
        })
      }

      if (result.exitCode !== 0) {
        // Log summarization failure
        const stderrText = stderrLines.join('\n').trim()
        await this.store.appendTaskEvent(taskId, workspaceKey, {
          type: 'actor.summarize_failed',
          actor,
          run_id: `summarize_${Date.now()}`,
          payload: { exit_code: result.exitCode, stderr_preview: stderrText.slice(0, 1000) }
        })
        return null
      }

      // Extract text from the LLM output
      const stdoutText = outputLines.join('\n')
      const extracted = extractActorOutput(parserActorForKind(actor, summarizeCommand.kind), stdoutText)

      if (!extracted.trim()) {
        await this.store.appendTaskEvent(taskId, workspaceKey, {
          type: 'actor.summarize_failed',
          actor,
          run_id: `summarize_${Date.now()}`,
          payload: { reason: 'empty_output' }
        })
        return null
      }

      await this.store.appendTaskEvent(taskId, workspaceKey, {
        type: 'actor.summarize_succeeded',
        actor,
        run_id: `summarize_${Date.now()}`,
        payload: { summary_length: extracted.length }
      })

      return extracted.trim()
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      await this.store.appendTaskEvent(taskId, workspaceKey, {
        type: 'actor.summarize_failed',
        actor,
        run_id: `summarize_${Date.now()}`,
        payload: { error: errMsg.slice(0, 1000) }
      })
      return null
    }
  }
}

function canStartFrom(status: TaskState['status']): boolean {
  return (
    status === 'READY' ||
    status === 'PAUSED' ||
    status === 'FAILED' ||
    status === 'COUNTDOWN' ||
    status === 'DONE' ||
    status === 'PINGING'
  )
}

/**
 * Build a summarization prompt that asks the LLM to condense the task context
 * and transcript into a compact summary for the fresh session.
 *
 * Size limits are enforced to prevent the summarize prompt itself from exceeding
 * the model's context window (which would make summarization always fail):
 * - Max 10 most recent transcript entries
 * - Max 2000 chars per entry
 * - Max 50000 chars total for the prompt
 */
const SUMMARIZE_MAX_TRANSCRIPT_ENTRIES = 10
const SUMMARIZE_MAX_ENTRY_CHARS = 2000
const SUMMARIZE_MAX_PROMPT_CHARS = 50000

function buildSummarizePrompt(
  taskText: string,
  contextText: string,
  transcript: TranscriptEntry[]
): string {
  const parts: string[] = []

  parts.push('请将以下任务上下文和对话记录总结为一份精简摘要。')
  parts.push('')
  parts.push('要求：')
  parts.push('1. 保留关键决策、发现和未解决问题')
  parts.push('2. 去除冗余和重复信息')
  parts.push('3. 保持摘要简洁（不超过 2000 字）')
  parts.push('4. 用 markdown 格式输出')
  parts.push('5. 直接输出摘要内容，不要有额外的解释或前言')
  parts.push('')

  if (taskText.trim()) {
    parts.push('## 任务描述')
    parts.push(taskText.trim())
    parts.push('')
  }

  if (contextText.trim()) {
    // Truncate context to avoid prompt being too large
    const ctx = contextText.trim()
    const maxCtxLen = 10000
    if (ctx.length > maxCtxLen) {
      parts.push('## 背景上下文（已截断）')
      parts.push(ctx.slice(0, maxCtxLen))
      parts.push('...（上下文已截断）')
    } else {
      parts.push('## 背景上下文')
      parts.push(ctx)
    }
    parts.push('')
  }

  // Include only the most recent transcript entries, with size limits
  if (transcript.length > 0) {
    parts.push('## 对话记录')
    const recentEntries = transcript.slice(-SUMMARIZE_MAX_TRANSCRIPT_ENTRIES)
    for (const entry of recentEntries) {
      const roleLabel = entry.role === 'human' ? '用户'
        : entry.role === 'system' ? '系统'
        : actorDisplayName(entry.role)
      const content = entry.content.length > SUMMARIZE_MAX_ENTRY_CHARS
        ? entry.content.slice(0, SUMMARIZE_MAX_ENTRY_CHARS) + '...（已截断）'
        : entry.content
      parts.push(`### ${roleLabel}`)
      parts.push(content)
      parts.push('')
    }
  }

  parts.push('## 输出要求')
  parts.push('请输出一份精简的上下文摘要，包含：当前进展、关键发现、待解决问题。不要输出任何其他内容。')

  let result = parts.join('\n')

  // Hard limit: if the prompt exceeds the max size, truncate from the middle
  if (result.length > SUMMARIZE_MAX_PROMPT_CHARS) {
    result = result.slice(0, SUMMARIZE_MAX_PROMPT_CHARS) + '\n\n...（提示词已截断，请基于以上内容总结）'
  }

  return result
}

/**
 * Build a compact context fallback for a fresh session when LLM summarization
 * fails. Uses simple truncation instead of AI-powered summarization.
 */
function buildCompactContextFallback(
  taskText: string,
  contextText: string,
  transcript: TranscriptEntry[],
  _actor: string
): string {
  const parts: string[] = []

  parts.push('> ⚠️ 上一轮会话因上下文窗口限制已重置。以下是精简后的上下文摘要。')
  parts.push('')

  // Include the task text (usually short)
  if (taskText.trim()) {
    parts.push('## 任务')
    parts.push(taskText.trim())
    parts.push('')
  }

  // Condense context text: take first 2000 chars if too long
  if (contextText.trim()) {
    const trimmed = contextText.trim()
    if (trimmed.length > 2000) {
      parts.push('## 背景上下文（已截断）')
      parts.push(trimmed.slice(0, 2000))
      parts.push('...（上下文已截断，详细内容请参考代码库）')
    } else {
      parts.push('## 背景上下文')
      parts.push(trimmed)
    }
    parts.push('')
  }

  // Include only the last 2 transcript entries (most recent actor turns)
  const recentTranscript = transcript.slice(-2)
  if (recentTranscript.length > 0) {
    parts.push('## 最近对话（摘要）')
    for (const entry of recentTranscript) {
      const roleLabel = entry.role === 'human' ? '用户'
        : entry.role === 'system' ? '系统'
        : actorDisplayName(entry.role)
      // Truncate each entry to 500 chars
      const content = entry.content.length > 500
        ? entry.content.slice(0, 500) + '...（已截断）'
        : entry.content
      parts.push(`**${roleLabel}**: ${content}`)
    }
    parts.push('')
  }

  parts.push('请基于以上摘要继续工作。如需更多上下文，请查阅代码库。')

  return parts.join('\n')
}

export function needsHealthCheck(state: TaskState, settings: TaskSettings): boolean {
  if (state.round > 0) return false
  // A prior health check that succeeded means no ping is needed. A failed health check
  // leaves health_check populated with a failed actor, which we DO want to retry — so only
  // bail out when the stored result has no failed actor (i.e. it was a clean pass).
  if (state.health_check && !state.health_check.failed_actor) return false
  const implementer = settings.implementer_actor
    ?? (settings.role_mode === 'codex_implements' ? 'codex' : 'claude')
  const reviewer = settings.reviewer_actor
    ?? (settings.role_mode === 'codex_implements' ? 'claude' : 'codex')
  const implSession = sessionIdForActor(implementer, state, settings)
  const revSession = sessionIdForActor(reviewer, state, settings)
  return !implSession && !revSession
}

function sessionIdForActor(actor: string, state: TaskState, settings?: Partial<TaskSettings>): string | undefined {
  if (state.actor_sessions?.[actor]) return state.actor_sessions[actor]
  if (settings?.seed_actor_sessions?.[actor]) return settings.seed_actor_sessions[actor]
  if (actor === 'claude') return state.claude_session_id ?? stringSetting(settings, 'seed_claude_session_id')
  if (actor === 'codex') return state.codex_thread_id ?? stringSetting(settings, 'seed_codex_thread_id')
  if (actor === 'cursor') return state.cursor_session_id ?? stringSetting(settings, 'seed_cursor_session_id')
  if (actor === 'agy') return state.agy_session_id ?? stringSetting(settings, 'seed_agy_session_id')
  if (actor === 'opencode') return state.opencode_session_id ?? stringSetting(settings, 'seed_opencode_session_id')
  if (actor === 'kimi') return state.kimi_session_id ?? stringSetting(settings, 'seed_kimi_session_id')
  if (actor === 'dsh') return state.dsh_session_id ?? stringSetting(settings, 'seed_dsh_session_id')
  if (actor === 'wecode_claude') return state.wecode_claude_session_id ?? stringSetting(settings, 'seed_wecode_claude_session_id')
  if (actor === 'wecode_codex') return state.wecode_codex_thread_id ?? stringSetting(settings, 'seed_wecode_codex_thread_id')
  if (actor === 'wecode_opencode') return state.wecode_opencode_session_id ?? stringSetting(settings, 'seed_wecode_opencode_session_id')
  return undefined
}

function stringSetting(settings: Partial<TaskSettings> | undefined, key: keyof TaskSettings): string | undefined {
  const value = settings?.[key]
  return typeof value === 'string' && value ? value : undefined
}

function normalizeActorRole(actor: string): TranscriptEntry['role'] { return actor }

export function lastValue(values: Array<string | undefined>): string | undefined {
  const filtered = values.filter(Boolean)
  return filtered[filtered.length - 1]
}

/** Check if stderr text contains only known CLI warnings (not real errors) */
export function isCliWarningOnly(stderrText: string): boolean {
  // Known CLI warnings that should not be treated as errors
  const warningPatterns = [
    /Running with --dangerously-skip-permissions/i,
    /Warning:.*skip.*permission/i,
    /bypass.*approval/i,
    /bypass.*sandbox/i
  ]
  const lines = stderrText.split(/\r?\n/).filter((l) => l.trim())
  return lines.length > 0 && lines.every((line) =>
    warningPatterns.some((p) => p.test(line))
  )
}

/** Check if an error message indicates a context window limit error */
export function isContextWindowLimitError(message: string): boolean {
  if (!message) return false
  if (CONTEXT_WINDOW_LIMIT_PATTERNS.some((p) => p.test(message))) return true
  return ACP_OVERFLOW_STOP_REASONS.has(message.trim().toLowerCase())
}

function isAcpPromptContextOverflow(result: { status?: string; stopReason?: string }): boolean {
  if (result.status === 'cancelled' || result.stopReason === 'cancelled') return false
  return isContextWindowLimitError(describeAcpPromptOverflow(result))
}

function describeAcpPromptOverflow(result: { status?: string; stopReason?: string }): string {
  const parts = ['ACP prompt']
  if (result.stopReason) parts.push(`stopReason ${result.stopReason}`)
  if (result.status) parts.push(`status ${result.status}`)
  return parts.join(' ')
}

async function existingCwd(path?: string): Promise<string> {
  if (!path) return process.cwd()
  try {
    await access(path)
    return path
  } catch {
    return process.cwd()
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

export async function collectRawEvents(
  eventFile: string,
  stdoutText: string,
  kind: LauncherCommandKind
): Promise<string> {
  if (kind !== 'contract') {
    if (stdoutText) await writeFile(eventFile, stdoutText)
    return stdoutText
  }

  const fileText = await readOptionalText(eventFile)
  if (fileText && stdoutText) return `${fileText.trimEnd()}\n${stdoutText}`
  if (fileText) return fileText
  if (stdoutText) {
    await writeFile(eventFile, stdoutText)
    return stdoutText
  }
  return ''
}

export async function collectOutputText(
  actor: string,
  kind: LauncherCommandKind,
  outputFile: string,
  stdoutText: string
): Promise<string> {
  if (kind === 'native_claude' || kind === 'native_cursor' || kind === 'native_agy' || kind === 'native_opencode' || kind === 'native_kimi' || kind === 'native_dsh') {
    const parserActor = parserActorForKind(actor, kind)
    let output = extractActorOutput(parserActor, stdoutText)
    let message = parseBuddyMessage(output)

    // Fallback: some models output buddy JSON through echo/bash commands. The
    // message then lives in part.state.output of tool_use events, never in the
    // assistant's own text.
    //
    // Tool output may only supply the signal when the reply carries no buddy
    // envelope of its own. Otherwise a quoted example envelope (a diff, a test
    // fixture, documentation) could override the actor's actual answer — e.g.
    // turn a deliberate `chat` into a false `break` confirmation.
    const replyHasOwnEnvelope = message.kind === 'break' || message.text !== output
    if (!replyHasOwnEnvelope && (kind === 'native_opencode' || kind === 'native_kimi')) {
      for (const event of parseJsonlBuffer(stdoutText)) {
        if (event.type === 'tool_use') {
          const part = event.part
          if (part && typeof part === 'object' && !Array.isArray(part)) {
            const state = (part as Record<string, unknown>).state
            if (state && typeof state === 'object' && !Array.isArray(state)) {
              const toolOutput = typeof (state as Record<string, unknown>).output === 'string'
                ? (state as Record<string, unknown>).output as string
                : undefined
              if (toolOutput) {
                const toolMessage = parseBuddyMessage(toolOutput.trim())
                if (toolMessage.kind === 'break') {
                  message = toolMessage
                  break
                }
              }
            }
          }
        }
      }
    }

    // If break was found in tool output but not in extracted text, prepend it
    // so completeActor's parseBuddyMessage call detects it (it finds the first match)
    if (message.kind === 'break' && parseBuddyMessage(output).kind !== 'break') {
      output = JSON.stringify({ type: 'break', content: message.content }) + '\n' + output
    }

    const normalized = JSON.stringify({
      type: message.kind === 'break' ? 'break' : 'chat',
      content: message.kind === 'break' ? (message.content ?? message.reason ?? '') : (message.text ?? '')
    })
    await writeFile(outputFile, normalized)
    return output
  }

  if (await fileExists(outputFile)) return readFile(outputFile, 'utf8')
  const extracted = extractActorOutput(parserActorForKind(actor, kind), stdoutText)
  return extracted || stdoutText
}

async function readOptionalText(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return ''
  }
}

export function exitErrorMessage(exitCode: number | null, signal: string | null): string {
  if (exitCode === null) {
    if (signal) return `Actor was killed by signal ${signal} (possible timeout)`
    return 'Actor exited unexpectedly (no exit code)'
  }
  return `Actor exited with code ${exitCode}`
}

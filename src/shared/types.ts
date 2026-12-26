export interface Task {
  task_id: string
  workspace_key: string
  task_dir: string
  status: TaskStatus
  updated_at: string
  repo_root: string
  round?: number
  active_run?: ActiveRun | null
  execution_mode?: ExecutionMode
  queue?: TaskQueueInfo
  created_at?: string
  archived_at?:string|null
  pending_confirmation?:boolean
}

export type TaskStatus =
  | 'QUEUED'
  | 'READY'
  | 'RUNNING_AGENT'
  | 'RUNNING_CLAUDE'
  | 'RUNNING_CODEX'
  | 'RUNNING_CURSOR'
  | 'RUNNING_AGY'
  | 'RUNNING_OPENCODE'
  | 'RUNNING_KIMI'
  | 'RUNNING_DSH'
  | 'RUNNING_WECODE_CLAUDE'
  | 'RUNNING_WECODE_CODEX'
  | 'RUNNING_WECODE_OPENCODE'
  | 'PINGING'
  | 'COUNTDOWN'
  | 'PAUSED'
  | 'FAILED'
  | 'DONE'
  | 'CANCELLED'

/** Per-project FIFO queue metadata attached to queued-execution tasks. */
export interface TaskQueueInfo {
  state: 'waiting' | 'active' | 'superseded'
  enqueued_at: string
  activated_at?: string
  activation_source?: 'automatic' | 'manual'
}

export type ExecutionMode = 'immediate' | 'queued'

export interface TaskSearchHit {
  task_id:string
  workspace_key:string
  field:'title'|'brief'|'transcript'
  snippet:string
  transcriptIndex?:number
}
export interface TaskSearchResult {hits:TaskSearchHit[];truncated:boolean}
export interface TaskDetail {
  task_id: string
  workspace_key: string
  state: TaskState
  settings: TaskSettings
  task_text: string
  context_text: string
  transcript: TranscriptEntry[]
  events: Event[]
  latest_failure: Failure | null
  log_revision?:string
}

export interface TaskUpdateCursor {
  createdAt:string
  logRevision?:string
  eventCount:number
  transcriptCount:number
  eventSignature:string
  transcriptSignature:string
}
export type TaskUpdate=TaskDetail&{reset:boolean}

export interface InstructionQueueItem {
  id: string
  content: string
  created_at: string
  attachments?: AttachmentMeta[]
}

export interface HealthCheckResult {
  actors: Record<string, 'pending' | 'running' | 'passed' | 'failed'>
  failed_actor?: string
  failed_reason?: string
}

export interface PlanItem {title:string;status:'pending'|'active'|'done'}
export interface ReportedPlan {actor:string;round:number;items:PlanItem[];source:'tool'|'text'}
export interface WorktreeSnapshot {capturedAt:string;head?:string;fileCount:number;files:Array<{path:string;status:string}>}
export interface TaskState {
  reported_plan?:ReportedPlan
  protocol_version?: string
  task_id?: string
  repo_root?: string
  status: TaskStatus
  round: number
  rounds_in_window?: number
  budget_start_round?: number
  pause_reason?: TaskPauseReason | null
  next_actor: string
  countdown?: Countdown | null
  active_run?: ActiveRun | null
  instruction_queue?: InstructionQueueItem[]
  actor_sessions?: Record<string, string>
  claude_session_id?: string | null
  codex_thread_id?: string | null
  cursor_session_id?: string | null
  agy_session_id?: string | null
  opencode_session_id?: string | null
  kimi_session_id?: string | null
  dsh_session_id?: string | null
  wecode_claude_session_id?: string | null
  wecode_codex_thread_id?: string | null
  wecode_opencode_session_id?: string | null
  context_hash?: string
  context_sent?: Record<string, boolean>
  event_seq?: number
  transcript_seq?: number
  consecutive_failures?: number
  last_error?: Failure | null
  created_at?: string
  updated_at?: string
  pending_break?: { actor?: string; round?: number } | null
  break_rejected_by?: { actor?: string; round?: number } | null
  latest_failure?: Failure | null
  retry_schedule?: RetrySchedule | null
  health_check?: HealthCheckResult | null
  compact_retries?: number
  execution_mode?: ExecutionMode
  queue?: TaskQueueInfo
  service_cleanup_pending?: boolean
  archived_at?:string|null
}

export interface Countdown {
  status: 'running' | 'paused' | 'elapsed' | 'skipped' | 'expired'
  remaining?: number
  started_at?: string
  after_actor?: string
  default_next_actor: string
  deadline?: string
}

export interface ActiveRun {
  run_id?: string
  actor: string
  started_at: string
  status?: 'running'
  session_id_before?: string | null
  session_id_after?: string | null
  retry_of?: string
}

export type TaskPauseReason = 'budget_rounds' | 'budget_time' | 'budget_tokens' | 'budget_usage_unknown' | 'stalled_dialogue'
export interface TaskRunBudget {
  max_rounds?: number
  max_seconds?: number
  max_tokens?: number
  detect_loops?: boolean
}
export interface TaskSettings {
  run_budget?: TaskRunBudget
  seed_actor_sessions?: Record<string,string>
  protocol_version: string
  flow_policy: string
  role_mode: string
  launchers: Record<string, Launcher>
  implementer_actor?: string
  reviewer_actor?: string
  max_consecutive_failures?: number
  seed_claude_session_id?: string
  seed_codex_thread_id?: string
  seed_cursor_session_id?: string
  seed_agy_session_id?: string
  seed_opencode_session_id?: string
  seed_kimi_session_id?: string
  seed_dsh_session_id?: string
  seed_wecode_claude_session_id?: string
  seed_wecode_codex_thread_id?: string
  seed_wecode_opencode_session_id?: string
}

export interface Launcher {
  protocol?: 'acp' | 'cli'
  command: string
  args?: string[]
  env: Record<string, string>
  timeout_seconds: number
  /** Per-task ACP model id selected in the create-task modal or composer. */
  model?: string
}

export interface AcpModelInfo {
  id: string
  name: string
}

export interface AcpModelList {
  error?: string
  models: AcpModelInfo[]
  currentModelId?: string
}

/** Optional task/launcher context so model queries do not guess from global settings. */
export interface ModelListContext {
  /** Explicit launcher (e.g. from task settings). Wins over global/inventory. */
  launcher?: Partial<Launcher> | null
  taskId?: string
  workspaceKey?: string
}

/** Pushed when a background model-catalog refresh replaces a stale list. */
export interface ModelCatalogUpdate {
  actor: string
  protocol: 'cli' | 'acp'
  list: AcpModelList
}

export interface AcpPreset {
  id: string
  name: string
  actor: string
  command: string
  args: string[]
  description: string
}

export interface TranscriptEntry {
  seq?:number
  role: (string & {}) | 'human' | 'claude' | 'codex' | 'cursor' | 'agy' | 'opencode' | 'kimi' | 'dsh' | 'wecode_claude' | 'wecode_codex' | 'wecode_opencode' | 'system'
  content: string
  ts: string
  round?: number
  meta?: Record<string, unknown>
}

export interface Event {
  seq: number
  task_id?: string
  type: string
  actor?: string
  ts: string
  run_id?: string
  payload: Record<string, unknown>
}

export type FailureCategory = 'quota' | 'rate_limit' | 'auth' | 'network' | 'timeout' | 'configuration' | 'unknown'
export interface RetrySchedule {
  id: string
  at: string
  failure_ts: string
  failure_run_id?: string
  actor?: string
}
export interface Failure {
  message: string
  actor?: string
  run_id?: string
  ts?: string
  output_file?: string
  event_file?: string
  category?: FailureCategory
  retry_at?: string
}

export interface HealthResponse {
  app: string
  version: string
  pid: number
  host: string
  port: number
}

export interface BootstrapResponse {
  version?: string
  repo_root: string
  data_root: string
  home_dir: string
  locale?: string
  workspace_key?: string
  tasks: Task[]
  global_settings?: GlobalSettings
}

export interface GlobalSettings {
  agent_management?: Record<string, import('./agents').AgentConfiguration>
  protocol_version?: string
  countdown_seconds?: number
  max_rounds?: number
  max_consecutive_failures?: number
  launchers?: Record<string, Launcher>
  seed_claude_session_id?: string
  seed_codex_thread_id?: string
  seed_cursor_session_id?: string
  seed_agy_session_id?: string
  seed_opencode_session_id?: string
  seed_kimi_session_id?: string
  seed_dsh_session_id?: string
  seed_wecode_claude_session_id?: string
  seed_wecode_codex_thread_id?: string
  seed_wecode_opencode_session_id?: string
  max_compact_retries?: number
  auto_generate_commit_message?: boolean
  system_notifications_enabled?: boolean
  max_upgrade_retries?: number
  custom_prompt?: string
}

export interface BuddyError {
  code: string
  message: string
  details?: unknown
  recoverable?: boolean
}

export interface TestLauncherResult {
  actor: string
  success: boolean
  phase: 'tool_check' | 'ping'
  error?: string
  sessionId?: string
  threadId?: string
  responsePreview?: string
  runId?: string
  durationMs?: number
  timedOut?: boolean
  exitCode?: number | null
  signal?: string | null
}

export interface GlobalAcpAdapterItem {
  installed: boolean
  binaryPath: string | null
  installCommand: string
}

export interface GlobalAcpAdaptersStatus {
  claude: GlobalAcpAdapterItem
  codex: GlobalAcpAdapterItem
}

export interface TaskEventEnvelope {
  workspace_key: string
  task_id: string
  event: Event
}

export interface CreateTaskInput {
  task_id: string
  repo_root?: string
  task_text?: string
  context_text?: string
  settings?: Record<string, unknown>
  execution_mode?: ExecutionMode
}

export interface CreateTaskResult {
  task: string
  path: string
  workspace_key: string
}

export interface StartTaskInput {
  actor?: string
  message?: string
  workspace_key?: string
}

export interface Attachment {
  id: string
  name: string
  category: 'image' | 'file'
  mimeType: string
  size: number
  previewUrl?: string
  bufferBase64?: string
  filePath?: string
}

export interface AttachmentMeta {
  path: string
  name: string
  mimeType: string
  size: number
}

export interface SendMessageInput {
  actor?: string
  message?: string
  workspace_key?: string
  attachments?: Attachment[]
  attachmentMeta?: AttachmentMeta[]
}

export interface CountdownInput {
  next_actor?: string
  workspace_key?: string
}

export interface RoundEventEntry {
  type: 'thinking' | 'text' | 'tool_use' | 'tool_result' | 'result'
  thinkingLength?: number
  text?: string
  toolName?: string
  toolInput?: Record<string, unknown>
  toolResultPreview?: string
  isError?: boolean
  durationMs?: number
  costUsd?: number
  model?: string
}

/** True only when every contributing round reported this counter. Numeric
 * totals retain the known subtotal when availability is false. */
export interface TokenAvailability {
  input: boolean
  output: boolean
  cache: boolean
}

export interface RoundEventSummary {
  credits?: number
  timeline?: import('./live-reply').LiveReply
  rawLogPath?:string
  modelSource?:'reported'|'inferred'
  tokenAvailability?: TokenAvailability
  runId: string
  events: RoundEventEntry[]
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  durationMs?: number
  costUsd?: number
  model?: string
}

export interface TaskActorStats {
  credits?: number
  creditsAvailable?: boolean
  costAvailable?:boolean
  modelSource?:'reported'|'inferred'
  tokenAvailability?: TokenAvailability
  actor: string
  model?: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  durationMs: number
  costUsd?: number
  rounds: number
}

export interface TaskStatsRange {afterRound?:number;throughRound?:number}
export interface TaskStats {
  totalCredits?: number
  creditsAvailable?: boolean
  costAvailable?:boolean
  tokenAvailability?: TokenAvailability
  actors: TaskActorStats[]
  totalInputTokens: number
  totalOutputTokens: number
  totalCacheReadTokens: number
  totalDurationMs: number
  totalCostUsd?: number
  totalRounds: number
}

export type GitFileStatusCode = 'M' | 'A' | 'D' | 'R' | 'C' | 'U' | '?'

export interface GitFileStatus {
  path: string
  status: GitFileStatusCode
  insertions: number
  deletions: number
}

export interface GitDiffStats {
  filesChanged: number
  insertions: number
  deletions: number
  summary: string
  files?: GitFileStatus[]
}

export interface GitRemote {
  name: string
  url: string
}

/** 当前本地分支的默认跟踪目标 (remote + 目标分支), 不含 refs/heads/ 前缀。 */
export interface GitUpstream {
  remote: string
  branch: string
}

export interface GitStatusResult {
  branch: string
  diff: GitDiffStats | null
  staged: GitDiffStats | null
  untracked: number
  files: GitFileStatus[]
  remotes: GitRemote[]
  /** 当前分支的 Git upstream; 无当前分支、分离 HEAD 或未配置时为 null。 */
  upstream: GitUpstream | null
}

export type GitPushStatus = 'not_requested' | 'pushed' | 'failed'

export interface GitCommitPushResult {
  commitHash: string
  pushStatus: GitPushStatus
  remote: string | null
  upstreamCreated: boolean
  pushError: string | null
}

/**
 * 独立“推送已有提交”入口的远端可推性状态。
 * - ahead: 本地领先, 远端未领先
 * - up_to_date: 本地与远端同步
 * - behind: 仅落后
 * - diverged: 双方都有各自提交
 * - new_branch: 远端尚无目标分支, 首次推送
 * - unavailable: 无有效 HEAD / 分离 HEAD 等不可推送情形
 *
 * 注意: fetch 本身失败不映射为某个 state, 而是让查询抛错,
 * 由调用方呈现“检查远端状态失败”而非伪装成可推送或已同步。
 */
export type GitPushAvailabilityState =
  | 'ahead'
  | 'up_to_date'
  | 'behind'
  | 'diverged'
  | 'new_branch'
  | 'unavailable'

/** 一条尚未推送的本地提交: 7 位短 SHA 与完整标题 (subject)。 */
export interface GitPendingCommit {
  hash: string
  subject: string
}

export interface GitPushAvailability {
  state: GitPushAvailabilityState
  remote: string
  branch: string
  ahead: number
  behind: number
  /**
   * 仅 ahead 时为 `<remote-ref>..HEAD` 范围内、从旧到新的本地独有提交;
   * 其余状态 (含 new_branch/同步/落后/分叉/不可用) 一律为 []。
   * 解析失败时让 getGitPushAvailability() 抛错, 不返回部分列表。
   */
  pendingCommits: GitPendingCommit[]
  /** 本次推送是否会在成功后建立 upstream (仅无 upstream 的非分离 HEAD 首次推送为 true)。 */
  upstreamCreatedOnPush: boolean
}

/** 独立推送结果: 只推当前 HEAD, 不产生新提交、不改动工作区。 */
export interface GitPushResult {
  pushStatus: 'pushed' | 'failed'
  remote: string
  upstreamCreated: boolean
  pushError: string | null
}

export interface CliInstallStatus {
  installed: boolean
  commandPath: string | null
  wrapperPath: string
  inPath: boolean
  shellProfileUpdated?: boolean
  shellProfilePath?: string | null
}

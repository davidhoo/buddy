import { lstat, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { JsonlCache } from './jsonl-cache'
import { normalizeTokenUsage } from './token-usage'

type RecordValue = Record<string, unknown>
const object = (v: unknown): RecordValue =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as RecordValue : {}
const id = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 256 ? v : undefined
const amount = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined

// CodeBuddy can report cache_read_input_tokens: 0 even when the prompt
// details report a cache hit. These counters overlap, never add them.
function counters(raw: RecordValue, message: RecordValue = {}) {
  const tokens = normalizeTokenUsage(raw)
  const fallback = normalizeTokenUsage(message)
  const details = Array.isArray(raw.inputTokensDetails) ? raw.inputTokensDetails : [raw.inputTokensDetails]
  const cached = [...details.map(detail => object(detail).cached_tokens), tokens.cache, fallback.cache, object(raw.prompt_tokens_details).cached_tokens,
    raw.prompt_cache_hit_tokens, raw.cached_tokens].map(amount).filter(v => v != null)
  return {
    input: tokens.input ?? fallback.input,
    output: tokens.output ?? fallback.output,
    cache: cached.length ? Math.max(...cached) : undefined,
    credit: amount(raw.credit)
  }
}
type Counters = ReturnType<typeof counters>
type Call = { request: string; message: string; usage: Counters; normalized?: boolean }
type HistoryCall = Call & { session: string; time: number; model?: string; stage?: boolean }
export type UsageWindow = { runId: string; start: number; end: number }

export class CodeBuddyUsage {
  private calls = new Map<string, Call>()
  private credits = new Map<string, number>()
  private model?: string

  // Updates are snapshots. Without a message ID, keep one snapshot rather
  // than inventing a new model call on every notification.
  observe(meta: RecordValue) {
    const requestId = id(meta['codebuddy.ai/requestId'])
    const conversationRequestId = id(meta['codebuddy.ai/conversationRequestId'])
    const request = requestId ?? conversationRequestId
    const message = id(meta['codebuddy.ai/messageId'])
    const raw = object(meta.usage)
    const requestCredits = object(meta['codebuddy.ai/requestCredits'])
    const credit = (requestId != null ? amount(requestCredits[requestId]) : undefined)
      ?? (conversationRequestId != null ? amount(requestCredits[conversationRequestId]) : undefined)
    if (request && credit != null) {
      this.credits.set(request, Math.max(credit, this.credits.get(request) ?? 0))
    }
    if (Object.keys(raw).length) {
      this.add({
        request: request ?? '', message: message ?? '', usage: counters(raw),
        normalized: raw.inputTokens != null && raw.prompt_tokens == null
      })
    }
  }

  private add(call: Call) {
    const key = JSON.stringify([call.request, call.message])
    const previous = this.calls.get(key)
    const prev = previous?.usage
    const usage = { ...call.usage }
    for (const name of ['input', 'output', 'cache', 'credit'] as const) {
      usage[name] ??= prev?.[name]
    }
    this.calls.set(key, { ...call, usage, normalized: call.normalized && (!previous || previous.normalized) })
  }

  // ACP frames may be coalesced or use different IDs than the session
  // transcript. Reconcile totals per counter; never concatenate the two feeds.
  totals(history?: CodeBuddyUsage) {
    const live = this.sum()
    const local = history?.sum()
    if (!local) return live
    return {
      input: local.input ?? live.input, output: local.output ?? live.output,
      cache: local.cache ?? live.cache, model: local.model,
      credits: local.credits == null ? live.credits : Math.max(local.credits, live.credits ?? 0)
    }
  }

  // CodeBuddy 2.192 emits two representations for the same model call:
  // inputTokens first, then prompt_tokens with a different message ID.
  // Match one of each kind per request and count pair. Two genuine calls
  // with identical counters must still contribute twice.
  private uniqueCalls() {
    const calls = Array.from(this.calls.values(), call => ({ ...call, usage: { ...call.usage } }))
    const identified = new Set(calls.filter(c => c.message).map(c => c.request))
    const visible = calls.filter(c => c.message || (!identified.has(c.request) && (c.request !== '' || !identified.size)))
    const signature = (c: Call) => JSON.stringify([c.request, c.usage.input, c.usage.output])
    const raw = new Map<string, Call[]>()
    for (const call of visible) {
      if (call.normalized || call.usage.input == null || call.usage.output == null) continue
      const key = signature(call)
      const matches = raw.get(key) ?? []
      matches.push(call)
      raw.set(key, matches)
    }
    return visible.flatMap(call => {
      if (!call.normalized) return [call]
      const candidates = raw.get(signature(call))
      if (!candidates?.length) return [call]
      const exactIndex = call.usage.cache != null
        ? candidates.findIndex(c => c.usage.cache === call.usage.cache)
        : -1
      const [pair] = candidates.splice(exactIndex >= 0 ? exactIndex : 0, 1)
      if (call.usage.cache != null) pair.usage.cache = Math.max(call.usage.cache, pair.usage.cache ?? 0)
      pair.usage.credit ??= call.usage.credit
      return []
    })
  }

  private sum() {
    const unique = this.uniqueCalls()
    const models = unique.filter(c => c.usage.input != null || c.usage.output != null || c.usage.cache != null)
    const total = (key: 'input' | 'output' | 'cache') => models.length && models.every(c => c.usage[key] != null)
      ? models.reduce((sum, c) => sum + c.usage[key]!, 0) : undefined
    const credits = new Map<string, number>()
    for (const { request, usage } of unique) {
      if (usage.credit != null) credits.set(request, (credits.get(request) ?? 0) + usage.credit)
    }
    for (const [request, snapshot] of this.credits) {
      credits.set(request, Math.max(snapshot, credits.get(request) ?? 0))
    }
    return {
      input: total('input'), output: total('output'), cache: total('cache'), model: this.model,
      credits: credits.size ? Math.round([...credits.values()].reduce((sum, v) => sum + v, 0) * 100) / 100 : undefined
    }
  }

  static fromHistory(records: HistoryCall[]) {
    const result = new CodeBuddyUsage()
    for (const record of records) {
      result.add(record)
      if (record.model && /^[a-zA-Z0-9_./:-]{1,128}$/.test(record.model)) result.model = record.model
    }
    return result
  }
}

// Cache only usage metadata. Tool results and conversation text never enter
// Buddy's event log or the parsed usage cache.
const sessions = new JsonlCache<HistoryCall>(line => {
  const row = object(JSON.parse(line))
  const data = object(row.providerData)
  const session = id(row.sessionId)
  const request = id(data.conversationRequestId)
  const stage = row.type === 'credit-usage' && id(data.stageId)
  const message = stage ? 'stage:' + stage : id(data.messageId)
  const time = amount(row.timestamp) ?? Date.parse(String(row.timestamp))
  if (!session || !request || !message || !Number.isFinite(time)) return []
  const usage = stage ? counters({ credit: data.credit })
    : counters(object(data.rawUsage), object(object(row.message).usage ?? data.usage))
  if (Object.values(usage).every(v => v == null)) return []
  return [{ session, time, message, request, usage, model: id(data.requestModelId), stage: Boolean(stage) }]
})

export async function readCodeBuddyRounds(sessionId: string | undefined, windows: UsageWindow[], configDir?: string) {
  const result = new Map<string, CodeBuddyUsage>()
  if (!sessionId || !/^[A-Za-z0-9_-]{1,200}$/.test(sessionId) || !windows.length) return result
  const root = join(configDir || process.env.CODEBUDDY_CONFIG_DIR || join(homedir(), '.codebuddy'), 'projects')
  try {
    // Session folders are based on the launch cwd and may differ from repo_root.
    const projects = await readdir(root, { withFileTypes: true })
    const directories = [root, ...projects.filter(p => p.isDirectory()).map(p => join(root, p.name))]
    const matches = await Promise.all(directories.map(async dir => {
      const file = join(dir, sessionId + '.jsonl')
      return (await lstat(file).catch(() => undefined))?.isFile() ? file : undefined
    }))
    const paths = matches.filter(p => p != null)
    if (paths.length !== 1) return result
    const requests = new Map<string, HistoryCall[]>()
    for (const call of await sessions.read(paths[0])) {
      if (call.session !== sessionId) continue
      const group = requests.get(call.request) ?? []
      group.push(call)
      requests.set(call.request, group)
    }
    const byRun = new Map<string, HistoryCall[]>()
    for (const group of requests.values()) {
      const calls = group.filter(c => !c.stage)
      const primary = calls.length ? calls : group
      const hits = windows.filter(w => primary.every(c => c.time >= w.start && c.time < w.end))
      if (hits.length !== 1) continue
      const target = hits[0]
      const invalidStage = group.some(c =>
        c.stage && (c.time < target.start || windows.some(w => w !== target && c.time >= w.start && c.time < w.end)))
      const kept = invalidStage ? calls : group
      if (!kept.length) continue
      const records = byRun.get(target.runId) ?? []
      for (const call of kept) records.push(call)
      byRun.set(target.runId, records)
    }
    for (const [run, records] of byRun) result.set(run, CodeBuddyUsage.fromHistory(records))
  } catch { /* optional local history is unavailable */ }
  return result
}

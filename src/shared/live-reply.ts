export interface LiveAction {
  id?: string
  /** UI identity, never a guessed upstream tool-call id. */
  key?: string
  label: string
  status: 'running' | 'done' | 'error' | 'notice'
  target?: string
  toolKind?: 'command' | 'file' | 'search' | 'other'
  input?: string
  output?: string
  outputTruncated?: boolean
  startedAt?: number
  finishedAt?: number
  durationMs?: number
  durationSource?: 'reported' | 'observed'
  exitCode?: number
}

export type LiveSegment =
  | { kind: 'text'; key: string; text: string }
  | { kind: 'action'; key: string; actionKey: string }

export type LiveChange =
  | { kind: 'start'; incremental: boolean }
  | { kind: 'append' | 'replace'; text: string }
  | { kind: 'block'; id: string; text: string }
  | { kind: 'action'; action: LiveAction }

export interface LiveReply {
  attempt: number
  seq: number
  text: string
  incremental: boolean
  receivedDelta?: boolean
  truncated?: boolean
  actionsTruncated?: boolean
  actions: LiveAction[]
  /** Optional for snapshots from an older running main process. */
  segments?: LiveSegment[]
}

export interface LivePatch {
  attempt: number
  seq: number
  change: LiveChange
}

const MAX_TEXT = 262144
const MAX_ACTIONS = 100
const MAX_OUTPUT = 524288
const MAX_SEGMENTS = 400

function legacySegments(reply: LiveReply): LiveSegment[] {
  return [
    ...reply.actions.map((a, i): LiveSegment => ({ kind: 'action', key: a.key ?? a.id ?? 'legacy-'+i, actionKey: a.key ?? a.id ?? 'legacy-'+i })),
    ...(reply.text ? [{ kind: 'text', key: 'legacy-text', text: reply.text } as LiveSegment] : [])
  ]
}

export function getLiveSegments(reply: LiveReply): LiveSegment[] {
  return reply.segments ?? legacySegments(reply)
}

export function liveActionKey(action: LiveAction, index: number): string {
  return action.key ?? action.id ?? 'legacy-'+index
}

function appendText(segments: LiveSegment[], text: string, key: string): LiveSegment[] {
  if (!text) return segments
  const last = segments.at(-1)
  if (last?.kind === 'text' && !last.key.startsWith('block:')) {
    return [...segments.slice(0, -1), { ...last, text: last.text + text }]
  }
  return [...segments, { kind: 'text', key, text }]
}

function capText(segments: LiveSegment[]): { segments: LiveSegment[]; truncated: boolean } {
  let excess = segments.reduce((amount, s) => amount + (s.kind === 'text' ? s.text.length : 0), 0) - MAX_TEXT
  if (excess <= 0) return { segments, truncated: false }
  const result: LiveSegment[] = []
  for (const s of segments) {
    if (s.kind !== 'text' || excess <= 0) { result.push(s); continue }
    const trim = Math.min(excess, s.text.length)
    excess -= trim
    if (trim < s.text.length) result.push({ ...s, text: s.text.slice(trim) })
  }
  return { segments: result, truncated: true }
}

function mergeAction(previous: LiveAction | undefined, incoming: LiveAction, key: string): LiveAction {
  const terminal = previous?.status === 'done' || previous?.status === 'error'
  const status = terminal && (incoming.status === 'running'||incoming.status === 'notice') ? previous!.status : incoming.status
  const merged = { ...previous, ...incoming, key, status, label: previous?.label && previous.label !== 'Tool' ? previous.label : incoming.label }
  if (previous?.input && (incoming.input === '{}' || !incoming.input)) merged.input = previous.input
  if (previous?.startedAt != null) merged.startedAt = previous.startedAt
  if (incoming.durationMs == null && previous?.durationMs != null) {
    merged.durationMs = previous.durationMs; merged.durationSource = previous.durationSource
  }
  if (merged.durationMs == null && merged.startedAt != null && merged.finishedAt != null && merged.finishedAt >= merged.startedAt) {
    merged.durationMs = merged.finishedAt - merged.startedAt; merged.durationSource = 'observed'
  }
  return merged
}

function finish(base: LiveReply, seq: number, actions: LiveAction[], segments: LiveSegment[], receivedDelta: boolean): LiveReply {
  const actionsTruncated = !!base.actionsTruncated || actions.length > MAX_ACTIONS
  actions = actions.slice(-MAX_ACTIONS)
  let outputSize = actions.reduce((n, a) => n + (a.output?.length ?? 0), 0)
  if (outputSize > MAX_OUTPUT) {
    actions = actions.map(a => {
      if (!a.output || outputSize <= MAX_OUTPUT) return a
      const trim = Math.min(a.output.length, outputSize - MAX_OUTPUT)
      outputSize -= trim
      return { ...a, output: a.output.slice(0, a.output.length - trim) || undefined, outputTruncated: true }
    })
  }
  const keys = new Set(actions.map(liveActionKey))
  segments = segments.filter(s => s.kind === 'text' || keys.has(s.actionKey))
  const capped = capText(segments)
  segments = capped.segments
  const segmentsTruncated=segments.length > MAX_SEGMENTS
  if (segmentsTruncated) segments = segments.slice(-MAX_SEGMENTS)
  const used = new Set(segments.filter((s): s is Extract<LiveSegment,{kind:'action'}> => s.kind === 'action').map(s => s.actionKey))
  actions = actions.filter((a,i) => used.has(liveActionKey(a,i)))
  const text = segments.map(s => s.kind === 'text' ? s.text : '').join('')
  return { ...base, seq, text, actions, segments, receivedDelta, incremental: receivedDelta || (!text && base.incremental),
    truncated: !!base.truncated || capped.truncated || segmentsTruncated, actionsTruncated: actionsTruncated || segmentsTruncated }
}

export function applyLivePatch(prev: LiveReply | undefined, patch: LivePatch): LiveReply {
  const { attempt, seq, change } = patch
  if (prev && (attempt < prev.attempt || (attempt === prev.attempt && seq <= prev.seq))) return prev
  const base: LiveReply = prev && prev.attempt === attempt ? prev :
    { attempt, seq: 0, text: '', incremental: false, actions: [], segments: [] }
  if (change.kind === 'start') return { ...base, seq, incremental: change.incremental }
  let segments = getLiveSegments(base)
  let actions = base.actions
  if (change.kind === 'action') {
    const incoming = change.action
    const key = incoming.id ? 'call:'+incoming.id : 'notice:'+seq
    const index = incoming.id ? actions.findIndex(a => a.id === incoming.id) : -1
    actions = actions.slice()
    if (index < 0) {
      actions.push(mergeAction(undefined,incoming,key))
      segments = [...segments, {kind:'action', key, actionKey:key}]
    } else actions[index] = mergeAction(actions[index],incoming,liveActionKey(actions[index],index))
    return finish(base,seq,actions,segments,!!base.receivedDelta)
  }
  if (change.kind === 'append') segments = appendText(segments,change.text,'text:'+seq)
  else if (change.kind === 'block') {
    const key = 'block:'+change.id
    const index = segments.findIndex(s => s.kind === 'text' && s.key === key)
    segments = index < 0 ? [...segments,{kind:'text',key,text:change.text}] :
      segments.map((s,i) => i === index ? {kind:'text',key,text:change.text} : s)
  } else {
    // Cumulative snapshots: keep interleaving if the new body extends what is
    // already displayed. Otherwise replace the last contiguous snapshot.
    if (change.text.startsWith(base.text)) segments=appendText(segments,change.text.slice(base.text.length),'text:'+seq)
    else {
      const lastText=segments.map(s=>s.kind).lastIndexOf('text')
      if(lastText>=0 && segments.filter(s=>s.kind==='text').length===1)
        segments=segments.map((s,i)=>i===lastText?{kind:'text',key:s.key,text:change.text}:s)
      else segments=[...segments,{kind:'text',key:'text:'+seq,text:change.text}]
    }
  }
  return finish(base,seq,actions,segments,change.kind==='append'||!!base.receivedDelta)
}

/** Reconcile a durable final reply without showing another copy of cumulative
 * chunks. Earlier independently displayed commentary and tool positions stay. */
export function reconcileTimeline(reply: LiveReply, finalText: string): LiveReply {
  if (!finalText || reply.text === finalText || reply.text.endsWith(finalText)) return reply
  const segments=getLiveSegments(reply)
  if (finalText.startsWith(reply.text)) return applyLivePatch(reply,{attempt:reply.attempt,seq:reply.seq+1,change:{kind:'replace',text:finalText}})
  const lastText=segments.map(s=>s.kind).lastIndexOf('text')
  const last=segments[lastText]
  if (last?.kind==='text' && (finalText.startsWith(last.text)||last.text.startsWith(finalText))) {
    const updated=segments.map((s,i)=>i===lastText?{kind:'text' as const,key:s.key,text:finalText}:s)
    return finish(reply,reply.seq,reply.actions,updated,!!reply.receivedDelta)
  }
  return finish(reply,reply.seq,reply.actions,[...segments,{kind:'text',key:'final',text:finalText}],!!reply.receivedDelta)
}

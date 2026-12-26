import { applyLivePatch, type LiveAction, type LiveChange, type LiveReply } from '../../shared/live-reply'
import type { BuddyEventBus } from './events'
import { parseActorLine, parseBuddyMessage } from './parsers'
import { redactSensitiveText } from './redact'

// Decode only the string value in the Buddy envelope. The runner still owns
// final parsing and dual-break decisions. Never infer a break from partial JSON.
export class BodyDecoder {
  private pending = ''
  private mode: 'prefix' | 'plain' | 'content' | 'tail' | 'closed' = 'prefix'
  private high = ''

  get inEnvelope() { return this.mode === 'content' }

  push(chunk: string, protocol: 'cli' | 'acp' = 'cli'): string {
    if (this.mode === 'closed') return ''
    this.pending += chunk
    if (this.mode === 'prefix') {
      const start = this.pending.trimStart()
      if (!start || ['type=break', '\x60\x60\x60json'].some(s => s.startsWith(start.toLowerCase()))) return ''
      if (start.startsWith('type=break')) return ''
      const json = start.replace(/^\x60{3}(?:json)?\s*/i, '')
      if (!json) return ''
      if (json.startsWith('{')) {
        const header = json.match(/^\{\s*(?:"type"\s*:\s*"(?:chat|break)"\s*,\s*)?"content"\s*:\s*"/)
        if (!header) {
          if (this.pending.length > 4096) { this.pending = ''; this.mode = 'closed' }
          return ''
        }
        this.pending = json.slice(header[0].length)
        this.mode = 'content'
      } else this.mode = 'plain'
    }
    let text = this.high
    this.high = ''
    if (this.mode === 'plain') {
      text += this.pending
      this.pending = ''
    } else {
      let i = 0
      while (i < this.pending.length) {
        if (this.mode === 'tail') {
          // A subsequent ACP message may start in this same chunk. Never
          // resume on trailing prose, metadata or a quoted JSON example.
          const tail = this.pending.slice(i)
          const next = tail.match(/^\s*\}\s*\{\s*"type"\s*:\s*"(?:chat|break)"\s*,\s*"content"\s*:\s*"/)
          if (!next) {
            if (tail.length > 4096) { this.mode = 'closed'; i = this.pending.length }
            break
          }
          i += next[0].length
          this.mode = 'content'
          continue
        }
        const ch = this.pending[i]
        if (ch === '"') {
          if (protocol === 'cli') { this.mode = 'closed'; i = this.pending.length; break }
          this.mode = 'tail'
          i++
          continue
        }
        if (ch !== '\\') { text += ch; i++; continue }
        const end = i + (this.pending[i + 1] === 'u' ? 6 : 2)
        if (end > this.pending.length) break
        try { text += JSON.parse('"' + this.pending.slice(i, end) + '"') }
        catch { this.mode = 'closed'; i = this.pending.length; break }
        i = end
      }
      this.pending = this.pending.slice(i)
    }
    if (/[\uD800-\uDBFF]$/.test(text)) {
      this.high = text.slice(-1)
      return text.slice(0, -1)
    }
    return text
  }
}

const object = (value: unknown): Record<string, any> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : undefined
const text = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined
const number = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined

function safePreview(value: unknown, max: number): { value?: string; truncated: boolean } {
  if (value == null) return { truncated: false }
  try {
    const raw = typeof value === 'string' ? value : JSON.stringify(value, (key, v) =>
      /password|passwd|secret|api.?key|authorization|cookie|access.?token|refresh.?token|private.?key/i.test(key) ? '[REDACTED]' : v, 2)
    if (!raw || raw === '{}') return { truncated: false }
    const safe = redactSensitiveText(raw).replace(/(\b(?:password|passwd|api[_-]?key|authorization|access[_-]?token|refresh[_-]?token)\s*[:=]\s*)[^\s,;]+/gi,'$1[REDACTED]')
    return { value: safe.slice(0,max), truncated: safe.length > max }
  } catch { return { truncated: false } }
}

function outputText(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const texts = value.map(v => text(object(v)?.text) ?? (typeof v === 'string' ? v : '')).filter(Boolean)
    if (texts.length) return texts.join('\n')
  }
  return undefined
}

function commandExit(value: unknown): number | undefined {
  const raw = outputText(value)
  if (!raw) return undefined
  const matches = [...raw.matchAll(/^\s*(?:Command\s+exited\s+with\s+code|Exit\s+code)\s*[:=]?\s*(-?\d+)\s*\.?\s*$/gim)]
  return matches.length ? Number(matches.at(-1)![1]) : undefined
}

function classify(label: string, params: unknown): Pick<LiveAction,'toolKind'|'target'> {
  const p=object(params) ?? {}
  const command = p.CommandLine ?? p.Command ?? p.command ?? p.cmd
  const path = p.AbsolutePath ?? p.DirectoryPath ?? p.SearchDirectory ?? p.SearchPath ?? p.TargetFile ?? p.FilePath ?? p.Path ?? p.file_path ?? p.path ?? p.file
  const query = p.Query ?? p.query ?? p.Pattern ?? p.pattern
  const commandKind = /command|(?:^|_)shell|bash|terminal|exec/i.test(label)
  const rawTarget = commandKind ? (command ?? (typeof params === 'string' ? params : undefined)) : path ?? query ?? command
  const target = typeof rawTarget === 'string' ? safePreview(rawTarget,512).value : undefined
  const toolKind = commandKind || typeof command === 'string' ? 'command' : /search|grep|glob|find/i.test(label) ? 'search' : /file|read|edit|write|patch/i.test(label) || typeof path === 'string' ? 'file' : 'other'
  return { toolKind, ...(target ? {target} : {}) }
}

function statusFrom(phase: unknown, exitCode?: number): LiveAction['status'] {
  const value=String(phase ?? '').toLowerCase()
  if (exitCode != null && exitCode !== 0 || ['failed','error','cancelled','canceled','aborted','failure'].includes(value)) return 'error'
  if (['completed','complete','done','success','succeeded'].includes(value)) return 'done'
  if (['started','running','active','in_progress','in-progress','pending','queued'].includes(value)) return 'running'
  return 'notice'
}

function reportedDuration(...values: unknown[]): number | undefined {
  for (const value of values) if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value
  return undefined
}

export class LiveRun {
  private decoder = new BodyDecoder()
  private seq = 0
  private boundary = false
  private partialMessage = false
  private snapshot?: LiveReply
  private claudeToolParts = new Map<number, {id:string; name:string; json:string}>()
  private claudeMessage?: string

  constructor(
    private readonly events: BuddyEventBus,
    private readonly workspace_key: string,
    private readonly task_id: string,
    private readonly run_id: string,
    private readonly actor: string,
    private readonly attempt: number,
    private readonly signal: AbortSignal,
    incremental: boolean,
    private readonly clock: () => number | undefined = Date.now
  ) { this.emit({ kind: 'start', incremental }) }

  current() { return this.snapshot }

  private emit(change: LiveChange) {
    if (this.signal.aborted) return
    const patch = { attempt: this.attempt, seq: ++this.seq, change }
    this.snapshot = applyLivePatch(this.snapshot, patch)
    const text = 'text' in change ? change.text : change.kind === 'action' ? change.action.label : ''
    this.events.publish({
      workspace_key: this.workspace_key, task_id: this.task_id,
      event: {
        seq: patch.seq, type: 'actor.stdout', actor: this.actor, run_id: this.run_id,
        ts: new Date().toISOString(),
        payload: { text, stream: change.kind === 'append' ? 'delta' : 'line', patch }
      }
    })
  }

  action(label: string, status: LiveAction['status'], id?: string, detail?: unknown, metadata: Partial<LiveAction> = {}) {
    if (status !== 'notice') this.boundary = true
    const when=this.clock()
    const terminal=status==='done'||status==='error'
    const preview=safePreview(detail,terminal?16384:4096)
    const inferred = !terminal ? classify(label,detail) : {}
    this.emit({ kind: 'action', action: {
      ...inferred,
      label: redactSensitiveText(label).slice(0, 200), status, id: id || undefined,
      ...(when != null ? (terminal ? {finishedAt:when} : status==='running' ? {startedAt:when} : {}) : {}),
      ...(preview.value ? (terminal ? {output:preview.value,outputTruncated:preview.truncated} : {input:preview.value}) : {}),
      ...metadata
    } })
  }

  tool(label: string, status: LiveAction['status'], id: string | undefined, input: unknown, output: unknown, durationMs?: number, exitCode?: number) {
    const prior=id?this.snapshot?.actions.find(a=>a.id===id):undefined
    const inferred=classify(label,input)
    const classification={...inferred, ...(inferred.toolKind==='other'&&prior?.toolKind?{toolKind:prior.toolKind}:{}), ...(!inferred.target&&prior?.target?{target:prior.target}:{})}
    const param=safePreview(input,4096), result=safePreview(outputText(output) ?? output,16384)
    const commandStatus=classification.toolKind==='command' && exitCode==null ? commandExit(output) : exitCode
    const effective=commandStatus!=null&&commandStatus!==0?'error':status
    this.action(label,effective,id,undefined,{
      ...classification,
      ...(param.value?{input:param.value}:{}),
      ...(result.value?{output:result.value,outputTruncated:result.truncated}:{}),
      ...(durationMs!=null?{durationMs,durationSource:'reported' as const}:{}),
      ...(commandStatus!=null?{exitCode:commandStatus}:{})
    })
  }

  private block(raw: string, id?: string) {
    const answer=parseBuddyMessage(raw)
    const visible=answer.kind==='break'?answer.content:answer.text
    if (!visible) return
    if(id) this.emit({kind:'block',id,text:visible})
    else this.replace(raw)
  }

  delta(chunk: string, protocol: 'cli' | 'acp' = 'cli') {
    if (!chunk) return
    if (this.boundary) {
      if (!this.decoder.inEnvelope) this.decoder = new BodyDecoder()
      this.boundary = false
    }
    const text = this.decoder.push(chunk, protocol)
    if (text) this.emit({ kind: 'append', text })
  }

  // A complete block is a snapshot, never a list of fabricated deltas.
  private replace(raw: string) {
    const answer = parseBuddyMessage(raw)
    const text = answer.kind === 'break' ? answer.content : answer.text
    if (text && text !== this.snapshot?.text) this.emit({ kind: 'replace', text })
  }

  line(parser: string, line: string) {
    let event
    try { event = JSON.parse(line) } catch { return }
    if (!event || typeof event !== 'object') return
    if (event.type === 'acp.tool_use') {
      this.tool(String(event.toolName??event.name??'Tool'),'running',text(event.id),event.toolInput??event.input,undefined)
      return
    }
    if (event.type === 'acp.tool_result') {
      this.tool('Tool',event.isError?'error':'done',text(event.id),undefined,event.toolResultPreview??event.result)
      return
    }
    if (parser === 'claude') {
      const part = event.event
      if (event.type === 'stream_event') {
        if (part?.type === 'message_start') {
          this.partialMessage = false; this.claudeToolParts.clear()
          this.claudeMessage=text(part.message?.id)
        }
        if (part?.type === 'content_block_delta' && part.delta?.type === 'text_delta' && typeof part.delta.text === 'string') {
          this.partialMessage = true
          this.delta(part.delta.text)
        }
        if (part?.type === 'content_block_start' && part.content_block?.type === 'tool_use') {
          const block=part.content_block
          this.tool(String(block.name),'running',text(block.id),block.input,undefined)
          if(typeof part.index==='number'&&typeof block.id==='string')
            this.claudeToolParts.set(part.index,{id:block.id,name:String(block.name),json:''})
        }
        if (part?.type === 'content_block_delta' && part.delta?.type === 'input_json_delta') {
          const current=this.claudeToolParts.get(part.index)
          if(current&&typeof part.delta.partial_json==='string')current.json+=part.delta.partial_json
        }
        if(part?.type==='content_block_stop'){
          const current=this.claudeToolParts.get(part.index)
          if(current?.json)try{this.tool(current.name,'running',current.id,JSON.parse(current.json),undefined)}catch{}
          this.claudeToolParts.delete(part.index)
        }
        return
      }
      if (!Array.isArray(event.message?.content)) return
      for (const [index,block] of event.message.content.entries()) {
        if (block?.type === 'tool_result') this.tool('Tool',block.is_error?'error':'done',text(block.tool_use_id),undefined,block.content)
        if (event.type !== 'assistant') continue
        if (block?.type === 'tool_use') this.tool(String(block.name),'running',text(block.id),block.input,undefined)
        if (block?.type === 'text' && !this.partialMessage && typeof block.text === 'string') {
          const id=text(event.message?.id)??this.claudeMessage
          this.block(block.text,id? 'claude:'+id+':'+index:undefined)
        }
      }
      return
    }
    if (parser === 'codex') {
      const item = event.item
      if (item?.type === 'agent_message' && typeof item.text === 'string') this.block(item.text,text(item.id))
      if (item?.type === 'command_execution' || item?.type === 'file_change' || item?.type === 'mcp_tool_call' || item?.type === 'web_search') {
        const label=String(item.tool ?? item.type)
        const args=item.type==='command_execution'?{command:item.command}:item.type==='file_change'?{path:item.changes?.map((c:any)=>c.path).filter(Boolean).join(', ')}:item.arguments??item.query
        const exitCode=number(item.exit_code)
        const status=statusFrom(item.status??(event.type==='item.completed'?'done':'running'),exitCode)
        this.tool(label,status,text(item.id),args,item.aggregated_output??item.output??item.result,reportedDuration(item.duration_ms),exitCode)
      }
      return
    }
    if(parser==='agy'&&event.event==='step_update'&&event.step_update?.step_type==='tool'){
      const step=event.step_update, info=object(step.tool_info)??{}
      const label=String(step.tool_name??info.name??'Tool')
      const index=step.step_index
      const id=typeof index==='number'||typeof index==='string'?'agy:'+String(index):undefined
      const args=info.parameters??step.arguments
      const result=info.output??step.result
      const exit=number(info.exit_code)??number(step.exit_code)??commandExit(result)
      const duration=number(step.duration_seconds)
      this.tool(label,statusFrom(step.state??step.status,exit),id,args,result,duration==null?undefined:duration*1000,exit)
      return
    }
    const parsed = parseActorLine(parser, line)
    if (parsed.noise || !parsed.text) return
    if (parsed.tool) {
      const cursorTool = parser === 'cursor' && event.tool_call && typeof event.tool_call === 'object'
        ? Object.entries(event.tool_call)[0] : undefined
      const call = cursorTool?.[1] as Record<string, unknown> | undefined
      const label = cursorTool?.[0].replace(/ToolCall$/, '') ?? event.part?.tool ?? event.step_update?.tool_name ?? event.name ?? parsed.text.split(' ')[1] ?? 'Tool'
      const id = event.call_id ?? event.tool_call_id ?? event.part?.callID ?? event.step_update?.tool_call_id
      const phase = event.subtype ?? event.part?.state?.status ?? event.step_update?.status
      const exit=number(call?.exit_code)??number(event.part?.state?.exitCode)
      const status=statusFrom(phase,exit)
      const input=call?.args ?? event.part?.state?.input ?? event.part?.input ?? event.input ?? event.step_update?.arguments
      const output=status==='done'||status==='error' ? (call?.result ?? event.part?.state?.output ?? event.step_update?.result) : undefined
      this.tool(String(label),status,typeof id === 'string' ? id : undefined,input,output,reportedDuration(event.duration_ms),exit)
    } else if (parsed.streamMode === 'delta') this.delta(parsed.text)
    else if (parsed.rawType === 'text') this.replace(parsed.text)
    else if (parsed.rawType === 'connection' || parsed.rawType === 'retry') this.action(parsed.text, 'notice')
  }
}

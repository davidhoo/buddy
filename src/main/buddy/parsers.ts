export interface ParsedActorLine {
  text?: string
  sessionId?: string
  threadId?: string
  rawType?: string
  /** True for noise events (e.g. system/hook) that carry no actor content */
  noise?: boolean
  /**
   * True when `text` is a display-only rendering of a tool call, not assistant
   * prose. Tool text may echo arbitrary command input/output (including example
   * buddy envelopes) and must never be promoted into the actor reply.
   */
  tool?: boolean
  /**
   * How the renderer should present this chunk:
   * - delta: append onto the current live text row (Cursor partial tokens)
   * - line: always start a new row (tools, reconnect, other actors)
   */
  streamMode?: 'delta' | 'line'
}

export type BuddyMessage =
  | { kind: 'break'; content: string; reason?: string }
  | { kind: 'message'; text: string }

export function parseClaudeStreamLine(line: string): ParsedActorLine {
  const json = JSON.parse(line)
  const text = Array.isArray(json.message?.content)
    ? json.message.content
        .filter((part: { type?: string; text?: string }) => part.type === 'text' && part.text)
        .map((part: { text: string }) => part.text)
        .join('')
    : undefined

  const isHook = json.type === 'system' && (typeof json.subtype === 'string' && (json.subtype as string).startsWith('hook_'))

  return {
    text,
    sessionId: claudeSessionIdFromEvent(json),
    rawType: json.type,
    noise: isHook
  }
}

export function parseCodexJsonLine(line: string): ParsedActorLine {
  const json = JSON.parse(line)
  let text: string | undefined
  let toolOnly = false

  if (Array.isArray(json.content)) {
    const parts: string[] = []
    let sawText = false
    for (const part of json.content as Record<string, unknown>[]) {
      if ((part.type === 'text' || part.type === 'output_text') && part.text) {
        parts.push(part.text as string)
        sawText = true
      } else if (part.type === 'tool_call' && part.name) {
        const detail = codexToolDetail(part.name as string, part.input)
        parts.push(detail ? `🔧 ${part.name} ${detail}` : `🔧 ${part.name}`)
      }
    }
    text = parts.join('') || undefined
    // A tool-only item renders the call's arguments verbatim — command text that
    // may quote an example buddy envelope. Keep it out of reply extraction.
    toolOnly = Boolean(text) && !sawText
  }

  if (!text) {
    const itemText = json.item && typeof json.item === 'object' && !Array.isArray(json.item)
      ? (json.item as { text?: unknown }).text
      : undefined
    if (typeof itemText === 'string') text = itemText
    else if (json.message) text = textValue(json.message)
  }

  return {
    text,
    sessionId: stableSessionIdFromEvent('codex', json),
    threadId: stableThreadIdFromEvent('codex', json) ?? textValue(json.thread_id),
    rawType: json.type,
    ...(toolOnly ? { tool: true } : {})
  }
}

/** Parse Cursor Agent CLI's --output-format stream-json events. */
export function parseCursorStreamLine(line: string): ParsedActorLine {
  const json = JSON.parse(line)
  const sessionId = cursorSessionIdFromEvent(json)
  const rawType = textValue(json.type)

  if (rawType === 'result') {
    // Final reply is taken from result by extractCursorOutput; do not stream it
    // as another UI row. Successful results stay non-noise so plain-text replies
    // are not mistaken for context-exhausted placeholders.
    const ok = textValue(json.subtype) === 'success' && Boolean(textValue(json.result)?.trim())
    return { sessionId, rawType, noise: !ok }
  }

  if (rawType === 'tool_call') {
    const detail = cursorToolCallDetail(json)
    return {
      text: detail ? `🔧 ${detail}` : '🔧 tool',
      sessionId,
      rawType,
      tool: true,
      streamMode: 'line'
    }
  }

  // Real Cursor reconnect/retry events use type=connection|retry, not system.
  if (rawType === 'connection' || rawType === 'retry') {
    const subtype = textValue(json.subtype) ?? rawType
    return {
      text: `⏳ ${subtype}`,
      sessionId,
      rawType,
      streamMode: 'line'
    }
  }

  if (rawType === 'system') {
    const subtype = textValue(json.subtype) ?? ''
    if (/reconnect/i.test(subtype) || /retry/i.test(subtype)) {
      return { text: `⏳ ${subtype}`, sessionId, rawType, streamMode: 'line' }
    }
    return { sessionId, rawType, noise: true }
  }

  if (rawType === 'assistant') {
    // Official consumer rules with --stream-partial-output:
    // - timestamp_ms present, model_call_id absent → live delta (use)
    // - timestamp_ms + model_call_id → buffered copy before tool (skip)
    // - no timestamp_ms → final flush duplicate (skip)
    const hasTimestamp = json.timestamp_ms != null && json.timestamp_ms !== ''
    const hasModelCallId = json.model_call_id != null && json.model_call_id !== ''
    if (!hasTimestamp || hasModelCallId) {
      return { sessionId, rawType, noise: true }
    }

    const message = objectValue(json.message)
    const content = message?.content
    const text = Array.isArray(content)
      ? content.map(textFromContentPart).filter(Boolean).join('') || undefined
      : undefined
    return { text, sessionId, rawType, streamMode: 'delta' }
  }

  return { sessionId, rawType, noise: true }
}

function cursorToolCallDetail(event: Record<string, unknown>): string | undefined {
  const subtype = textValue(event.subtype)
  const toolCall = objectValue(event.tool_call)
  if (!toolCall) {
    return subtype ? `tool ${subtype}` : undefined
  }
  for (const [key, value] of Object.entries(toolCall)) {
    const name = key.replace(/ToolCall$/, '') || key
    const args = objectValue(objectValue(value)?.args) ?? objectValue(value)
    const detail = args ? cursorToolArgsDetail(args) : undefined
    const label = detail ? `${name} ${detail}` : name
    return subtype ? `${label} (${subtype})` : label
  }
  return subtype ? `tool ${subtype}` : undefined
}

function cursorToolArgsDetail(args: Record<string, unknown>): string | undefined {
  const path = textValue(args.path) ?? textValue(args.file_path) ?? textValue(args.file) ?? textValue(args.target_notebook)
  if (path) return truncate(path, 80)
  const cmd = textValue(args.command) ?? textValue(args.cmd)
  if (cmd) return truncate(cmd, 80)
  for (const v of Object.values(args)) {
    const s = textValue(v)
    if (s) return truncate(s, 80)
  }
  return undefined
}

function codexToolDetail(toolName: string, input: unknown): string | undefined {
  if (!input || typeof input !== 'object') return undefined
  const obj = input as Record<string, unknown>
  if (toolName === 'shell' || toolName === 'bash') {
    const cmd = textValue(obj.command) ?? textValue(obj.cmd)
    if (cmd) return truncate(cmd, 80)
  }
  const path = textValue(obj.path) ?? textValue(obj.file_path) ?? textValue(obj.file)
  if (path) return truncate(path, 80)
  for (const v of Object.values(obj)) {
    const s = textValue(v)
    if (s) return truncate(s, 80)
  }
  return undefined
}

export function parseOpenCodeJsonLine(line: string): ParsedActorLine {
  const json = JSON.parse(line)
  const part = objectValue(json.part)
  let text: string | undefined

  if (json.type === 'text') {
    text = textValue(part?.text)
  } else if (json.type === 'error') {
    text = stringifyValue(json.error)
  } else if (json.type === 'step_start') {
    // step_start is a lifecycle event, not actor content.
    // Mark as noise so downstream logic doesn't treat the placeholder "..."
    // as a valid buddy message (which would cause infinite loops when the
    // actor's context is exhausted and only step_start events are emitted).
    return {
      text: '...',
      sessionId: stableSessionIdFromEvent('opencode', json) ?? textValue(json.sessionID),
      rawType: json.type,
      noise: true
    }
  } else if (json.type === 'step_finish') {
    return {
      sessionId: stableSessionIdFromEvent('opencode', json) ?? textValue(json.sessionID),
      rawType: json.type,
      noise: true
    }
  } else if (json.type === 'tool_use') {
    const toolName = part?.tool ?? 'tool'
    const state = objectValue(part?.state)
    const input = state?.input ?? part?.input
    const output = textValue(state?.output)
    // If tool output contains a buddy message, show it directly (e.g. echo commands)
    if (output && BUDDY_JSON_PATTERN.test(output)) {
      text = output.trim()
    } else {
      const detail = openCodeToolDetail(toolName, input)
      text = detail ? `🔧 ${toolName} ${detail}` : `🔧 ${toolName}`
    }
    // Display-only: tool arguments/output are data, never the actor's reply.
    return {
      text,
      sessionId: stableSessionIdFromEvent('opencode', json) ?? textValue(json.sessionID),
      rawType: json.type,
      tool: true
    }
  }

  return {
    text,
    sessionId: stableSessionIdFromEvent('opencode', json) ?? textValue(json.sessionID),
    rawType: json.type
  }
}

export function parseKimiJSONLine(line: string): ParsedActorLine {
  const json = JSON.parse(line)
  const part = objectValue(json.part)
  let text: string | undefined

  // New stream-json format (mirrors OpenCode event types)
  if (json.type === 'text') {
    text = textValue(part?.text)
  } else if (json.type === 'error') {
    text = stringifyValue(json.error)
  } else if (json.type === 'step_start') {
    return {
      text: '...',
      sessionId: stableSessionIdFromEvent('kimi', json)
        ?? (json.role === 'meta' && json.type === 'session.resume_hint' ? textValue(json.session_id) : undefined)
        ?? textValue(json.sessionID),
      rawType: json.type,
      noise: true
    }
  } else if (json.type === 'step_finish') {
    return {
      sessionId: stableSessionIdFromEvent('kimi', json) ?? textValue(json.sessionID),
      rawType: json.type,
      noise: true
    }
  } else if (json.type === 'tool_use') {
    const toolName = typeof part?.tool === 'string' ? part.tool : 'tool'
    const state = objectValue(part?.state)
    const input: unknown = state?.input ?? part?.input
    const output = textValue(state?.output)
    if (output && BUDDY_JSON_PATTERN.test(output)) {
      text = output.trim()
    } else {
      const detail = kimiToolDetail(toolName, input)
      text = detail ? `🔧 ${toolName} ${detail}` : `🔧 ${toolName}`
    }
    return {
      text,
      sessionId: stableSessionIdFromEvent('kimi', json) ?? textValue(json.sessionID),
      rawType: json.type,
      tool: true
    }
  } else if (json.role === 'assistant') {
    // Legacy OpenAI-compatible format
    text = textValue(json.content)
    if (Array.isArray(json.tool_calls)) {
      const toolTexts = (json.tool_calls as Record<string, unknown>[]).map(tc => {
        const fn = objectValue(tc.function)
        const name = textValue(fn?.name ?? tc.name) ?? 'tool'
        const args = fn?.arguments
        const detail = kimiToolDetail(name, args)
        return detail ? `🔧 ${name} ${detail}` : `🔧 ${name}`
      })
      if (toolTexts.length) {
        text = toolTexts.join(' ')
        return {
          text,
          sessionId: stableSessionIdFromEvent('kimi', json) ?? textValue(json.sessionID),
          rawType: json.type ?? json.role,
          tool: true
        }
      }
    }
  }

  const sessionId = stableSessionIdFromEvent('kimi', json)
    ?? (json.role === 'meta' && json.type === 'session.resume_hint' ? textValue(json.session_id) : undefined)
    ?? textValue(json.sessionID)

  return {
    text,
    sessionId,
    rawType: json.type ?? json.role
  }
}

function kimiToolDetail(toolName: string, args: unknown): string | undefined {
  if (!args) return undefined
  // args may be a JSON string or an object
  let obj: Record<string, unknown> | undefined
  if (typeof args === 'string') {
    try { obj = JSON.parse(args) } catch { return truncate(args, 80) }
  } else if (typeof args === 'object' && args !== null) {
    obj = args as Record<string, unknown>
  }
  if (!obj) return undefined
  if (toolName === 'shell' || toolName === 'bash') {
    const cmd = textValue(obj.command) ?? textValue(obj.cmd)
    if (cmd) return truncate(cmd, 80)
  }
  const path = textValue(obj.path) ?? textValue(obj.file_path) ?? textValue(obj.file)
  if (path) return truncate(path, 80)
  for (const v of Object.values(obj)) {
    const s = textValue(v)
    if (s) return truncate(s, 80)
  }
  return undefined
}

/** Parse Antigravity CLI (`agy`) --output-format stream-json events. */
export function parseAgyStreamLine(line: string): ParsedActorLine {
  const json = JSON.parse(line)
  const eventName = textValue(json.event)
  const sessionId = agySessionIdFromEvent(json)
  const rawType = eventName ?? textValue(json.type)

  if (eventName === 'init') {
    return { sessionId, rawType, noise: true }
  }

  if (eventName === 'result') {
    const result = objectValue(json.result)
    const status = textValue(result?.status)
    const response = textValue(result?.response)?.trim()
    const errorText = textValue(result?.error)?.trim()
    // Successful results stay non-noise so plain-text replies are not mistaken
    // for context-exhausted placeholders. Final reply comes from extractAgyOutput.
    const ok = Boolean(response) || status === 'SUCCESS'
    if (!ok && errorText) {
      return { text: errorText, sessionId, rawType: 'error', streamMode: 'line' }
    }
    return { sessionId, rawType, noise: !ok }
  }

  if (eventName === 'step_update') {
    const step = objectValue(json.step_update)
    const stepType = textValue(step?.step_type)
    if (stepType === 'tool') {
      const toolName = textValue(step?.tool_name) ?? 'tool'
      const toolInfo = objectValue(step?.tool_info)
      const params = objectValue(toolInfo?.parameters) ?? objectValue(toolInfo)
      const detail = params ? agyToolArgsDetail(params) : undefined
      return {
        text: detail ? `🔧 ${toolName} ${detail}` : `🔧 ${toolName}`,
        sessionId,
        rawType: stepType,
        tool: true,
        streamMode: 'line'
      }
    }
    if (stepType === 'agent_response') {
      const delta = textValue(step?.text_delta)
      if (delta) {
        return { text: delta, sessionId, rawType: stepType, streamMode: 'delta' }
      }
      return { sessionId, rawType: stepType, noise: true }
    }
    return { sessionId, rawType: stepType ?? rawType, noise: true }
  }

  return { sessionId, rawType, noise: true }
}

function agySessionIdFromEvent(event: Record<string, unknown>): string | undefined {
  const top = textValue(event.conversation_id)
  if (top) return top
  const result = objectValue(event.result)
  const fromResult = textValue(result?.conversation_id)
  if (fromResult) return fromResult
  const step = objectValue(event.step_update)
  return textValue(step?.conversation_id)
}

function agyToolArgsDetail(args: Record<string, unknown>): string | undefined {
  const path = textValue(args.AbsolutePath)
    ?? textValue(args.Path)
    ?? textValue(args.DirectoryPath)
    ?? textValue(args.SearchDirectory)
    ?? textValue(args.SearchPath)
    ?? textValue(args.TargetFile)
    ?? textValue(args.FilePath)
    ?? textValue(args.path)
    ?? textValue(args.file_path)
    ?? textValue(args.file)
  if (path) return truncate(path, 80)
  const cmd = textValue(args.CommandLine)
    ?? textValue(args.Command)
    ?? textValue(args.command)
    ?? textValue(args.cmd)
  if (cmd) return truncate(cmd, 80)
  const query = textValue(args.Query)
    ?? textValue(args.query)
    ?? textValue(args.Pattern)
    ?? textValue(args.pattern)
  if (query) return truncate(query, 80)
  for (const v of Object.values(args)) {
    const s = textValue(v)
    if (s) return truncate(s, 80)
  }
  return undefined
}

/** Parse DeepSeek Harness (`dsh headless --json`) NDJSON events. */
export function parseDshJsonLine(line: string): ParsedActorLine {
  const json = JSON.parse(line)
  const rawType = textValue(json.type)
  const sessionId = rawType === 'session' ? textValue(json.sessionId) : undefined

  if (rawType === 'session' || rawType === 'status') {
    return { sessionId, rawType, noise: true }
  }

  if (rawType === 'thinking') {
    // Reasoning is tracked by length in round events; never surface it as actor
    // content or let it be mistaken for the buddy reply.
    return { sessionId, rawType, noise: true }
  }

  if (rawType === 'text') {
    return { text: textValue(json.text), sessionId, rawType }
  }

  if (rawType === 'tool_call') {
    const toolName = textValue(json.tool) ?? 'tool'
    const detail = openCodeToolDetail(toolName, json.input)
    return {
      text: detail ? `🔧 ${toolName} ${detail}` : `🔧 ${toolName}`,
      sessionId,
      rawType,
      tool: true,
      streamMode: 'line'
    }
  }

  if (rawType === 'tool_result') {
    return { sessionId, rawType, noise: true }
  }

  if (rawType === 'final') {
    // `final` repeats the last committed assistant text already carried by
    // `text` events. extractDshOutput treats it as the authoritative reply;
    // returning no text here avoids rendering a duplicate live bubble.
    return { sessionId, rawType, noise: true }
  }

  if (rawType === 'error') {
    return {
      text: textValue(json.message) ?? 'error',
      sessionId,
      rawType,
      streamMode: 'line'
    }
  }

  return { sessionId, rawType, noise: true }
}

export function parseActorLine(actor: string, line: string): ParsedActorLine {
  if (actor === 'claude') return parseClaudeStreamLine(line)
  if (actor === 'codex') return parseCodexJsonLine(line)
  if (actor === 'cursor') return parseCursorStreamLine(line)
  if (actor === 'agy') return parseAgyStreamLine(line)
  if (actor === 'opencode') return parseOpenCodeJsonLine(line)
  if (actor === 'kimi') return parseKimiJSONLine(line)
  if (actor === 'dsh') return parseDshJsonLine(line)
  return parseCodexJsonLine(line)
}

export function parseActorEvents(actor: string, rawEvents: string): ParsedActorLine[] {
  return rawEvents.split(/\r?\n/).flatMap((raw) => {
    if (!raw.trim()) return []
    try {
      return [parseActorLine(actor, raw)]
    } catch {
      return [{ text: raw }]
    }
  })
}

export function extractActorOutput(actor: string, rawEvents: string): string {
  if (actor === 'claude') return extractClaudeOutput(rawEvents)
  if (actor === 'cursor') return extractCursorOutput(rawEvents)
  if (actor === 'agy') return extractAgyOutput(rawEvents)
  if (actor === 'opencode') return extractOpenCodeOutput(rawEvents)
  if (actor === 'kimi') return extractKimiOutput(rawEvents)
  if (actor === 'dsh') return extractDshOutput(rawEvents)
  return extractGenericJsonOutput(rawEvents)
}

export function parseBuddyMessage(text: string): BuddyMessage {
  const trimmed = text.trim()
  const jsonMessage = parseBuddyJsonMessage(trimmed)
  if (jsonMessage) return jsonMessage

  const fields = new Map<string, string>()
  for (const line of trimmed.split(/\r?\n/)) {
    const index = line.indexOf('=')
    if (index !== -1) fields.set(line.slice(0, index), line.slice(index + 1))
  }

  if (fields.get('type') === 'break') {
    const reason = fields.get('reason')
    return { kind: 'break', reason, content: reason ?? text }
  }

  return { kind: 'message', text }
}

function parseBuddyJsonMessage(text: string): BuddyMessage | null {
  // Prefer the first fenced ```json block (non-greedy) so a later degenerate
  // fence/brace loop cannot stretch the match across the whole payload.
  const fenced = text.match(/```json\s*([\s\S]*?)```/i)
  if (fenced) {
    const fromFence = parseBuddyJsonBody(fenced[1].trim())
    if (fromFence) return fromFence
  }

  return parseBuddyJsonBody(text)
}

function parseBuddyJsonBody(text: string, allowUnescape = true): BuddyMessage | null {
  const parsed = parseBuddyJsonCandidate(text)
  if (parsed) return parsed

  // Brace-balanced extraction before loose fallback: a balanced object stops at
  // the first complete buddy envelope and ignores trailing token-loop garbage.
  // If JSON.parse succeeds on that slice, trust it — trailing prose must not veto.
  const obj = findBuddyJsonObject(text)
  if (obj) {
    const objParsed = parseBuddyJsonCandidate(obj)
    if (objParsed) return objParsed
  }

  // Prefer unescape before loose so fully-escaped envelopes are not half-matched.
  if (allowUnescape) {
    const unescaped = tryUnescapeJson(text)
    if (unescaped) {
      const fromUnescaped = parseBuddyJsonBody(unescaped, false)
      if (fromUnescaped) return fromUnescaped
    }
  }

  const loose = looseExtractBuddyMessage(text)
  if (loose) return loose

  return null
}

function findBuddyJsonObject(text: string): string | null {
  const match = text.match(/\{\s*"type"\s*:\s*"(chat|break)"/)
  if (!match || match.index === undefined) return null

  return balancedObject(text, match.index, true)
}

// ACP adapters may concatenate a progress message, the final reply and an
// empty chat terminator. Only select the last substantive reply if the entire
// stream consists of Buddy envelopes. Preserve normal parsing for prose,
// quoted examples, malformed output and all non-ACP launches.
export function parseAcpReply(text: string): BuddyMessage {
  let last: BuddyMessage | undefined
  let offset = 0
  while (offset < text.length) {
    if (/\s/.test(text[offset])) { offset++; continue }
    if (text[offset] !== '{') return parseBuddyMessage(text)
    const raw = balancedObject(text, offset, false)
    if (!raw) return parseBuddyMessage(text)
    const message = parseBuddyJsonCandidate(raw)
    if (!message) return parseBuddyMessage(text)
    if (message.kind === 'break' || message.text.trim()) last = message
    offset += raw.length
  }
  return last ?? parseBuddyMessage(text)
}

function balancedObject(text: string, start: number, allowMarkdown: boolean): string | null {
  let depth = 0
  let inString = false
  let escape = false

  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (escape) {
      escape = false
      continue
    }
    if (ch === '\\') {
      escape = true
      continue
    }
    // Markdown inline code is same-line only. Skip a matched `...` span so
    // unescaped `"}` inside it does not break depth tracking; an unpaired `
    // stays a normal character and must not lock the scanner until EOF.
    if (allowMarkdown && ch === '`') {
      const nextBacktick = text.indexOf('`', i + 1)
      const nextNewline = text.indexOf('\n', i + 1)
      if (nextBacktick !== -1 && (nextNewline === -1 || nextBacktick < nextNewline)) {
        i = nextBacktick
        continue
      }
    }
    if (ch === '"') {
      inString = !inString
      continue
    }
    if (inString) continue
    if (ch === '{') depth++
    if (ch === '}') {
      depth--
      if (depth === 0) return text.slice(start, i + 1)
    }
  }

  return null
}

function tryUnescapeJson(text: string): string | null {
  if (!text.includes('\\"')) return null
  const unescaped = text.replace(/\\"/g, '"')
  if (!/\{\s*"type"\s*:\s*"(chat|break)"/.test(unescaped)) return null
  return unescaped
}

/**
 * Find the closing `"` of a buddy `content` string by scanning backward from
 * the end for `"\s*}`. Callers should pass a brace-narrowed scope when possible
 * so trailing model degeneration is not included in that scan window.
 */
function findClosingContentQuote(text: string): number {
  const len = text.length
  let pos = len - 1

  while (pos >= 0 && (text[pos] === ' ' || text[pos] === '\t' || text[pos] === '\n' || text[pos] === '\r')) pos--
  if (pos < 0 || text[pos] !== '}') return -1
  pos--
  while (pos >= 0 && (text[pos] === ' ' || text[pos] === '\t' || text[pos] === '\n' || text[pos] === '\r')) pos--
  if (pos < 0 || text[pos] !== '"') return -1

  return pos
}

function parseBuddyJsonCandidate(text: string): BuddyMessage | null {
  try {
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const type = (parsed as { type?: unknown }).type
    const content = (parsed as { content?: unknown }).content
    if ((type === 'chat' || type === 'break') && typeof content === 'string') {
      return type === 'break'
        ? { kind: 'break', content }
        : { kind: 'message', text: content }
    }
  } catch {}
  return null
}

function looseExtractBuddyMessage(text: string): BuddyMessage | null {
  // Prefer the brace-balanced buddy slice so end-scanning cannot swallow trailing noise.
  const scope = findBuddyJsonObject(text) ?? text

  const typeMatch = scope.match(/"type"\s*:\s*"(chat|break)"/)
  if (!typeMatch || typeMatch.index === undefined) return null

  const kind = typeMatch[1] as 'chat' | 'break'

  // Search for "content":" AFTER the "type" match to avoid picking up
  // "content" keys from unrelated JSON structures (e.g. tool_result)
  // that appear before the buddy JSON in the text.
  const afterType = scope.slice(typeMatch.index)
  const contentKeyMatch = afterType.match(/"content"\s*:\s*"/)
  if (!contentKeyMatch || contentKeyMatch.index === undefined) return null

  const contentStart = typeMatch.index + contentKeyMatch.index + contentKeyMatch[0].length
  const closingQuote = findClosingContentQuote(scope)
  const raw = closingQuote !== -1 && closingQuote > contentStart
    ? scope.slice(contentStart, closingQuote)
    : scope.slice(contentStart)
  const content = unescapeJsonString(raw)

  return kind === 'break'
    ? { kind: 'break', content }
    : { kind: 'message', text: content }
}

function unescapeJsonString(s: string): string {
  return s
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t')
    .replace(/\\r/g, '\r')
    .replace(/\\\\/g, '\\')
    .replace(/\\"/g, '"')
}

function extractClaudeOutput(rawEvents: string): string {
  let result = ''
  const chunks: string[] = []
  for (const event of parseJsonEvents(rawEvents)) {
    const eventResult = textValue(event.result)
    if (event.type === 'result' && eventResult) result = eventResult
    const text = textValue(event.text)
    if (text) chunks.push(text)
    const message = objectValue(event.message)
    const content = message?.content
    if (Array.isArray(content)) {
      chunks.push(...content.map(textFromContentPart).filter(Boolean))
    }
  }
  return (result || chunks.join('\n')).trim()
}

function extractCursorOutput(rawEvents: string): string {
  let result = ''
  for (const event of parseJsonEvents(rawEvents)) {
    if (event.type !== 'result') continue
    // Only a successful, non-empty result is the formal reply. Do not fall back
    // to concatenating assistant deltas (partial mode would duplicate badly).
    if (textValue(event.subtype) !== 'success') continue
    const finalText = textValue(event.result)
    if (finalText) result = finalText
  }
  return result.trim()
}

function extractAgyOutput(rawEvents: string): string {
  let result = ''
  for (const event of parseJsonEvents(rawEvents)) {
    // stream-json: { event: 'result', result: { status, response } }
    if (textValue(event.event) === 'result') {
      const payload = objectValue(event.result)
      const finalText = textValue(payload?.response)
      if (finalText) {
        result = finalText
        continue
      }
      if (textValue(payload?.status) !== 'SUCCESS') continue
      continue
    }
    // fallback for --output-format json (single object, no event wrapper)
    const finalText = textValue(event.response)
    if (finalText) {
      result = finalText
      continue
    }
    if (textValue(event.status) === 'SUCCESS') {
      const fallbackText = textValue(event.response)
      if (fallbackText) result = fallbackText
    }
  }
  return result.trim()
}

const BUDDY_JSON_PATTERN = /\{\s*"type"\s*:\s*"(chat|break)"/

function extractOpenCodeOutput(rawEvents: string): string {
  const chunks: string[] = []
  for (const event of parseJsonEvents(rawEvents)) {
    if (event.type === 'text') {
      const part = objectValue(event.part)
      const text = textValue(part?.text)
      if (text) chunks.push(text)
    } else if (event.type === 'error') {
      const error = stringifyValue(event.error)
      if (error) chunks.push(error)
    }
  }
  return chunks.join('').trim()
}

function extractKimiOutput(rawEvents: string): string {
  const chunks: string[] = []
  let legacyLast = ''
  for (const event of parseJsonEvents(rawEvents)) {
    // New stream-json format (mirrors OpenCode event types)
    if (event.type === 'text') {
      const part = objectValue(event.part)
      const text = textValue(part?.text)
      if (text) chunks.push(text)
    } else if (event.type === 'error') {
      const error = stringifyValue(event.error)
      if (error) chunks.push(error)
    } else if (event.role === 'assistant') {
      // Legacy OpenAI-compatible format: each event is a full message, keep last
      const content = textValue(event.content)
      if (content) legacyLast = content
    }
  }
  const streamText = chunks.join('').trim()
  return streamText || legacyLast.trim()
}

/**
 * DeepSeek Harness emits committed assistant text as `text` events and repeats
 * the final answer verbatim in the terminal `final` event.
 *
 * Only assistant-authored text may decide the control signal. `tool_result`
 * carries raw command output (a diff, a test log, or an example envelope the
 * model merely printed) and must never be promoted into a reply: doing so
 * would let a quoted `{"type":"break"}` in tool output end a task.
 */
function extractDshOutput(rawEvents: string): string {
  let finalText = ''
  let streamedText = ''
  for (const event of parseJsonEvents(rawEvents)) {
    if (event.type === 'final') {
      const text = textValue(event.text)
      if (text) finalText = text
    } else if (event.type === 'text') {
      const text = textValue(event.text)
      if (text) streamedText += text
    }
  }
  return (finalText || streamedText).trim()
}

function extractGenericJsonOutput(rawEvents: string): string {
  const chunks: string[] = []
  for (const event of parseJsonEvents(rawEvents)) {
    const item = objectValue(event.item)
    const itemText = textValue(item?.text)
    const message = textValue(event.message)
    const content = event.content
    if (Array.isArray(content)) {
      chunks.push(...content.map(textFromContentPart).filter(Boolean))
    } else if (itemText) {
      chunks.push(itemText)
    } else if (message) {
      chunks.push(message)
    }
  }
  return chunks.join('\n').trim()
}

export function parseJsonlBuffer(raw: string): Record<string, unknown>[] {
  const results: Record<string, unknown>[] = []
  let buffer = ''

  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue

    // If we have a stale buffer from a previous broken event and this line
    // starts a new JSON object, try to salvage the buffer first, then
    // discard it if it can't be parsed — don't let one broken event
    // swallow all subsequent events.
    if (buffer && line.startsWith('{')) {
      try {
        const obj = JSON.parse(buffer)
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          results.push(obj)
        }
      } catch { /* discard broken buffer */ }
      buffer = ''
    }

    buffer = buffer ? buffer + '\n' + line : line
    try {
      const obj = JSON.parse(buffer)
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        results.push(obj)
      }
      buffer = ''
    } catch {
      // incomplete JSON, keep accumulating
    }
  }

  if (buffer.trim()) {
    try {
      const obj = JSON.parse(buffer)
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        results.push(obj)
      }
    } catch { /* discard */ }
  }

  return results
}

function parseJsonEvents(rawEvents: string): Array<Record<string, unknown>> {
  return parseJsonlBuffer(rawEvents)
}

function claudeSessionIdFromEvent(event: Record<string, unknown>): string | undefined {
  const sessionId = textValue(event.session_id)
  if (!sessionId) return undefined

  const eventType = textValue(event.type)
  const subtype = textValue(event.subtype) ?? ''
  if (eventType === 'system') {
    if (subtype === 'init') return sessionId
    if (subtype.startsWith('hook_') || event.hook_event) return undefined
  }
  if (eventType === 'result' || eventType === 'assistant' || eventType === 'user') return sessionId
  if (eventType !== 'system') return sessionId
  return undefined
}

function cursorSessionIdFromEvent(event: Record<string, unknown>): string | undefined {
  const sessionId = textValue(event.session_id)
  return sessionId || undefined
}

function stableSessionIdFromEvent(actor: string, event: Record<string, unknown>): string | undefined {
  if (event.type !== 'buddy.session' || event.actor !== actor) return undefined
  if (actor === 'codex') return undefined
  return textValue(event.session_id)
}

function stableThreadIdFromEvent(actor: string, event: Record<string, unknown>): string | undefined {
  if (actor === 'codex' && event.type === 'buddy.session' && event.actor === 'codex') {
    return textValue(event.thread_id) ?? textValue(event.session_id)
  }
  if (actor === 'codex' && event.type === 'thread.started') return textValue(event.thread_id)
  return undefined
}

function textFromContentPart(part: unknown): string {
  const candidate = objectValue(part)
  if (!candidate) return ''
  const type = candidate.type
  return (type === 'text' || type === 'output_text') ? textValue(candidate.text) ?? '' : ''
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function textValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function openCodeToolDetail(toolName: unknown, input: unknown): string | undefined {
  if (!input || typeof input !== 'object') return undefined
  const obj = input as Record<string, unknown>
  // bash/shell: show command
  if (toolName === 'bash' || toolName === 'shell') {
    const cmd = textValue(obj.command) ?? textValue(obj.cmd)
    if (cmd) return truncate(cmd, 80)
  }
  // file operations: show path
  const path = textValue(obj.path) ?? textValue(obj.file_path) ?? textValue(obj.file)
  if (path) return truncate(path, 80)
  // generic: show first string value
  for (const v of Object.values(obj)) {
    const s = textValue(v)
    if (s) return truncate(s, 80)
  }
  return undefined
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max).trimEnd() + '…'
}

function stringifyValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return undefined
  return JSON.stringify(value)
}

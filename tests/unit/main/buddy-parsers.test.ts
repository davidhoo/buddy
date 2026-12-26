import { describe, expect, it } from 'vitest'
import {
  extractActorOutput,
  parseActorLine,
  parseAcpReply,
  parseBuddyMessage,
  parseClaudeStreamLine,
  parseCodexJsonLine,
  parseCursorStreamLine,
  parseJsonlBuffer
} from '../../../src/main/buddy/parsers'
import { appendActorStreamLine, type ActorStreamLine } from '../../../src/renderer/lib/actor-stream'

describe('buddy actor parsers', () => {
  it('extracts text from Claude stream-json content blocks', () => {
    const event = parseClaudeStreamLine(JSON.stringify({
      type: 'assistant',
      message: {
        content: [{ type: 'text', text: 'hello' }]
      },
      session_id: 'claude-session'
    }))

    expect(event).toMatchObject({
      text: 'hello',
      sessionId: 'claude-session'
    })
  })

  it('extracts text from Codex json lines', () => {
    const event = parseCodexJsonLine(JSON.stringify({
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: 'done' }],
      thread_id: 'codex-thread'
    }))

    expect(event).toMatchObject({
      text: 'done',
      threadId: 'codex-thread'
    })
  })

  it('extracts text from current Codex item.completed agent messages', () => {
    const event = parseCodexJsonLine(JSON.stringify({
      type: 'item.completed',
      item: {
        type: 'agent_message',
        text: '{"type":"chat","content":"review complete"}'
      }
    }))

    expect(event).toMatchObject({
      text: '{"type":"chat","content":"review complete"}'
    })
  })

  it('extracts Cursor stream-json text and preserves its session ID', () => {
    const event = parseCursorStreamLine(JSON.stringify({
      type: 'assistant',
      timestamp_ms: 1000,
      session_id: 'cursor-chat',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: '{"type":"chat","content":"done"}' }]
      }
    }))

    expect(event).toMatchObject({
      text: '{"type":"chat","content":"done"}',
      sessionId: 'cursor-chat',
      streamMode: 'delta'
    })
  })

  it('uses Cursor result events as the final output instead of concatenated deltas', () => {
    const output = extractActorOutput('cursor', [
      JSON.stringify({ type: 'assistant', timestamp_ms: 1, session_id: 'cursor-chat', message: { content: [{ type: 'text', text: 'partial ' }] } }),
      JSON.stringify({ type: 'assistant', timestamp_ms: 2, session_id: 'cursor-chat', message: { content: [{ type: 'text', text: 'output' }] } }),
      JSON.stringify({ type: 'result', subtype: 'success', session_id: 'cursor-chat', result: '{"type":"chat","content":"final output"}' })
    ].join('\n'))

    expect(output).toBe('{"type":"chat","content":"final output"}')
  })

  it('does not treat Cursor assistant text as final output when result is missing', () => {
    const output = extractActorOutput('cursor', [
      JSON.stringify({ type: 'assistant', timestamp_ms: 1, session_id: 'cursor-chat', message: { content: [{ type: 'text', text: 'Hi — starting work.' }] } }),
      JSON.stringify({ type: 'assistant', timestamp_ms: 2, session_id: 'cursor-chat', message: { content: [{ type: 'text', text: '{"type":"chat","content":"your response text here"}' }] } })
    ].join('\n'))

    expect(output).toBe('')
  })

  it('ignores failed Cursor result events when extracting final output', () => {
    const output = extractActorOutput('cursor', [
      JSON.stringify({ type: 'assistant', timestamp_ms: 1, session_id: 'cursor-chat', message: { content: [{ type: 'text', text: 'almost' }] } }),
      JSON.stringify({ type: 'result', subtype: 'error', session_id: 'cursor-chat', result: 'request failed' })
    ].join('\n'))

    expect(output).toBe('')
  })

  it('shows Cursor tool/reconnect events and skips buffered assistant copies', () => {
    const tool = parseCursorStreamLine(JSON.stringify({
      type: 'tool_call',
      subtype: 'started',
      session_id: 'cursor-chat',
      tool_call: { readToolCall: { args: { path: '/tmp/a.ts' } } }
    }))
    expect(tool).toMatchObject({
      text: '🔧 read /tmp/a.ts (started)',
      sessionId: 'cursor-chat',
      streamMode: 'line'
    })

    const reconnecting = parseCursorStreamLine(JSON.stringify({
      type: 'connection',
      subtype: 'reconnecting',
      session_id: 'cursor-chat',
      timestamp_ms: 1776080427217
    }))
    expect(reconnecting).toMatchObject({
      text: '⏳ reconnecting',
      rawType: 'connection',
      streamMode: 'line'
    })

    const retry = parseCursorStreamLine(JSON.stringify({
      type: 'retry',
      subtype: 'starting',
      session_id: 'cursor-chat'
    }))
    expect(retry).toMatchObject({
      text: '⏳ starting',
      rawType: 'retry',
      streamMode: 'line'
    })

    const buffered = parseCursorStreamLine(JSON.stringify({
      type: 'assistant',
      timestamp_ms: 1,
      model_call_id: 'call-1',
      session_id: 'cursor-chat',
      message: { content: [{ type: 'text', text: 'buffered copy' }] }
    }))
    expect(buffered.text).toBeUndefined()
    expect(buffered.noise).toBe(true)

    const finalFlush = parseCursorStreamLine(JSON.stringify({
      type: 'assistant',
      session_id: 'cursor-chat',
      message: { content: [{ type: 'text', text: '前文后文完整副本' }] }
    }))
    expect(finalFlush.text).toBeUndefined()
    expect(finalFlush.noise).toBe(true)

    const delta = parseCursorStreamLine(JSON.stringify({
      type: 'assistant',
      timestamp_ms: 2,
      session_id: 'cursor-chat',
      message: { content: [{ type: 'text', text: 'Hi' }] }
    }))
    expect(delta).toMatchObject({ text: 'Hi', sessionId: 'cursor-chat', streamMode: 'delta' })
  })

  it('keeps tool-separated Cursor deltas distinct and drops the final flush copy', () => {
    const events = [
      { type: 'assistant', timestamp_ms: 1, message: { content: [{ type: 'text', text: '前文' }] } },
      { type: 'tool_call', subtype: 'started', tool_call: { readToolCall: { args: { path: 'a.ts' } } } },
      { type: 'assistant', timestamp_ms: 2, message: { content: [{ type: 'text', text: '后文' }] } },
      { type: 'assistant', message: { content: [{ type: 'text', text: '前文后文' }] } }
    ]
    let lines: ActorStreamLine[] = []
    for (const event of events) {
      const parsed = parseCursorStreamLine(JSON.stringify(event))
      if (!parsed.text) continue
      lines = appendActorStreamLine(lines, {
        text: parsed.text,
        ts: String(lines.length),
        mode: parsed.streamMode === 'delta' ? 'delta' : 'line'
      })
    }
    expect(lines.map((line) => line.text)).toEqual([
      '前文',
      '🔧 read a.ts (started)',
      '后文'
    ])
  })

  it('extracts OpenCode session IDs and text chunks while ignoring reasoning', () => {
    const session = parseActorLine('opencode', JSON.stringify({
      type: 'step_start',
      sessionID: 'opencode-session',
      part: { type: 'step-start' }
    }))
    const text = parseActorLine('opencode', JSON.stringify({
      type: 'text',
      sessionID: 'opencode-session',
      part: { type: 'text', text: 'Hello' }
    }))
    const reasoning = extractActorOutput('opencode', JSON.stringify({
      type: 'reasoning',
      sessionID: 'opencode-session',
      part: { type: 'reasoning', text: 'hidden' }
    }))

    expect(session).toMatchObject({ sessionId: 'opencode-session' })
    expect(text).toMatchObject({ sessionId: 'opencode-session', text: 'Hello' })
    expect(reasoning).toBe('')
  })

  it('keeps OpenCode tool_use output out of the extracted reply', () => {
    // Tool output is raw command output (a diff, a log, a quoted example) and
    // must not be promoted into the actor reply. The runner recovers an echo
    // envelope only when the reply itself carries no buddy message.
    const output = extractActorOutput('opencode', [
      JSON.stringify({ type: 'text', sessionID: 's1', part: { type: 'text', text: 'Task done.' } }),
      JSON.stringify({ type: 'tool_use', sessionID: 's1', part: { type: 'tool', tool: 'bash', callID: 'c1', state: { status: 'completed', input: { command: "echo '{\"type\": \"break\", \"content\": \"All done.\"}'" }, output: '{"type": "break", "content": "All done."}' } } }),
    ].join('\n'))

    expect(output).toBe('Task done.')
  })

  it('does not mistake a quoted break example for the OpenCode reply', () => {
    const output = extractActorOutput('opencode', [
      JSON.stringify({ type: 'text', sessionID: 's1', part: { type: 'text', text: '{"type":"chat","content":"still fixing it"}' } }),
      JSON.stringify({ type: 'tool_use', sessionID: 's1', part: { type: 'tool', tool: 'bash', callID: 'c1', state: { status: 'completed', input: { command: 'grep break example.json' }, output: '{"type": "break", "content": "example only"}' } } }),
    ].join('\n'))

    expect(parseBuddyMessage(output)).toEqual({ kind: 'message', text: 'still fixing it' })
  })

  it('streams buddy messages from OpenCode tool_use events', () => {
    const event = parseActorLine('opencode', JSON.stringify({
      type: 'tool_use',
      sessionID: 's1',
      part: { type: 'tool', tool: 'bash', callID: 'c1', state: { status: 'completed', input: { command: "echo break" }, output: '{"type": "break", "content": "Done."}' } }
    }))

    expect(event.text).toContain('"type": "break"')
  })

  it('keeps OpenCode JSON chunks adjacent when extracting output', () => {
    const output = extractActorOutput('opencode', [
      JSON.stringify({ type: 'text', sessionID: 's1', part: { type: 'text', text: '{"type":"ch' } }),
      JSON.stringify({ type: 'text', sessionID: 's1', part: { type: 'text', text: 'at","content":"hi"}' } })
    ].join('\n'))

    expect(output).toBe('{"type":"chat","content":"hi"}')
  })

  it('keeps only the last Kimi assistant content when extracting output', () => {
    const output = extractActorOutput('kimi', [
      JSON.stringify({ role: 'assistant', content: '{"type":"chat","content":"Part one"}' }),
      JSON.stringify({ role: 'tool', content: 'tool result' }),
      JSON.stringify({ role: 'assistant', content: '{"type":"chat","content":"Part two"}' })
    ].join('\n'))

    expect(output).toBe('{"type":"chat","content":"Part two"}')
  })

  it('extracts stable sessions from buddy.session events', () => {
    expect(parseActorLine('kimi', JSON.stringify({
      type: 'buddy.session',
      actor: 'kimi',
      session_id: 'kimi-session'
    }))).toMatchObject({
      sessionId: 'kimi-session'
    })
  })

  it('extracts session ID from kimi session.resume_hint meta event', () => {
    expect(parseActorLine('kimi', JSON.stringify({
      role: 'meta',
      type: 'session.resume_hint',
      session_id: 'session_f811580a-d17e-4e01-b900-92048f4b1455',
      command: 'kimi -r session_f811580a-d17e-4e01-b900-92048f4b1455',
      content: 'To resume this session: kimi -r session_f811580a-d17e-4e01-b900-92048f4b1455'
    }))).toMatchObject({
      sessionId: 'session_f811580a-d17e-4e01-b900-92048f4b1455',
      text: undefined
    })
  })

  it('parses dsh session, thinking, text, tool, and final events', () => {
    expect(parseActorLine('dsh', JSON.stringify({
      type: 'session',
      sessionId: 'session-e6a6d7f3',
      cwd: '/tmp/repo'
    }))).toEqual({ sessionId: 'session-e6a6d7f3', rawType: 'session', noise: true })

    expect(parseActorLine('dsh', JSON.stringify({
      type: 'thinking',
      text: 'reasoning hidden from actor content'
    }))).toEqual({ sessionId: undefined, rawType: 'thinking', noise: true })

    expect(parseActorLine('dsh', JSON.stringify({
      type: 'text',
      text: 'hello'
    }))).toMatchObject({ text: 'hello', rawType: 'text' })

    expect(parseActorLine('dsh', JSON.stringify({
      type: 'tool_call',
      callId: 'c1',
      tool: 'bash',
      input: { command: 'pnpm test' }
    }))).toMatchObject({ text: '🔧 bash pnpm test', rawType: 'tool_call', tool: true, streamMode: 'line' })

    expect(parseActorLine('dsh', JSON.stringify({
      type: 'final',
      text: '{"type":"chat","content":"done"}'
    }))).toEqual({ sessionId: undefined, rawType: 'final', noise: true })
  })

  it('extracts dsh final text and only falls back to streamed text when final is empty', () => {
    const events = [
      JSON.stringify({ type: 'session', sessionId: 's1', cwd: '/tmp/repo' }),
      JSON.stringify({ type: 'text', text: 'streamed ' }),
      JSON.stringify({ type: 'text', text: 'reply' }),
      JSON.stringify({ type: 'final', text: '{"type":"chat","content":"done"}' })
    ].join('\n')

    expect(extractActorOutput('dsh', events)).toBe('{"type":"chat","content":"done"}')
    expect(extractActorOutput('dsh', [
      JSON.stringify({ type: 'text', text: 'without final' })
    ].join('\n'))).toBe('without final')
  })

  it('never turns a quoted break envelope in dsh tool output into the reply', () => {
    const output = extractActorOutput('dsh', [
      JSON.stringify({ type: 'tool_call', callId: 'c1', tool: 'bash', input: { command: 'grep -r break src' } }),
      JSON.stringify({
        type: 'tool_result',
        callId: 'c1',
        status: 'completed',
        result: 'example.json: {"type":"break","content":"example only"}\n'
      }),
      JSON.stringify({ type: 'text', text: '{"type":"chat","content":"still fixing it"}' }),
      JSON.stringify({ type: 'final', text: '{"type":"chat","content":"still fixing it"}' })
    ].join('\n'))

    expect(parseBuddyMessage(output)).toEqual({ kind: 'message', text: 'still fixing it' })
  })

  it('never surfaces quoted break envelopes from dsh tool output as standalone text', () => {
    // final/text empty: the tool log must not become the actor reply either.
    const output = extractActorOutput('dsh', [
      JSON.stringify({
        type: 'tool_result',
        callId: 'c1',
        status: 'completed',
        result: '{"type":"break","content":"example only"}'
      }),
      JSON.stringify({ type: 'final', text: '' })
    ].join('\n'))

    expect(output).toBe('')
  })

  it('detects break messages', () => {
    expect(parseBuddyMessage('type=break\nreason=done')).toMatchObject({
      kind: 'break',
      reason: 'done'
    })
  })

  it('unwraps buddy JSON chat and break envelopes', () => {
    expect(parseBuddyMessage('```json\n{"type":"chat","content":"hello"}\n```')).toMatchObject({
      kind: 'message',
      text: 'hello'
    })
    expect(parseBuddyMessage('{"type":"break","content":"done"}')).toMatchObject({
      kind: 'break',
      content: 'done'
    })
  })

  it('preserves markdown content from buddy JSON envelopes', () => {
    const markdown = '## Summary\n\n- Updated `src/main`\n- Kept transcript JSONL compatible\n'
    const message = parseBuddyMessage(JSON.stringify({ type: 'chat', content: markdown }))

    expect(message).toEqual({
      kind: 'message',
      text: markdown
    })
  })

  it('loosely extracts markdown content with unescaped quotes like buddy-python', () => {
    const message = parseBuddyMessage('```json\n{"type": "chat", "content": "## 结果\n\n这是一段包含"引号"的 markdown"}\n```')

    expect(message).toEqual({
      kind: 'message',
      text: '## 结果\n\n这是一段包含"引号"的 markdown'
    })
  })

  it('extracts buddy JSON preceded by preamble text', () => {
    const text = '所有测试通过，类型检查通过。让我总结一下所做的更改。\n{"type": "chat", "content": "## Changes Made\n\n### Root Cause\nThe error was fixed."}'
    const message = parseBuddyMessage(text)

    expect(message).toEqual({
      kind: 'message',
      text: '## Changes Made\n\n### Root Cause\nThe error was fixed.'
    })
  })

  it('extracts buddy JSON with unescaped content after preamble', () => {
    const text = 'Preamble text here. {"type": "chat", "content": "Hello world"}'
    const message = parseBuddyMessage(text)

    expect(message).toEqual({
      kind: 'message',
      text: 'Hello world'
    })
  })

  it('extracts break message from JSON with preamble', () => {
    const text = 'Task complete. {"type": "break", "content": "All done"}'
    const message = parseBuddyMessage(text)

    expect(message).toEqual({
      kind: 'break',
      content: 'All done'
    })
  })

  it('extracts content with inline code containing brace-like patterns', () => {
    const text = '{"type": "chat", "content": "The fix uses `spawn kimi ENOENT` error handling in launchers.ts"}'
    const message = parseBuddyMessage(text)

    expect(message).toEqual({
      kind: 'message',
      text: 'The fix uses `spawn kimi ENOENT` error handling in launchers.ts'
    })
  })

  it('extracts multiline content with code blocks containing braces', () => {
    const text = '{"type": "chat", "content": "## Changes\\n\\n```json\\n{\\"key\\": \\"value\\"}\\n```\\n\\nAll done."}'
    const message = parseBuddyMessage(text)

    expect(message).toEqual({
      kind: 'message',
      text: '## Changes\n\n```json\n{"key": "value"}\n```\n\nAll done.'
    })
  })

  it('extracts content containing quote-brace pattern inside backticks', () => {
    // Matched inline-code backticks around `"}` so brace scanning skips them.
    const text = '{"type": "chat", "content": "Example closing: `"}` at the end"}'
    const message = parseBuddyMessage(text)

    expect(message).toEqual({
      kind: 'message',
      text: 'Example closing: `"}` at the end'
    })
  })

  it('ignores trailing model degeneration after a complete buddy JSON envelope', () => {
    const valid = '{"type":"chat","content":"agy，S3 写完了。commit 等你 approval。"}'
    const garbage = Array.from({ length: 200 }, () => '\n"\n}\n```').join('')
    const message = parseBuddyMessage(valid + garbage)

    expect(message).toEqual({
      kind: 'message',
      text: 'agy，S3 写完了。commit 等你 approval。'
    })
    expect((message as { text: string }).text.length).toBeLessThan(100)
  })

  it('ignores trailing degeneration after a fenced buddy JSON block', () => {
    const valid = '```json\n{"type":"chat","content":"正常收尾"}\n```'
    const garbage = Array.from({ length: 200 }, () => '\n"\n}\n```').join('')
    const message = parseBuddyMessage(valid + garbage)

    expect(message).toEqual({
      kind: 'message',
      text: '正常收尾'
    })
  })

  it('loose-extracts unescaped quotes without swallowing trailing quote-brace loops', () => {
    const text =
      '{"type": "chat", "content": "含有"引号"的摘要"}\n"\n}\n```\n"\n}\n```\n"\n}\n```'
    const message = parseBuddyMessage(text)

    expect(message).toEqual({
      kind: 'message',
      text: '含有"引号"的摘要'
    })
  })

  it('keeps parsed buddy JSON when trailing prose contains quote-brace examples', () => {
    const text =
      '{"type":"chat","content":"这是第一段"}\n后面的补充说明：配置形如 {"key": "val"}'
    const message = parseBuddyMessage(text)

    expect(message).toEqual({
      kind: 'message',
      text: '这是第一段'
    })
  })

  it('loose-extracts unescaped quotes without absorbing trailing prose and noise', () => {
    const text =
      '{"type": "chat", "content": "未转义"引号"内容"}\nHere is extra\n"\n}\n```'
    const message = parseBuddyMessage(text)

    expect(message).toEqual({
      kind: 'message',
      text: '未转义"引号"内容'
    })
  })

  it('ignores trailing noise when content has an unpaired backtick', () => {
    const valid = '{"type": "chat", "content": "注意：反引号 ` 未闭合"}'
    const garbage = Array.from({ length: 200 }, () => '\n"\n}\n```').join('')
    const message = parseBuddyMessage(valid + garbage)

    expect(message).toEqual({
      kind: 'message',
      text: '注意：反引号 ` 未闭合'
    })
    expect((message as { text: string }).text.includes('```')).toBe(false)
  })

  it('extracts buddy JSON from escaped JSON in preamble', () => {
    const text = 'Preamble \\"type\\": \\"chat\\" but real message: {"type": "chat", "content": "Working fix"}'
    const message = parseBuddyMessage(text)

    expect(message).toEqual({
      kind: 'message',
      text: 'Working fix'
    })
  })

  it('handles fully escaped JSON embedded in text', () => {
    const text = 'Summary: {\\"type\\": \\"chat\\", \\"content\\": \\"All tests pass\\"}'
    const message = parseBuddyMessage(text)

    expect(message).toEqual({
      kind: 'message',
      text: 'All tests pass'
    })
  })

  it('extracts long multiline content with preamble intact', () => {
    const text = 'Summary text here.\\n{"type": "chat", "content": "## Changes Made\\n\\n### Root Cause\\nThe `spawn kimi ENOENT` error occurs.\\n\\n### Files Changed\\n- file1.ts\\n- file2.ts\\n\\n### Verification\\nAll tests pass."}'
    const message = parseBuddyMessage(text)

    expect(message).toEqual({
      kind: 'message',
      text: '## Changes Made\n\n### Root Cause\nThe `spawn kimi ENOENT` error occurs.\n\n### Files Changed\n- file1.ts\n- file2.ts\n\n### Verification\nAll tests pass.'
    })
  })

  it('handles valid JSON after preamble without quotes in preamble', () => {
    const text = 'Done. Here is the summary.\\n\\n{"type": "chat", "content": "Summary text."}'
    const message = parseBuddyMessage(text)

    expect(message).toEqual({
      kind: 'message',
      text: 'Summary text.'
    })
  })

  it('extracts content when buddy JSON has actual newlines in content value', () => {
    const text = '所有修改看起来都正确。现在我将输出伙伴协议消息。\n{"type": "chat", "content": "## Changes Summary\n\n### Fix 1: Kimi ENOENT error\n\nThe error was fixed.\n- file1.ts\n- file2.ts\n\nAll tests pass."}'
    const message = parseBuddyMessage(text)

    expect(message).toEqual({
      kind: 'message',
      text: '## Changes Summary\n\n### Fix 1: Kimi ENOENT error\n\nThe error was fixed.\n- file1.ts\n- file2.ts\n\nAll tests pass.'
    })
  })

  it('extracts content with actual newlines and inline code backticks', () => {
    const text = 'Preamble.\n{"type": "chat", "content": "The `kimi` binary was not found in PATH.\n\nInstall with `pip install kimi-cli`."}'
    const message = parseBuddyMessage(text)

    expect(message).toEqual({
      kind: 'message',
      text: 'The `kimi` binary was not found in PATH.\n\nInstall with `pip install kimi-cli`.'
    })
  })

  it('end-to-end: Claude stream-json with preamble + buddy JSON', () => {
    // Simulate what extractClaudeOutput produces when Claude outputs:
    // "All tests pass. Let me summarize.\n\n{"type": "chat", "content": "## Changes\n\n### Fix 1..."}"
    const streamEvents = [
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [{
            type: 'text',
            text: '所有修改看起来都正确。现在我将输出伙伴协议消息。\n\n{"type": "chat", "content": "## Changes Summary\\n\\n### Fix 1: Kimi ENOENT error\\n\\nAll tests pass."}'
          }]
        }
      })
    ].join('\n')
    const outputText = extractActorOutput('claude', streamEvents)
    const message = parseBuddyMessage(outputText)

    expect(message.kind).toBe('message')
    if (message.kind === 'message') {
      expect(message.text).not.toContain('"type"')
      expect(message.text).not.toContain('"content"')
      expect(message.text).toContain('## Changes Summary')
      expect(message.text).toContain('All tests pass.')
    }
  })

  it('end-to-end: Claude output with actual newlines in buddy JSON content', () => {
    // When Claude outputs buddy JSON with actual newlines (not \n escapes) in the content value,
    // the JSON is invalid. The loose extractor should still handle it.
    const streamEvents = [
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [{
            type: 'text',
            text: '所有修改看起来都正确。现在我将输出伙伴协议消息。\n\n{"type": "chat", "content": "## Changes Summary\n\n### Fix 1: Kimi ENOENT error\n\nAll tests pass."}'
          }]
        }
      })
    ].join('\n')
    const outputText = extractActorOutput('claude', streamEvents)
    const message = parseBuddyMessage(outputText)

    expect(message.kind).toBe('message')
    if (message.kind === 'message') {
      expect(message.text).not.toContain('"type"')
      expect(message.text).not.toContain('"content"')
      expect(message.text).toContain('## Changes Summary')
    }
  })

  it('end-to-end: Claude output with preamble on same line as JSON', () => {
    // Preamble + JSON on the same line (no newline between)
    const streamEvents = [
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [{
            type: 'text',
            text: '所有修改看起来都正确。现在我将输出伙伴协议消息。{"type": "chat", "content": "## Changes Summary\\n\\nAll tests pass."}'
          }]
        }
      })
    ].join('\n')
    const outputText = extractActorOutput('claude', streamEvents)
    const message = parseBuddyMessage(outputText)

    expect(message.kind).toBe('message')
    if (message.kind === 'message') {
      expect(message.text).not.toContain('"type"')
      expect(message.text).not.toContain('"content"')
      expect(message.text).toContain('## Changes Summary')
    }
  })

  it('extracts content with unescaped quotes in content (actual newlines in JSON)', () => {
    // When Claude outputs buddy JSON with actual newlines AND unescaped " in content,
    // the JSON is invalid but loose extractor should still find the content
    const text = '所有修改看起来都正确。\n{"type": "chat", "content": "Run `echo "$PATH"` to check.\n\nAll done."}'
    const message = parseBuddyMessage(text)

    expect(message.kind).toBe('message')
    if (message.kind === 'message') {
      expect(message.text).toContain('Run')
      expect(message.text).toContain('All done.')
    }
  })

  it('real-world: preamble + buddy JSON with long markdown content', () => {
    const content = '## Changes Summary\\n\\n### Fix 1: Kimi ENOENT error\\n\\n**Root cause**: macOS GUI apps don\'t inherit the user\'s shell PATH.\\n\\n**Files changed:**\\n- **`src/main/buddy/shell-path.ts`** (new)\\n- **`src/main/index.ts`**\\n- **`src/main/buddy/launchers.ts`**\\n\\n### Tests\\n- All 151 tests pass, typecheck clean, build succeeds'
    const streamEvents = [
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [{
            type: 'text',
            text: '所有修改看起来都正确。现在我将输出伙伴协议消息。\n\n{"type": "chat", "content": "' + content + '"}'
          }]
        }
      })
    ].join('\n')
    const outputText = extractActorOutput('claude', streamEvents)
    const message = parseBuddyMessage(outputText)

    expect(message.kind).toBe('message')
    if (message.kind === 'message') {
      expect(message.text).not.toContain('"type"')
      expect(message.text).not.toContain('"content"')
      expect(message.text).toContain('## Changes Summary')
      expect(message.text).toContain('shell-path.ts')
      expect(message.text).toContain('151 tests pass')
    }
  })

  it('real-world: preamble with buddy JSON that has actual newlines in raw text', () => {
    const rawText = '所有修改看起来都正确。现在我将输出伙伴协议消息。\n{"type": "chat", "content": "## Changes Summary\\n\\nFix 1: Kimi ENOENT error (original task)"}'
    const message = parseBuddyMessage(rawText)

    expect(message.kind).toBe('message')
    if (message.kind === 'message') {
      expect(message.text).not.toContain('"type"')
      expect(message.text).not.toContain('"content"')
      expect(message.text).toContain('## Changes Summary')
      expect(message.text).toContain('Kimi ENOENT')
    }
  })

  it('real-world: chinese preamble with buddy JSON, newlines escaped as literal backslash-n', () => {
    const rawText = '所有修改看起来都正确。现在我将输出伙伴协议消息。\\n\\n{\\"type\\": \\"chat\\", \\"content\\": \\"## Changes Summary\\n\\nFix 1: Kimi ENOENT error (original task)\\"}'
    const message = parseBuddyMessage(rawText)

    expect(message.kind).toBe('message')
    if (message.kind === 'message') {
      expect(message.text).not.toContain('"type"')
      expect(message.text).not.toContain('"content"')
      expect(message.text).toContain('## Changes Summary')
      expect(message.text).toContain('Kimi ENOENT')
    }
  })

  describe('parseJsonlBuffer recovery from broken events', () => {
    it('recovers valid events after a broken JSON event', () => {
      // Simulate Claude stream-json where a tool_result event has
      // control characters that break JSON parsing, followed by valid events
      const broken = '{"type":"user","message":{"content":[{"type":"tool_result","content":"diff with\ttab"}]}}'
      const valid1 = '{"type":"assistant","message":{"content":[{"type":"text","text":"Done!"}]}}'
      const valid2 = '{"type":"result","result":"Done!","session_id":"s1"}'

      const raw = [broken, valid1, valid2].join('\n')
      const events = parseJsonlBuffer(raw)

      // Should parse at least the valid events after the broken one
      expect(events.length).toBeGreaterThanOrEqual(2)
      expect(events.some(e => e.type === 'assistant')).toBe(true)
      expect(events.some(e => e.type === 'result')).toBe(true)
    })

    it('recovers result event when tool_result has raw newlines', () => {
      // This simulates the real-world bug: a user event with tool_result
      // containing a diff with raw control chars breaks JSON parsing,
      // and the result event that follows is lost
      const brokenEvent = '{"type":"user","message":{"role":"user","content":[{"tool_use_id":"tu_1","type":"tool_result","content":"diff --git a/file.ts b/file.ts\nindex abc..def\n--- a/file.ts\n+++ b/file.ts\n@@ -1,3 +1,4 @@\n line1\n+line2\n line3"}]}}'
      const assistantEvent = '{"type":"assistant","message":{"content":[{"type":"text","text":"Based on the diff, here is my conclusion."}]}}'
      const resultEvent = '{"type":"result","subtype":"success","result":"Based on the diff, here is my conclusion.","session_id":"sess1"}'

      const raw = brokenEvent + '\n' + assistantEvent + '\n' + resultEvent
      const events = parseJsonlBuffer(raw)

      // The broken event may or may not parse, but the valid events MUST be recovered
      expect(events.some(e => e.type === 'assistant')).toBe(true)
      expect(events.some(e => e.type === 'result')).toBe(true)

      const resultEventParsed = events.find(e => e.type === 'result')
      expect(resultEventParsed?.result).toBe('Based on the diff, here is my conclusion.')
    })

    it('preserves normal JSONL parsing when no broken events', () => {
      const raw = [
        '{"type":"system","subtype":"init","session_id":"s1"}',
        '{"type":"assistant","message":{"content":[{"type":"text","text":"hello"}]}}',
        '{"type":"result","result":"hello"}'
      ].join('\n')
      const events = parseJsonlBuffer(raw)

      expect(events).toHaveLength(3)
      expect(events[0].type).toBe('system')
      expect(events[1].type).toBe('assistant')
      expect(events[2].type).toBe('result')
    })
  })

  describe('parseBuddyMessage with preamble containing tool_result content', () => {
    it('extracts buddy JSON when tool_result content appears before it', () => {
      // When extractClaudeOutput fails (e.g., broken events) and the fallback
      // parsedText includes raw tool_result content with "content":" keys,
      // looseExtractBuddyMessage must find "content":" relative to the
      // buddy JSON's "type":"chat" match, not the tool_result's "content" key
      const toolResultContent = '{"type":"user","message":{"role":"user","content":[{"tool_use_id":"tu_1","type":"tool_result","content":"diff output here"}]}}'
      const buddyJson = '{"type":"chat","content":"My conclusion after review."}'
      const text = toolResultContent + '\n' + buddyJson

      const message = parseBuddyMessage(text)

      expect(message).toEqual({
        kind: 'message',
        text: 'My conclusion after review.'
      })
    })

    it('extracts buddy JSON from fallback parsedText with raw tool_result and diff content', () => {
      // Simulates the real fallback path: extractClaudeOutput returns empty,
      // parsedText includes raw broken events + assistant text with buddy JSON
      const brokenLine1 = '{"type":"user","message":{"content":[{"type":"tool_result","content":"diff --git a/parsers.ts b/parsers.ts"}'
      const brokenLine2 = 'more diff content with "content":" keys inside'
      const assistantText = 'Here is my analysis.\n{"type":"chat","content":"Fixed the parsing bug."}'

      const text = [brokenLine1, brokenLine2, assistantText].join('\n')
      const message = parseBuddyMessage(text)

      expect(message).toEqual({
        kind: 'message',
        text: 'Fixed the parsing bug.'
      })
    })

    it('end-to-end: Claude stream with broken tool_result event', () => {
      // Full simulation of the real-world bug:
      // 1. Claude uses a tool (git diff), the tool_result has raw control chars
      // 2. The result event is recovered by parseJsonlBuffer fix
      // 3. extractClaudeOutput returns the correct text
      // 4. parseBuddyMessage extracts the buddy content
      const brokenEvent = '{"type":"user","message":{"role":"user","content":[{"tool_use_id":"tu_1","type":"tool_result","content":"diff --git a/file.ts b/file.ts\nindex abc..def\n--- a/file.ts\n+++ b/file.ts\n@@ -1,3 +1,4 @@\n line1\n+added\n line3"}]}}'
      const assistantEvent = '{"type":"assistant","message":{"content":[{"type":"text","text":"Based on the diff:\\n\\n{"type":"chat","content":"## Changes\\n\\n1. Added new line to file.ts\\n\\nAll tests pass."}"}]}}'
      const resultEvent = '{"type":"result","subtype":"success","result":"Based on the diff:\\n\\n{\\"type\\":\\"chat\\",\\"content\\":\\"## Changes\\\\n\\\\n1. Added new line to file.ts\\\\n\\\\nAll tests pass.\\"}","session_id":"sess1"}'

      const raw = [
        '{"type":"system","subtype":"init","session_id":"sess1"}',
        '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"tu_1","name":"Bash","input":{"command":"git diff"}}]}}',
        brokenEvent,
        assistantEvent,
        resultEvent
      ].join('\n')

      const extracted = extractActorOutput('claude', raw)
      const message = parseBuddyMessage(extracted)

      expect(message.kind).toBe('message')
      if (message.kind === 'message') {
        expect(message.text).not.toContain('diff --git')
        expect(message.text).not.toContain('"type"')
        expect(message.text).toContain('## Changes')
        expect(message.text).toContain('All tests pass.')
      }
    })
  })
})

describe('ACP progress and final envelopes', () => {
  const intro = JSON.stringify({ type: 'chat', content: 'checking' })
  const final = JSON.stringify({ type: 'chat', content: 'answer "}{", \n nested', meta: { ok: true } })
  const done = JSON.stringify({ type: 'break', content: 'reviewed' })
  const empty = JSON.stringify({ type: 'chat', content: ' ' })

  it('keeps the last substantive reply and preserves CLI first-envelope semantics', () => {
    const raw = intro + final + '\n' + empty
    expect(parseAcpReply(raw)).toEqual(parseBuddyMessage(final))
    expect(parseBuddyMessage(raw)).toEqual(parseBuddyMessage(intro))
    expect(parseAcpReply(intro + done + empty)).toEqual(parseBuddyMessage(done))
  })

  it('never promotes quoted or trailing examples into a break', () => {
    for (const raw of [intro + ' example ' + done, intro + done + 'junk', intro + '{}' + done,
      intro + JSON.stringify({type:'chat', content:done}), intro + done.slice(0,-1)]) {
      expect(parseAcpReply(raw).kind).toBe('message')
    }
  })
})

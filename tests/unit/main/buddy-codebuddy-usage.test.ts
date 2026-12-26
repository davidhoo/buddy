import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CodeBuddyUsage, readCodeBuddyRounds } from '../../../src/main/buddy/codebuddy-usage'
import { BuddyStore } from '../../../src/main/buddy/store'
import { BuddyRunner } from '../../../src/main/buddy/runner'

const roots: string[] = []
async function makeRoot() {
  const root = await mkdtemp(join(tmpdir(), 'buddy-codebuddy-usage-'))
  roots.push(root)
  return root
}
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

const usage = (input: number, credit: number) => ({
  prompt_tokens: input, completion_tokens: 10, credit,
  cache_read_input_tokens: 0, prompt_tokens_details: { cached_tokens: input - 10 },
  prompt_cache_hit_tokens: input - 10
})
const frame = (message: string, input: number, credit: number, total: number) => ({
  'codebuddy.ai/requestId': 'request', 'codebuddy.ai/messageId': message,
  'codebuddy.ai/requestCredits': { request: total, unrelated: 999 },
  usage: usage(input, credit), privateField: 'do-not-store'
})
const start = Date.parse('2026-12-26T06:00:00Z')
function row(request: string, message: string, offset: number, input: number, credit: number) {
  return JSON.stringify({ sessionId: 'demo', timestamp: start + offset, providerData: {
    conversationRequestId: request, messageId: message, rawUsage: usage(input, credit), requestModelId: 'hy4.1-flash'
  } })
}

describe('CodeBuddy ACP accounting', () => {
  it('counts calls once, respects cumulative credit snapshots and ignores context occupancy', () => {
    const turn = new CodeBuddyUsage()
    turn.observe({ used: 12000, size: 200000, 'codebuddy.ai/requestCredits': { previous: 30 } })
    expect(turn.totals().input).toBeUndefined()
    expect(turn.totals().credits).toBeUndefined()
    turn.observe(frame('a', 120, .1, .1))
    turn.observe(frame('b', 80, .2, .5))
    turn.observe(frame('a', 120, .1, .1))
    expect(turn.totals()).toMatchObject({ input: 200, output: 20, cache: 180, credits: .5 })
  })

  it('pairs normalized and raw frames by cache value without cross-contaminating or collapsing identical calls', () => {
    const turn = new CodeBuddyUsage()
    for (const n of [1, 2]) {
      turn.observe({
        'codebuddy.ai/requestId': 'request', 'codebuddy.ai/messageId': 'normalized-' + n,
        usage: { inputTokens: 120, outputTokens: 10, inputTokensDetails: [{ cached_tokens: 110 }] }
      })
      if (n === 1) expect(turn.totals()).toMatchObject({ input: 120, output: 10, cache: 110 })
      turn.observe(frame('raw-' + n, 120, .1, n * .1))
    }
    expect(turn.totals()).toMatchObject({ input: 240, output: 20, cache: 220, credits: .2 })

    const mixedCache = new CodeBuddyUsage()
    mixedCache.observe({
      'codebuddy.ai/requestId': 'request', 'codebuddy.ai/messageId': 'norm-hi',
      usage: { inputTokens: 120, outputTokens: 10, inputTokensDetails: [{ cached_tokens: 110 }] }
    })
    mixedCache.observe({
      'codebuddy.ai/requestId': 'request', 'codebuddy.ai/messageId': 'norm-lo',
      usage: { inputTokens: 120, outputTokens: 10, inputTokensDetails: [{ cached_tokens: 50 }] }
    })
    mixedCache.observe({
      'codebuddy.ai/requestId': 'request', 'codebuddy.ai/messageId': 'raw-hi',
      usage: { prompt_tokens: 120, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 110 }, credit: .1 }
    })
    mixedCache.observe({
      'codebuddy.ai/requestId': 'request', 'codebuddy.ai/messageId': 'raw-lo',
      usage: { prompt_tokens: 120, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 50 }, credit: .1 }
    })
    expect(mixedCache.totals()).toMatchObject({ input: 240, output: 20, cache: 160, credits: .2 })

    // Unmatched extra normalized frame stays counted rather than silently dropping a genuine call.
    mixedCache.observe({
      'codebuddy.ai/requestId': 'request', 'codebuddy.ai/messageId': 'norm-extra',
      usage: { inputTokens: 120, outputTokens: 10, inputTokensDetails: [{ cached_tokens: 30 }] }
    })
    expect(mixedCache.totals()).toMatchObject({ input: 360, output: 30, cache: 190, credits: .2 })
  })

  it('falls back to conversationRequestId for requestCredits without double-counting or overwriting explicit zero', () => {
    const turn = new CodeBuddyUsage()
    turn.observe({
      'codebuddy.ai/requestId': 'req-1',
      'codebuddy.ai/conversationRequestId': 'conv-1',
      'codebuddy.ai/messageId': 'm1',
      'codebuddy.ai/requestCredits': { 'conv-1': .5, unrelated: 99 },
      usage: usage(120, .1)
    })
    expect(turn.totals()).toMatchObject({ input: 120, output: 10, cache: 110, credits: .5 })

    const explicitZero = new CodeBuddyUsage()
    explicitZero.observe({
      'codebuddy.ai/requestId': 'req-2',
      'codebuddy.ai/conversationRequestId': 'conv-2',
      'codebuddy.ai/messageId': 'm2',
      'codebuddy.ai/requestCredits': { 'req-2': 0, 'conv-2': .8 },
      usage: usage(100, 0)
    })
    expect(explicitZero.totals()).toMatchObject({ input: 100, output: 10, cache: 90, credits: 0 })
  })

  it('keeps request tokens when a credit-usage stage row flushes late, and drops ambiguous stage rows', async () => {
    const root = await makeRoot()
    const project = join(root, 'projects')
    await mkdir(project, { recursive: true })
    const stageRow = (request: string, stageId: string, offset: number, credit: number) => JSON.stringify({
      sessionId: 'demo', type: 'credit-usage', timestamp: start + offset,
      providerData: { conversationRequestId: request, stageId, credit }
    })
    await writeFile(join(project, 'demo.jsonl'), [
      row('r1', 'a', 6000, 100, 0),
      stageRow('r1', 's1', 12500, .4),
      row('r2', 'b', 16000, 80, 0),
      stageRow('r2', 's2', 25000, .9),
      row('r3', 'c', 26000, 50, .2)
    ].join('\n'))
    const windows = [
      { runId: 'run1', start: start + 5000, end: start + 11000 },
      { runId: 'run2', start: start + 15000, end: start + 21000 },
      { runId: 'run3', start: start + 24000, end: start + 30000 }
    ]
    const matched = await readCodeBuddyRounds('demo', windows, root)
    expect(matched.get('run1')?.totals()).toMatchObject({ input: 100, output: 10, cache: 90, credits: .4 })
    expect(matched.get('run2')?.totals()).toMatchObject({ input: 80, output: 10, cache: 70, credits: 0 })
    expect(matched.get('run3')?.totals()).toMatchObject({ input: 50, output: 10, cache: 40, credits: .2 })
  })

  it('keeps metadata scoped to the active CodeBuddy session and persists only numeric counters', async () => {
    const root = await makeRoot()
    const fake = join(root, 'agent.cjs')
    const updates = [
      { 'codebuddy.ai/requestId': 'request', 'codebuddy.ai/messageId': 'normalized',
        usage: { inputTokens: 120, outputTokens: 10, inputTokensDetails: [{ cached_tokens: 110 }] } },
      frame('a', 120, .1, .1), frame('a', 120, .1, .1), frame('b', 80, .2, .3)
    ]
    await writeFile(fake, `
      const send = data => console.log(JSON.stringify({jsonrpc:'2.0', ...data}))
      require('node:readline').createInterface({input: process.stdin}).on('line', line => {
        const {id,method} = JSON.parse(line)
        if (method === 'initialize') send({id,result:{protocolVersion:1,agentCapabilities:{}}})
        else if (method === 'session/new') send({id,result:{sessionId:'demo'}})
        else if (method === 'session/prompt') {
          const emit = (sessionId,meta) => send({method:'session/update',params:{sessionId,
            update:{sessionUpdate:'usage_update',used:8000,size:10000,_meta:meta}}})
          emit('other', ${JSON.stringify(frame("other", 999, 9, 9))})
          for(const meta of ${JSON.stringify(updates)}) emit('demo',meta)
          send({method:'session/contentDelta',params:{text:'done'}})
          send({id,result:{stopReason:'end_turn'}})
        } else if(id) send({id,result:{}})
      })
    `)
    const store = new BuddyStore(root)
    await store.updateGlobalSettings({ max_rounds: 1 })
    const task = await store.createTask({ task_id: 'test', repo_root: root, settings: {
      implementer_actor: 'codebuddy', reviewer_actor: 'codex',
      launchers: { codebuddy: { command: process.execPath, args: [fake], protocol: 'acp',
        env: { CODEBUDDY_CONFIG_DIR: root }, timeout_seconds: 10 } }
    } })
    await new BuddyRunner(store).startTask('test', { workspace_key: task.workspace_key, actor: 'codebuddy' })
    const stats = await store.getTaskStats('test', task.workspace_key)
    expect(stats).toMatchObject({ totalInputTokens: 200, totalOutputTokens: 20, totalCacheReadTokens: 180, totalCredits: .3 })
    expect(stats?.totalCostUsd).toBeUndefined()
    const [entry] = await store.readTranscriptJsonl('test', task.workspace_key)
    const log = await readFile(join(store.taskDirectory('test', task.workspace_key), 'artifacts', entry.meta!.run_id + '-events.jsonl'), 'utf8')
    expect(log).not.toMatch(/do-not-store|requestCredits|messageId|_meta/)
  })

  it.each(['', 'project'])('fills legacy rounds from projects/%s without changing history or duplicating native data', async folder => {
    const root = await makeRoot()
    const store = new BuddyStore(root)
    const task = await store.createTask({ task_id: 'test', repo_root: root, settings: {
      launchers: { codebuddy: { command: 'codebuddy', args: ['--acp'], protocol: 'acp',
        env: { CODEBUDDY_CONFIG_DIR: root }, timeout_seconds: 10 } }
    } })
    const ws = task.workspace_key
    const dir = store.taskDirectory('test', ws)
    await store.updateTaskState('test', ws, state => ({ ...state, actor_sessions: { codebuddy: 'demo' } }))
    const transcript = [1, 2].map(i => JSON.stringify({
      role: 'codebuddy', content: 'done', ts: new Date(start + i * 10000).toISOString(),
      meta: { round: i, run_id: 'run' + i, elapsed_ms: 5000 }
    })).join('\n') + '\n'
    await writeFile(join(dir, 'transcript.jsonl'), transcript)
    const first = join(dir, 'artifacts', 'run1-events.jsonl')
    await writeFile(first, '{"type":"acp.result","usage":{}}\n')
    await writeFile(join(dir, 'artifacts', 'run2-events.jsonl'), '{"type":"acp.result","usage":{"inputTokens":75}}\n')
    expect((await store.getTaskStats('test', ws))?.tokenAvailability?.input).toBe(false)
    const project = join(root, 'projects', folder)
    await mkdir(project, { recursive: true })
    await writeFile(join(project, 'demo.jsonl'), [
      row('previous', 'other', 100, 500, 10), row('r1', 'a', 6000, 100, .1), row('r1', 'a', 6000, 100, .1),
      row('r1', 'b', 10943, 80, .2), 'malformed', row('r2', 'c', 19000, 70, 0),
      row('future', 'd', 22000, 500, 10)
    ].join('\n'))
    const live = new CodeBuddyUsage()
    live.observe(frame('live-only-id', 100, .1, .1))
    const matched = await readCodeBuddyRounds('demo', [{ runId: 'run1', start: start + 5000, end: start + 11000 }], root)
    expect(live.totals(matched.get('run1'))).toMatchObject({ input: 180, output: 20, cache: 160, credits: .3 })
    expect(await store.getRoundEvents('test', 'run1', ws, 'codebuddy')).toMatchObject({
      inputTokens: 180, outputTokens: 20, cacheReadTokens: 160, credits: .3, model: 'hy4.1-flash'
    })
    expect(await store.getTaskStats('test', ws)).toMatchObject({
      totalInputTokens: 255, totalOutputTokens: 30, totalCacheReadTokens: 220, totalCredits: .3, creditsAvailable: true
    })
    expect(await store.getTaskStats('test', ws, { afterRound: 1 })).toMatchObject({ totalInputTokens: 75, totalCredits: 0 })
    expect(await readFile(first, 'utf8')).toBe('{"type":"acp.result","usage":{}}\n')
    expect(await readFile(join(dir,'transcript.jsonl'), 'utf8')).toBe(transcript)
    const windows = ['a', 'b'].map(runId => ({ runId, start, end: start + 30000 }))
    expect((await readCodeBuddyRounds('demo', windows, root)).size).toBe(0)
    expect((await readCodeBuddyRounds('../demo', windows.slice(0,1), root)).size).toBe(0)
  })
})

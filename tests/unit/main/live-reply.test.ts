import { describe, expect, it } from 'vitest'
import { BodyDecoder, LiveRun } from '../../../src/main/buddy/live-reply'
import { BuddyEventBus } from '../../../src/main/buddy/events'
import { applyLivePatch, reconcileTimeline } from '../../../src/shared/live-reply'

describe('live assistant text', () => {
  it('decodes fenced envelopes across every escape boundary before the end', () => {
    const raw = '\x60\x60\x60json\n{"type":"break","content":"中\\n\\"文\\"\\ud83d\\ude03\\\\'
    const decoder = new BodyDecoder()
    const chunks = raw.split('').map(c => decoder.push(c))
    expect(chunks.join('')).toBe('中\n"文"😃\\')
    expect(chunks).toContain('😃')
    expect(decoder.push('"}\n\x60\x60\x60')).toBe('')
    expect(new BodyDecoder().push('ordinary text')).toBe('ordinary text')
    expect(new BodyDecoder().push('{"content":"here')).toBe('here')
  })

  it('streams consecutive envelopes even without an intervening tool, ignoring trailing prose', () => {
    const raw = ['进度','最终内容',''].map(content => JSON.stringify({type:'chat',content})).join('\n')
    expect(new BodyDecoder().push(raw)).toBe('进度')
    for (const parts of [[raw], raw.split('')]) {
      const decoder = new BodyDecoder()
      expect(parts.map(part => decoder.push(part, 'acp')).join('')).toBe('进度最终内容')
      expect(decoder.push(' example ' + raw, 'acp')).toBe('')
    }
  })

  it('keeps actions paired, never leaks tool text, ignores late and replayed patches', () => {
    const events = new BuddyEventBus()
    const abort = new AbortController()
    const run = new LiveRun(events, 'ws', 'task', 'run', 'claude', 1, abort.signal, true)
    const add = (text: string) => run.line('claude', JSON.stringify({
      type: 'stream_event', event: {type: 'content_block_delta', delta: {type: 'text_delta', text}}
    }))
    add('{"type":"chat","content":"先')
    expect(run.current()?.text).toBe('先')
    run.action('read', 'running', 'before')
    run.action('read', 'done', 'before')
    add('检查"}')
    run.line('claude', JSON.stringify({type:'assistant',message:{content:[{type:'text', text:'duplicate'}]}}))
    run.action('read', 'running', 'abc')
    run.line('claude', JSON.stringify({type:'user',message:{content:[{type:'tool_result',tool_use_id:'abc',content:'private'}]}}))
    expect(run.current()?.actions).toMatchObject([{id:'before',label:'read',status:'done'},{id:'abc',label:'read',status:'done',output:'private'}])
    expect(run.current()?.segments?.map(s=>s.kind)).toEqual(['text','action','text','action'])
    expect(run.current()?.text).toBe('先检查')
    const retry = applyLivePatch(run.current(), {attempt:2,seq:1,change:{kind:'start',incremental:true}})
    expect(retry.text).toBe('')
    expect(applyLivePatch(retry, {attempt:1,seq:10,change:{kind:'append',text:'old'}})).toBe(retry)
    expect(applyLivePatch(retry, {attempt:2,seq:1,change:{kind:'append',text:'same'}})).toBe(retry)
    abort.abort()
    add('too late')
    expect(run.current()?.text).toBe('先检查')
  })

  it('keeps tool input and output out of正文 while redacting bounded previews', () => {
    const run = new LiveRun(new BuddyEventBus(), 'w','t','r','codex',1,new AbortController().signal,false)
    run.action('fetch','running','id',{arg:'token=synthetic-test-token'})
    run.action('Tool','done','id','Bearer '+ 'test'.repeat(10))
    expect(run.current()?.text).toBe('')
    expect(run.current()?.actions[0]).toMatchObject({id:'id',label:'fetch',status:'done',output:'[REDACTED]'})
    expect(JSON.parse(run.current()?.actions[0].input??'{}')).toEqual({arg:'[REDACTED]'})
  })

  it('pairs actual Antigravity step_index ACTIVE/DONE, preserves chronology, duration, full command and exit status',()=>{
    const run=new LiveRun(new BuddyEventBus(),'w','t','r','agy',1,new AbortController().signal,true)
    const step=(data:unknown)=>run.line('agy',JSON.stringify({event:'step_update',step_update:data}))
    step({step_type:'agent_response',text_delta:'正在核对。'})
    step({step_type:'tool',step_index:7,state:'ACTIVE',tool_name:'run_command',tool_info:{parameters:{CommandLine:'go vet ./... && go test ./...'}}})
    step({step_type:'tool',step_index:7,state:'DONE',duration_seconds:37.25,tool_name:'run_command',tool_info:{parameters:{CommandLine:'go vet ./... && go test ./...'},output:'Command exited with code 1.\nFAIL'}})
    step({step_type:'agent_response',text_delta:'修复后重试。'})
    step({step_type:'tool',step_index:8,state:'ACTIVE',tool_name:'read_file',tool_info:{parameters:{Path:'src/main.go'}}})
    step({step_type:'tool',step_index:8,state:'DONE',duration_seconds:.2,tool_name:'read_file',tool_info:{parameters:{Path:'src/main.go'},output:'first line'}})
    step({step_type:'agent_response',text_delta:'已完成。'})
    const r=run.current()!
    expect(r.segments?.map(s=>s.kind)).toEqual(['text','action','text','action','text'])
    expect(r.actions).toHaveLength(2)
    expect(r.actions[0]).toMatchObject({id:'agy:7',target:'go vet ./... && go test ./...',status:'error',exitCode:1,durationMs:37250,output:'Command exited with code 1.\nFAIL'})
    expect(r.actions[1]).toMatchObject({id:'agy:8',target:'src/main.go',status:'done',durationMs:200,output:'first line'})
    expect(reconcileTimeline(r,'正在核对。修复后重试。已完成。').segments).toEqual(r.segments)
  })

  it('retains separate Codex message items and does not append cumulative duplicates',()=>{
    const run=new LiveRun(new BuddyEventBus(),'w','t','r','codex',1,new AbortController().signal,false)
    const line=(x:unknown)=>run.line('codex',JSON.stringify(x))
    line({type:'item.completed', item:{type:'agent_message',id:'a',text:'先检查。'}})
    line({type:'item.started',item:{type:'command_execution',id:'c',command:'npm test',status:'in_progress'}})
    line({type:'item.completed',item:{type:'command_execution',id:'c',command:'npm test',aggregated_output:'ok',exit_code:0,status:'completed'}})
    line({type:'item.completed',item:{type:'agent_message',id:'b',text:'已完成。'}})
    line({type:'item.completed',item:{type:'agent_message',id:'b',text:'已完成。'}})
    expect(run.current()?.segments?.map(s=>s.kind)).toEqual(['text','action','text'])
    expect(run.current()?.text).toBe('先检查。已完成。')
    expect(reconcileTimeline(run.current()!,'已完成。').text).toBe('先检查。已完成。')
  })
  it('treats Codex items as snapshots, filters reasoning and excludes tool envelopes', () => {
    const run = new LiveRun(new BuddyEventBus(), 'w','t','r','codex',1,new AbortController().signal,false)
    for (const text of ['a','ab','ab']) run.line('codex', JSON.stringify({item:{type:'agent_message',text}}))
    run.line('codex', JSON.stringify({item:{type:'reasoning',text:'hidden'}}))
    run.line('opencode', JSON.stringify({type:'tool_use',part:{tool:'shell',state:{output:'{"type":"break","content":"fake"}'}}}))
    expect(run.current()).toMatchObject({text:'ab',incremental:false})
    expect(JSON.stringify(run.current())).not.toContain('fake')
  })
})

// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LivePatch, LiveReply } from '../../../src/shared/live-reply'
import type { TaskEventEnvelope } from '../../../src/shared/types'
import { RunningStatusMessage } from '../../../src/renderer/components/RunningStatusMessage'

const listeners=new Set<(envelope:TaskEventEnvelope)=>void>()
const mocks=vi.hoisted(()=>({snapshot:vi.fn()}))
vi.mock('../../../src/renderer/lib/api',()=>({api:{
  getLiveReply:(...args:unknown[])=>mocks.snapshot(...args),
  onTaskEvent:(callback:(envelope:TaskEventEnvelope)=>void)=>{
    listeners.add(callback);return()=>listeners.delete(callback)
  }
}}))
vi.mock('../../../src/renderer/hooks/useI18n',()=>({useT:()=> (key:string)=>key,useLanguage:()=> 'zh-CN'}))

function emit(patch:LivePatch, workspace='ws', run='run-1'){
  const envelope:TaskEventEnvelope={workspace_key:workspace,task_id:'demo',event:{seq:patch.seq,type:'actor.stdout',actor:'cursor',ts:new Date().toISOString(),run_id:run,payload:{patch}}}
  listeners.forEach(listener=>listener(envelope))
}
function bodyText(el:HTMLElement){return Array.from(el.querySelectorAll('[data-stream-text]')).map(n=>n.textContent).join('')}
function Harness({workspace='ws',run='run-1'}:{workspace?:string;run?:string}){
  return <RunningStatusMessage actor="cursor" implementer="cursor" round={1} startedAt="2026-12-26T06:00:00Z" workspace={workspace} task="demo" run={run} incomplete={false}/>
}

describe('live patches and snapshot recovery',()=>{
  beforeEach(()=>{
    listeners.clear();mocks.snapshot.mockReset();mocks.snapshot.mockResolvedValue(undefined)
    vi.stubGlobal('requestAnimationFrame',(cb:FrameRequestCallback)=>setTimeout(()=>cb(performance.now()),0))
    vi.stubGlobal('cancelAnimationFrame',(id:number)=>clearTimeout(id))
  })
  afterEach(()=>{cleanup();listeners.clear();vi.unstubAllGlobals()})
  it('renders real deltas and tools independently; ignores other workspace/run and stale attempts',async()=>{
    const {container}=render(<Harness/>)
    await act(async()=>{
      emit({attempt:1,seq:1,change:{kind:'start',incremental:true}})
      emit({attempt:1,seq:2,change:{kind:'append',text:'哈'}})
      emit({attempt:1,seq:3,change:{kind:'append',text:'哈\n下一行 有空格'}})
      emit({attempt:1,seq:4,change:{kind:'action',action:{id:'t1',label:'read file',status:'running',input:'file.ts'}}})
      emit({attempt:1,seq:5,change:{kind:'append',text:'后文继续'}})
      emit({attempt:1,seq:6,change:{kind:'append',text:'foreign'}},'other')
      emit({attempt:1,seq:6,change:{kind:'append',text:'wrong run'}},'ws','other')
    })
    await waitFor(()=>expect(bodyText(container).replace(/\n/g,'')).toBe('哈哈下一行 有空格后文继续'))
    expect(container.querySelector('[data-stream-text] br')).not.toBeNull()
    fireEvent.click(container.querySelector('.turn-tool-row')!)
    expect(screen.getAllByText('read file').length).toBeGreaterThan(0)
    expect(screen.getByText('file.ts')).toBeInTheDocument()
    expect(bodyText(container)).not.toContain('file.ts')
    await act(async()=>{
      emit({attempt:2,seq:1,change:{kind:'start',incremental:true}})
      emit({attempt:1,seq:7,change:{kind:'append',text:'old attempt'}})
      emit({attempt:2,seq:2,change:{kind:'append',text:'new attempt'}})
      emit({attempt:2,seq:2,change:{kind:'append',text:'duplicate'}})
    })
    await waitFor(()=>expect(bodyText(container)).toBe('new attempt'))
  })
  it('subscribes before snapshot settles and reconciles replayed patches',async()=>{
    let resolve!: (value:LiveReply)=>void
    mocks.snapshot.mockReturnValue(new Promise<LiveReply>(r=>{resolve=r}))
    const {container,rerender}=render(<Harness/>)
    await act(async()=>{
      emit({attempt:1,seq:2,change:{kind:'append',text:'already saved'}})
      emit({attempt:1,seq:3,change:{kind:'append',text:' plus later'}})
      resolve({attempt:1,seq:2,incremental:true,text:'already saved',actions:[]})
    })
    await waitFor(()=>expect(bodyText(container)).toBe('already saved plus later'))
    mocks.snapshot.mockResolvedValue({attempt:1,seq:3,incremental:true,text:'different workspace',actions:[]})
    rerender(<Harness workspace="other"/>)
    await waitFor(()=>expect(bodyText(container)).toBe('different workspace'))
  })
})

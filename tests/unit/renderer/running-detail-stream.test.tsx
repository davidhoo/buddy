import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { RunningStatusMessage } from '../../../src/renderer/components/RunningStatusMessage'
import { LiveRun } from '../../../src/main/buddy/live-reply'
import { BuddyEventBus } from '../../../src/main/buddy/events'
import type { LiveReply } from '../../../src/shared/live-reply'

const mock=vi.hoisted(()=>({reply:undefined as LiveReply|undefined}))
vi.mock('../../../src/renderer/hooks/useLiveReply',()=>({useLiveReply:()=>mock.reply}))
vi.mock('../../../src/renderer/hooks/useI18n',()=>({useT:()=> (key:string)=>key,useLanguage:()=> 'zh-CN'}))

describe('Orca-style running reply',()=>{
  it('keeps repeated Chinese and whitespace in body, with separate tool actions and no duplicate final flush',()=>{
    const run=new LiveRun(new BuddyEventBus(),'ws','demo','run','cursor',1,new AbortController().signal,true)
    for(const event of [
      {type:'assistant',timestamp_ms:1,message:{content:[{type:'text',text:'哈'}]}},
      {type:'assistant',timestamp_ms:2,message:{content:[{type:'text',text:'哈'}]}},
      {type:'assistant',timestamp_ms:3,message:{content:[{type:'text',text:'\n下一行 有空格'}]}},
      {type:'tool_call',subtype:'started',tool_call_id:'t1',tool_call:{readToolCall:{args:{path:'src/a.ts'}}}},
      {type:'assistant',timestamp_ms:4,message:{content:[{type:'text',text:'后文继续'}]}},
      {type:'assistant',message:{content:[{type:'text',text:'哈哈\n下一行 有空格后文继续'}]}},
      {type:'tool_call',subtype:'completed',tool_call_id:'t1',tool_call:{readToolCall:{result:'success'}}},
      {type:'connection',subtype:'reconnecting'}
    ])run.line('cursor',JSON.stringify(event))
    mock.reply=run.current()
    expect(mock.reply?.text).toBe('哈哈\n下一行 有空格后文继续')
    expect(mock.reply?.actions[0]).toMatchObject({id:'t1',label:'read',status:'done',target:'src/a.ts',output:'success'})
    const html=renderToStaticMarkup(<RunningStatusMessage actor="cursor" implementer="cursor" round={1} startedAt="2026-12-26T06:00:00Z" workspace="ws" task="demo" run="run" incomplete={false}/>)
    expect(html).toContain('stream-body')
    expect(html).toContain('哈哈')
    expect(html).toContain('后文继续')
    expect(html).toContain('src/a.ts')
    expect(html.indexOf('哈哈')).toBeLessThan(html.indexOf('src/a.ts'))
    expect(html.indexOf('src/a.ts')).toBeLessThan(html.indexOf('后文继续'))
    expect(html).not.toContain('running-detail-panel')
    expect(html.match(/哈哈/g)?.length).toBe(1)
  })
})

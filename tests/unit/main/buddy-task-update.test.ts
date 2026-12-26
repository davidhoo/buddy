import { mkdtemp,writeFile,appendFile,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe,it,expect } from 'vitest'
import { BuddyStore } from '../../../src/main/buddy/store'
import { JsonlCache } from '../../../src/main/buddy/jsonl-cache'
import { taskUpdateCursor,mergeTaskUpdate } from '../../../src/shared/task-update'

describe('append-only task snapshots',()=>{
 it('sends only appended rows and resets safely for incompatible or missing cursors',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buddy-delta-'))
  try{
   const store=new BuddyStore(root),t=await store.createTask({task_id:'demo',repo_root:root})
   await store.appendTranscript(t.task,t.workspace_key,'codebuddy','first reply',{round:1})
   const prior=await store.getTaskDetail(t.task,t.workspace_key)
   const cursor=taskUpdateCursor(prior)
   expect(cursor).toBeDefined()
   await store.appendTranscript(t.task,t.workspace_key,'agy','second reply',{round:2})
   await store.appendTaskEvent(t.task,t.workspace_key,{type:'fixture',payload:{}})
   const update=await store.getTaskUpdate(t.task,t.workspace_key,cursor)
   expect(update.reset).toBe(false);expect(update.transcript.map(r=>r.content)).toEqual(['second reply'])
   expect(update.events).toHaveLength(1)
   const merged=mergeTaskUpdate(prior,update)
   expect(merged).toEqual(await store.getTaskDetail(t.task,t.workspace_key))
   const unchanged=await store.getTaskUpdate(t.task,t.workspace_key,taskUpdateCursor(merged))
   expect(unchanged.events).toHaveLength(0);expect(unchanged.transcript).toHaveLength(0)
   expect(mergeTaskUpdate(merged,unchanged).transcript).toBe(merged.transcript)
   expect((await store.getTaskUpdate(t.task,t.workspace_key,{...cursor!,transcriptSignature:'invalid'})).reset).toBe(true)
   // A rewritten file with identical boundary seq/ts must still reset.
   const rows=merged.transcript.map((row,i)=>({...row,content:i===0?'edited reply':row.content}))
   await writeFile(store.transcriptJsonlPath(t.task,t.workspace_key),rows.map(r=>JSON.stringify(r)).join('\n')+'\n')
   expect((await store.getTaskUpdate(t.task,t.workspace_key,taskUpdateCursor(merged))).reset).toBe(true)
   await writeFile(store.transcriptJsonlPath(t.task,t.workspace_key),'{"role":"human","content":"legacy","ts":"2026-12-26T00:00:00Z"}\n')
   expect((await store.getTaskUpdate(t.task,t.workspace_key,cursor)).reset).toBe(true)
  }finally{await rm(root,{recursive:true,force:true})}
 })
 it('handles split multibyte append and same-inode replacement without duplicating rows',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buddy-jsonl-'))
  try{
   const path=join(root,'data.jsonl'), cache=new JsonlCache<{text:string}>(line=>[JSON.parse(line)])
   await writeFile(path,'{"text":"one"}\n')
   expect(await cache.read(path)).toEqual([{text:'one'}])
   const data=Buffer.from('{"text":"你好"}\n')
   await appendFile(path,data.subarray(0,11))
   expect(await cache.read(path)).toEqual([{text:'one'}])
   await appendFile(path,data.subarray(11))
   expect(await cache.read(path)).toEqual([{text:'one'},{text:'你好'}])
   await writeFile(path,'{"text":"new replacement"}\n{"text":"second"}\n')
   expect(await cache.read(path)).toEqual([{text:'new replacement'},{text:'second'}])
   await writeFile(path,'{"text":"solo"}')
   expect(await cache.read(path)).toEqual([{text:'solo'}])
   await appendFile(path,'\n{"text":"next"}\n')
   expect(await cache.read(path)).toEqual([{text:'solo'},{text:'next'}])
  }finally{await rm(root,{recursive:true,force:true})}
 })
})

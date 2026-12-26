import { mkdtemp,mkdir,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe,it,expect } from 'vitest'
import { BuddyStore } from '../../../src/main/buddy/store'
import { BuddyRunner } from '../../../src/main/buddy/runner'
describe('local task search and archive',()=>{
 it('searches visible task history, scopes same names, and retains archive history on restore',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buddy-search-'))
  try{
    const store=new BuddyStore(root)
    const a=join(root,'one'),b=join(root,'two')
    await mkdir(a);await mkdir(b)
    const t1=await store.createTask({task_id:'same',repo_root:a,task_text:'other brief',context_text:'hiddenonly'})
    const t2=await store.createTask({task_id:'same',repo_root:b,task_text:'other brief'})
    await store.appendTranscript(t1.task,t1.workspace_key,'codebuddy','first unrelated')
    await store.appendTranscript(t1.task,t1.workspace_key,'human','报告搜索关键字')
    await store.appendTranscript(t2.task,t2.workspace_key,'system','报告搜索关键字')
    const result=await store.searchTasks('搜索关键字')
    expect(result.hits).toEqual([{task_id:'same',workspace_key:t1.workspace_key,field:'transcript',snippet:'报告搜索关键字',transcriptIndex:1}])
    expect((await store.searchTasks('hiddenonly')).hits).toHaveLength(0)
    expect((await store.searchTasks('same')).hits).toHaveLength(2)
    await expect(store.setTaskArchived(t1.task,t1.workspace_key,true)).rejects.toThrow()
    await store.updateTaskState(t1.task,t1.workspace_key,s=>({...s,status:'DONE'}))
    const prior=(await store.getTaskDetail(t1.task,t1.workspace_key)).transcript
    await store.setTaskArchived(t1.task,t1.workspace_key,true)
    expect((await store.getTasks()).find(t=>t.workspace_key===t1.workspace_key)?.archived_at).toBeTruthy()
    expect((await store.getTasks()).find(t=>t.workspace_key===t2.workspace_key)?.archived_at).toBeFalsy()
    await expect(new BuddyRunner(store,{executeLaunchers:false}).startTask(t1.task,{workspace_key:t1.workspace_key})).rejects.toThrow(/Unarchive/)
    await store.setTaskArchived(t1.task,t1.workspace_key,false)
    expect((await store.getTaskDetail(t1.task,t1.workspace_key)).transcript).toEqual(prior)
  }finally{await rm(root,{recursive:true,force:true})}
 })
})

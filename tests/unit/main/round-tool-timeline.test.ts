import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe,expect,it} from 'vitest'
import {BuddyStore} from '../../../src/main/buddy/store'
import {reconcileTimeline} from '../../../src/shared/live-reply'

describe('round execution timeline',()=>{
  it('replays existing Antigravity logs on demand and keeps action details and text order',async()=>{
    const root=await mkdtemp(join(tmpdir(),'buddy-timeline-'))
    try{
      const store=new BuddyStore(root)
      const task=await store.createTask({task_id:'timeline-fixture',repo_root:root,settings:{implementer_actor:'agy'}})
      const dir=join(task.path,'artifacts');await mkdir(dir,{recursive:true})
      const step=(step_update:unknown)=>({event:'step_update',step_update})
      const rows=[
        step({step_type:'tool',step_index:1,state:'ACTIVE',tool_name:'run_command',tool_info:{parameters:{CommandLine:'go test ./...'}}}),
        step({step_type:'tool',step_index:1,state:'DONE',duration_seconds:37,tool_name:'run_command',tool_info:{parameters:{CommandLine:'go test ./...'},output:'Command exited with code 1.\nFAIL'}}),
        step({step_type:'agent_response',text_delta:'修复。'}),
        step({step_type:'tool',step_index:2,state:'ACTIVE',tool_name:'run_command',tool_info:{parameters:{CommandLine:'go test ./...'}}}),
        step({step_type:'tool',step_index:2,state:'DONE',duration_seconds:.3,tool_name:'run_command',tool_info:{parameters:{CommandLine:'go test ./...'},output:'Command exited with code 0.\nok'}}),
        step({step_type:'agent_response',text_delta:'通过。'})
      ]
      await writeFile(join(dir,'run-events.jsonl'),rows.map(x=>JSON.stringify(x)).join('\n')+'\n')
      const result=await store.getRoundEvents(task.task,'run',task.workspace_key,'agy')
      expect(result?.timeline?.actions).toHaveLength(2)
      expect(result?.timeline?.actions[0]).toMatchObject({target:'go test ./...',status:'error',durationMs:37000,exitCode:1})
      expect(result?.timeline?.segments?.map(s=>s.kind)).toEqual(['action','text','action','text'])
      expect(reconcileTimeline(result!.timeline!,'修复。通过。').text).toBe('修复。通过。')
      expect((await store.getRoundEvents(task.task,'run',task.workspace_key,'agy',undefined,false))?.timeline).toBeUndefined()
      // A persisted bounded sidecar takes priority over legacy protocol reconstruction.
      await writeFile(join(dir,'run-timeline.json'),JSON.stringify(result?.timeline))
      expect((await store.getRoundEvents(task.task,'run',task.workspace_key,'agy'))?.timeline?.actions[1].exitCode).toBe(0)
    }finally{await rm(root,{recursive:true,force:true})}
  })
})

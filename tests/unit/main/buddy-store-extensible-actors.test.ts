import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { BuddyStore } from '../../../src/main/buddy/store'
import { AGENT_RECIPES } from '../../../src/shared/agents'

describe('recorded actors', () => {
  it('loads every registered actor and retains older custom actor runs, counts both sides', async () => {
    const root = await mkdtemp(join(tmpdir(), 'buddy-extensible-actors-'))
    try {
      const store = new BuddyStore(root)
      const task = await store.createTask({task_id:'dual',repo_root:root,settings:{implementer_actor:'agy',reviewer_actor:'codebuddy'}})
      const actorIds = [...AGENT_RECIPES.map(r => r.id), 'former_custom_agent']
      const dir=join(task.path,'artifacts')
      await mkdir(dir,{recursive:true})
      for (const [i,actor] of actorIds.entries()) {
        await store.appendTranscript(task.task,task.workspace_key,actor,'Test reply', {run_id:'run-'+i, round:i+1, elapsed_ms: 1000})
        await writeFile(join(dir,'run-'+i+'-events.jsonl'),JSON.stringify({type:'acp.result',usage:{input_tokens:100,output_tokens:20,cache_read_tokens:5}})+'\n')
      }
      await store.appendTranscript(task.task,task.workspace_key,'system','System notice')
      const detail=await store.getTaskDetail(task.task,task.workspace_key)
      expect(detail.transcript.map(row=>row.role)).toEqual([...actorIds,'system'])
      const stats=await store.getTaskStats(task.task,task.workspace_key)
      expect(stats?.actors.map(a=>a.actor)).toEqual(actorIds)
      expect(stats?.actors.find(a=>a.actor==='codebuddy')).toMatchObject({rounds:1,inputTokens:100,outputTokens:20})
      expect(stats?.totalRounds).toBe(actorIds.length)
      const stage=await store.getTaskStats(task.task,task.workspace_key,{afterRound:2,throughRound:4})
      expect(stage?.totalRounds).toBe(2)
      expect(stage?.totalInputTokens).toBe(200)
      expect(stage?.costAvailable).toBe(false)
    } finally { await rm(root,{recursive:true,force:true}) }
  })
})

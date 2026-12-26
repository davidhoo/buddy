import { mkdtemp,writeFile,rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe,it,expect } from 'vitest'
import { repeatedDialogue,evaluateRunBudget } from '../../../src/main/buddy/run-budget'
import { BuddyStore } from '../../../src/main/buddy/store'
import { BuddyRunner } from '../../../src/main/buddy/runner'
import type { TaskStats,TranscriptEntry } from '../../../src/shared/types'

const conversation:TranscriptEntry[]=Array.from({length:6},(_,i)=>({role:i%2===0?'agy':'codebuddy',content:i%2===0?'Fix exactly the same concern':'Review has the same concern',ts:new Date().toISOString(),meta:{round:i+1,elapsed_ms:1000,buddy_type:'chat'}}))
describe('run budget policy',()=>{
 it('detects exact repeated dialogue on both sides only inside the current window',()=>{
  expect(repeatedDialogue(conversation,0)).toBe(true)
  expect(repeatedDialogue(conversation,1)).toBe(false)
  expect(repeatedDialogue([...conversation.slice(0,4),{role:'human',content:'new goal',ts:''},...conversation.slice(4)],0)).toBe(false)
  expect(repeatedDialogue([...conversation.slice(0,5),{...conversation[5],content:'new conclusion'}],0)).toBe(false)
  expect(evaluateRunBudget({detect_loops:false},conversation,0)).toBeUndefined()
  expect(evaluateRunBudget({},conversation,0)).toBe('stalled_dialogue')
 })
 it('uses elapsed work and known tokens only, stopping if configured quota cannot be verified',()=>{
  expect(evaluateRunBudget({max_seconds:4},conversation,2)).toBe('budget_time')
  expect(evaluateRunBudget({max_seconds:5},conversation,2)).toBeUndefined()
  const stats={totalInputTokens:90,totalOutputTokens:20,tokenAvailability:{input:true,output:true,cache:false}} as TaskStats
  expect(evaluateRunBudget({max_tokens:100},conversation.slice(0,2),0,stats)).toBe('budget_tokens')
  expect(evaluateRunBudget({max_tokens:500},conversation.slice(0,2),0,stats)).toBeUndefined()
  expect(evaluateRunBudget({max_tokens:100},conversation.slice(0,2),0,{...stats,totalInputTokens:0,tokenAvailability:{input:false,output:true,cache:false}})).toBe('budget_usage_unknown')
 })
 it('applies task-specific rounds and waits on a pending break at the boundary',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buddy-run-budget-'))
  try{
    const actor=join(root,'agent.cjs')
    await writeFile(actor,"console.log(JSON.stringify({type:'break',content:'Reviewed and ready'}))")
    const store=new BuddyStore(root)
    const launcher={command:process.execPath+' '+actor,env:{},timeout_seconds:5}
    const t=await store.createTask({task_id:'demo',repo_root:root,settings:{run_budget:{max_rounds:1},launchers:{claude:launcher,codex:launcher}}})
    const runner=new BuddyRunner(store)
    await runner.startTask(t.task,{workspace_key:t.workspace_key,actor:'claude'})
    const stopped=await store.readTaskState(t.task,t.workspace_key)
    expect(stopped.status).toBe('PAUSED')
    expect(stopped.pause_reason).toBe('budget_rounds')
    expect(stopped.pending_break?.actor).toBe('claude')
    await runner.startTask(t.task,{workspace_key:t.workspace_key})
    const completed=await store.readTaskState(t.task,t.workspace_key)
    expect(completed.status).toBe('DONE')
    expect(completed.round).toBe(2)
  }finally{await rm(root,{recursive:true,force:true})}
 })
 it('stops an actual alternating fixture after six duplicate chat turns',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buddy-dialogue-loop-'))
  try{
    const actor=join(root,'agent.cjs')
    await writeFile(actor,"console.log(JSON.stringify({type:'chat',content:process.env.BUDDY_ACTOR+' repeats the same review finding.'}))")
    const store=new BuddyStore(root),launcher={command:process.execPath+' '+actor,env:{},timeout_seconds:5}
    const t=await store.createTask({task_id:'demo',repo_root:root,settings:{launchers:{claude:launcher,codex:launcher}}})
    const runner=new BuddyRunner(store)
    await runner.startTask(t.task,{workspace_key:t.workspace_key,actor:'claude'})
    const result=await store.getTaskDetail(t.task,t.workspace_key)
    expect(result.state.status).toBe('PAUSED')
    expect(result.state.round).toBe(6)
    expect(result.state.pause_reason).toBe('stalled_dialogue')
    expect(result.events.some(e=>e.type==='task.done')).toBe(false)
  }finally{await rm(root,{recursive:true,force:true})}
 })
})

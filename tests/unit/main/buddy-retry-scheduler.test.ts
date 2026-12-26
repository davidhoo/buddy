import { mkdtemp,rm,writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe,it,expect,vi } from 'vitest'
import { classifyFailure } from '../../../src/main/buddy/failure-policy'
import { RetryScheduler } from '../../../src/main/buddy/retry-scheduler'
import { BuddyStore } from '../../../src/main/buddy/store'
import { BuddyRunner } from '../../../src/main/buddy/runner'

describe('failure policy',()=>{
 it('distinguishes errors and only accepts explicit retry intervals',()=>{
  const now=new Date(2026,11,26,16,0)
  const date=new Date(2026,11,26,16,43)
  expect(classifyFailure('You’ve hit your usage limit. Please try again at 4:43 PM.',now)).toEqual({category:'quota',retry_at:date.toISOString()})
  expect(classifyFailure('HTTP 429 retry in 5 minutes',now)).toEqual({category:'rate_limit',retry_at:new Date(+now+300000).toISOString()})
  expect(classifyFailure('HTTP 429 Retry-After: 25',now)).toEqual({category:'rate_limit',retry_at:new Date(+now+25000).toISOString()})
  expect(classifyFailure('HTTP 429 retry in 5 days',now)).toEqual({category:'rate_limit'})
  expect(classifyFailure('Unauthorized: invalid API key',now)).toEqual({category:'auth'})
  expect(classifyFailure('connection reset ECONNRESET',now)).toEqual({category:'network'})
  expect(classifyFailure('timeout',now)).toEqual({category:'timeout'})
  expect(classifyFailure('command not found',now)).toEqual({category:'configuration'})
  expect(classifyFailure('unknown error',now)).toEqual({category:'unknown'})
 })
})

describe('durable one-shot retry',()=>{
 it('restores a user-selected schedule, consumes once, and never auto-reschedules on failure',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buddy-retry-scheduler-'))
  const store=new BuddyStore(root)
  const task=await store.createTask({task_id:'demo',repo_root:root})
  const clock=Date.now()
  const failure={category:'quota' as const,message:'quota',actor:'codebuddy',ts:new Date(clock).toISOString(),run_id:'run1',retry_at:new Date(clock+1000).toISOString()}
  await store.updateTaskState(task.task,task.workspace_key,s=>({...s,status:'FAILED',latest_failure:failure,pending_break:{actor:'agy',round:1}}))
  const launch=vi.fn(async()=>{throw Error('Still limited')})
  const first=new RetryScheduler(store,launch)
  const second=new RetryScheduler(store,launch)
  try{
   await first.schedule(task.task,task.workspace_key)
   first.dispose()
   expect((await store.readTaskState(task.task,task.workspace_key)).retry_schedule?.actor).toBe('codebuddy')
   await second.restore()
   await vi.waitFor(async()=>expect(launch).toHaveBeenCalledTimes(1),{timeout:4000})
   await vi.waitFor(async()=>expect((await store.getTaskDetail(task.task,task.workspace_key)).events.some(e=>e.type==='retry.failed')).toBe(true))
   const saved=await store.readTaskState(task.task,task.workspace_key)
   expect(saved.retry_schedule).toBeNull()
   expect(saved.pending_break).toEqual({actor:'agy',round:1})
   await second.restore()
   expect(launch).toHaveBeenCalledTimes(1)
  }finally{vi.useRealTimers();first.dispose();second.dispose();await rm(root,{recursive:true,force:true})}
 })
 it('requires explicit scheduling and respects cancellation',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buddy-retry-cancel-'))
  const store=new BuddyStore(root)
  const task=await store.createTask({task_id:'demo',repo_root:root})
  const clock=Date.now(),launch=vi.fn(async()=>{})
  const scheduler=new RetryScheduler(store,launch)
  try{
   vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']});vi.setSystemTime(clock)
   await store.updateTaskState(task.task,task.workspace_key,s=>({...s,status:'FAILED',latest_failure:{category:'auth',message:'login required',ts:new Date(clock).toISOString(),retry_at:new Date(clock+5000).toISOString()}}))
   await expect(scheduler.schedule(task.task,task.workspace_key)).rejects.toThrow()
   await store.updateTaskState(task.task,task.workspace_key,s=>({...s,latest_failure:{...s.latest_failure!,category:'rate_limit'}}))
   await scheduler.schedule(task.task,task.workspace_key)
   await scheduler.cancel(task.task,task.workspace_key)
   await vi.advanceTimersByTimeAsync(6000)
   expect(launch).not.toHaveBeenCalled()
  }finally{vi.useRealTimers();scheduler.dispose();await rm(root,{recursive:true,force:true})}
 })
 it('retains a structured CLI session checkpoint after a failed first turn',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buddy-checkpoint-'))
  try{
   const file=join(root,'cli.cjs')
   await writeFile(file,"console.log(JSON.stringify({type:'thread.started',thread_id:'session-real-123'}));console.error('Usage limit reached');process.exit(1)")
   const store=new BuddyStore(root)
   const task=await store.createTask({task_id:'demo',repo_root:root,settings:{launchers:{codex:{command:process.execPath+' '+file,env:{},timeout_seconds:5}}}})
   const runner=new BuddyRunner(store)
   await expect(runner.startTask(task.task,{workspace_key:task.workspace_key,actor:'codex'})).rejects.toThrow()
   const state=await store.readTaskState(task.task,task.workspace_key)
   expect(state.status).toBe('FAILED')
   expect(state.actor_sessions?.codex).toBe('session-real-123')
   expect(state.latest_failure?.category).toBe('quota')
  }finally{await rm(root,{recursive:true,force:true})}
 })
 it('serializes simultaneous appends and queued instruction updates',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buddy-task-state-serial-'))
  try{
   const store=new BuddyStore(root), t=await store.createTask({task_id:'demo',repo_root:root})
   await Promise.all(Array.from({length:15},(_,i)=>Promise.all([
     store.appendTaskEvent(t.task,t.workspace_key,{type:'fixture',payload:{i}}),
     store.enqueueInstruction(t.task,t.workspace_key,'instruction '+i),
     store.appendTranscript(t.task,t.workspace_key,'human','text '+i)
   ])))
   const detail=await store.getTaskDetail(t.task,t.workspace_key)
   expect(detail.state.instruction_queue).toHaveLength(15)
   expect(detail.transcript).toHaveLength(15)
   expect(new Set(detail.events.map(e=>e.seq)).size).toBe(detail.events.length)
  }finally{await rm(root,{recursive:true,force:true})}
 })
})

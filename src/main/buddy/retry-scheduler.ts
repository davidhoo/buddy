import { randomUUID } from 'node:crypto'
import type { TaskState, RetrySchedule } from '../../shared/types'
import type { BuddyStore } from './store'
import type { BuddyEventBus } from './events'

/** One-shot retry chosen by the user for a provider-reported reset. There is no
 * polling the provider, credential substitution, or unbounded retry loop. */
export class RetryScheduler {
  private timers = new Map<string,{id:string;timer:ReturnType<typeof setTimeout>}>()
  constructor(private store:BuddyStore,private launch:(task:string,workspace:string)=>Promise<unknown>,private events?:BuddyEventBus) {}
  private key(task:string,workspace:string){return JSON.stringify([workspace,task])}
  private eligible(state:TaskState, schedule?:RetrySchedule):boolean {
    const failure=state.latest_failure ?? state.last_error
    if(state.status!=='FAILED'||!failure?.ts||!['quota','rate_limit'].includes(failure.category??'')||!failure.retry_at) return false
    if(state.active_run || (state.execution_mode==='queued'&&state.queue?.state!=='active'))return false
    if(schedule && (failure.ts!==schedule.failure_ts||failure.run_id!==schedule.failure_run_id||failure.actor!==schedule.actor||failure.retry_at!==schedule.at))return false
    return Number.isFinite(Date.parse(failure.retry_at))
  }
  private clearTimer(task:string,workspace:string){
    const key=this.key(task,workspace), entry=this.timers.get(key)
    if(entry)clearTimeout(entry.timer)
    this.timers.delete(key)
  }
  private async log(task:string,workspace:string,type:string,payload:Record<string,unknown>){
    const event=await this.store.appendTaskEvent(task,workspace,{type,payload})
    this.events?.publish({workspace_key:workspace,task_id:task,event})
  }
  async schedule(task:string,workspace:string):Promise<RetrySchedule>{
    let record:RetrySchedule|undefined
    await this.store.updateTaskState(task,workspace,state=>{
      if(!this.eligible(state))throw Error('No eligible provider reset time for this failed task')
      const failure=(state.latest_failure??state.last_error)!
      const at=failure.retry_at!
      if(Date.parse(at) <= Date.now() || Date.parse(at) - Date.now()>7*86400000)throw Error('Retry time is outside the allowed window')
      record=state.retry_schedule&&this.eligible(state,state.retry_schedule)?state.retry_schedule:{id:randomUUID(),at,failure_ts:failure.ts!,failure_run_id:failure.run_id,actor:failure.actor}
      return {...state,retry_schedule:record}
    })
    if(!record)throw Error('Retry schedule was not created')
    this.arm(task,workspace,record)
    await this.log(task,workspace,'retry.scheduled',{at:record.at,actor:record.actor})
    return record
  }
  async cancel(task:string,workspace:string):Promise<void>{
    this.clearTimer(task,workspace)
    let cancelled=false
    await this.store.updateTaskState(task,workspace,state=>{
      if(!state.retry_schedule)return state
      cancelled=true
      return {...state,retry_schedule:null}
    })
    if(cancelled)await this.log(task,workspace,'retry.cancelled',{})
  }
  async restore():Promise<void>{
    for(const task of await this.store.getTasks()){
      if(task.status!=='FAILED')continue
      try{
        const state=await this.store.readTaskState(task.task_id,task.workspace_key)
        if(state.retry_schedule && this.eligible(state,state.retry_schedule)) this.arm(task.task_id,task.workspace_key,state.retry_schedule)
      } catch { /* a broken or deleted task cannot be resumed */ }
    }
  }
  dispose():void{for(const entry of this.timers.values())clearTimeout(entry.timer);this.timers.clear()}
  private arm(task:string,workspace:string,record:RetrySchedule){
    this.clearTimer(task,workspace)
    const timer=setTimeout(()=>{void this.fire(task,workspace,record).catch(()=>{})},Math.max(0,Date.parse(record.at)-Date.now()))
    timer.unref?.()
    this.timers.set(this.key(task,workspace),{id:record.id,timer})
  }
  private async fire(task:string,workspace:string,record:RetrySchedule):Promise<void>{
    if(this.timers.get(this.key(task,workspace))?.id!==record.id)return
    this.clearTimer(task,workspace)
    let claimed=false
    await this.store.updateTaskState(task,workspace,state=>{
      if(state.retry_schedule?.id!==record.id || !this.eligible(state,record))return state
      if(Date.now()<Date.parse(record.at)){this.arm(task,workspace,record);return state}
      claimed=true
      // Consume once before entering launcher. A failure never schedules itself.
      return {...state,retry_schedule:null}
    })
    if(!claimed)return
    await this.log(task,workspace,'retry.started',{actor:record.actor,scheduled_at:record.at})
    const state=await this.store.readTaskState(task,workspace)
    if(!this.eligible(state,record))return
    try { await this.launch(task,workspace) }
    catch(error){
      await this.log(task,workspace,'retry.failed',{message:String(error instanceof Error?error.message:error).slice(0,300)}).catch(()=>{})
    }
  }
}

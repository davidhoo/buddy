import { useMemo,useState } from 'react'
import { CheckCircle2,Circle,Clock3,AlertCircle,ChevronDown,ChevronRight,ListChecks } from 'lucide-react'
import type { TaskDetail,GitStatusResult,WorktreeSnapshot } from '../../shared/types'
import { actorText,taskActors } from '../lib/format'
import { useLanguage,useT } from '../hooks/useI18n'
import { planFromTranscript } from '../../shared/task-progress'

export function TaskProgressCard({task,gitStatus,onJump,onViewChanges}:{task:TaskDetail;gitStatus?:GitStatusResult|null;onJump:(index:number)=>void;onViewChanges?:()=>void}){
  const t=useT(),lang=useLanguage()
  const [open,setOpen]=useState(false)
  const {impl,rev}=taskActors(task.settings)
  const facts=useMemo(()=>{
    const own=task.transcript.filter(r=>r.role===impl),reviews=task.transcript.filter(r=>r.role===rev)
    let reviewIndex=-1
    for(let i=task.transcript.length-1;i>=0;i--)if(task.transcript[i].role===rev){reviewIndex=i;break}
    const done=[...task.events].reverse().find(e=>e.type==='task.done')
    const confirmed=task.state.status==='DONE'&&done?.payload.reason==='dual_break_confirmed'
    const oldCompletion=task.state.status==='DONE'&&!confirmed
    const snapshot=[...task.transcript].reverse().find(r=>r.meta?.done_reason==='dual_break_confirmed'||r.meta?.stage_done_reason==='dual_break_confirmed')?.meta?.worktree_snapshot as WorktreeSnapshot|undefined
    const plan=task.state.reported_plan??planFromTranscript(task.transcript)
    return {own:own.length,reviews:reviews.length,reviewIndex,confirmed,oldCompletion,snapshot,plan,health:task.events.some(e=>e.type==='health_check.passed')}
  },[task,impl,rev])
  const pending=!!task.state.pending_break?.actor
  const stateText=facts.confirmed?t('progress.confirmed'):facts.oldCompletion?t('progress.unverified'):pending?t('progress.awaiting'):t('progress.rounds',{n:task.state.round})
  const steps=[
    {label:t('progress.check'),status:task.state.health_check?.failed_actor?'error':facts.health?'done':'pending' as string},
    {label:t('progress.implementation',{actor:actorText(impl,lang),n:facts.own}),status:facts.own?'done':'pending'},
    {label:t('progress.review',{actor:actorText(rev,lang),n:facts.reviews}),status:facts.reviews?'done':'pending'},
    {label:t('progress.finish'),status:facts.confirmed?'done':facts.oldCompletion?'error':pending?'active':'pending'}
  ]
  const excerpt=facts.reviewIndex>=0?task.transcript[facts.reviewIndex]:null
  const snapshot=task.state.status==='DONE'?facts.snapshot:undefined
  const files=snapshot?.files??gitStatus?.files??[]
  const fileCount=snapshot?.fileCount??gitStatus?.files?.length
  return <section className="rounded-lg border border-border bg-bg-elevated text-xs" data-task-progress>
    <button type="button" aria-expanded={open} onClick={()=>setOpen(v=>!v)} className="w-full flex items-center gap-2 px-3 py-2 text-fg-secondary text-left">
      <ListChecks size={15}/><span className="font-medium">{t('progress.title')}</span><span className="min-w-0 truncate ml-auto text-fg-muted">{stateText}{facts.plan?' · '+facts.plan.items.filter(i=>i.status==='done').length+'/'+facts.plan.items.length:''}</span>{open?<ChevronDown size={14}/>:<ChevronRight size={14}/>}
    </button>
    {open&&<div className="px-3 pb-3 space-y-2">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">{steps.map(step=>{
        const Icon=step.status==='done'?CheckCircle2:step.status==='error'?AlertCircle:step.status==='active'?Clock3:Circle
        return <div key={step.label} className="flex gap-1.5 items-center min-w-0"><Icon size={13} className={step.status==='done'?'text-success':step.status==='error'?'text-danger':'text-fg-muted'}/><span className="truncate" title={step.label}>{step.label}</span></div>
      })}</div>
      {facts.plan&&<div className="border-t border-border pt-2">
        <div className="font-medium text-fg-secondary mb-1">{t('progress.reportedPlan',{actor:actorText(facts.plan.actor,lang),round:facts.plan.round})} <span className="float-right">{facts.plan.items.filter(i=>i.status==='done').length}/{facts.plan.items.length}</span></div>
        <div className="max-h-36 overflow-auto space-y-1">{facts.plan.items.map((item,i)=><div key={i} className="flex items-start gap-1.5"><span className="shrink-0">{item.status==='done'?'✓':item.status==='active'?'◷':'○'}</span><span>{item.title}</span></div>)}</div>
      </div>}
      {excerpt&&<div className="border-t border-border pt-2"><div className="font-medium text-fg-secondary flex justify-between gap-2">{t(facts.confirmed?'progress.finalReview':'progress.latestReview')} <button className="text-accent" onClick={()=>onJump(facts.reviewIndex)}>{t('progress.openReview')}</button></div>
        <div className="mt-1 text-fg-muted whitespace-pre-wrap break-words">{excerpt.content.slice(0,260)}{excerpt.content.length>260?'…':''}</div>
      </div>}
      {fileCount!=null&&<div className="border-t border-border pt-2">
        <div title={snapshot?.capturedAt} className="font-medium text-fg-secondary flex justify-between gap-2">{t(snapshot?'progress.snapshot':'progress.currentChanges',{n:fileCount})}{onViewChanges&&<button onClick={onViewChanges} className="text-accent">{t('progress.openCurrentChanges')}</button>}</div>
        {files.slice(0,6).map((file,i)=><div key={i} className="truncate text-fg-muted mt-1" title={file.path}>{file.status} · {file.path}</div>)}
        {fileCount>6&&<div className="text-fg-muted mt-1">+ {fileCount-6}</div>}
      </div>}
      {!!task.state.instruction_queue?.length&&<div className="text-fg-muted">{t('turn.queue',{n:task.state.instruction_queue.length})}</div>}
    </div>}
  </section>
}

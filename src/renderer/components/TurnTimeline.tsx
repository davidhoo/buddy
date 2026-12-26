import { memo, useMemo, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Circle, FileText, LoaderCircle, Terminal, Wrench } from 'lucide-react'
import { getLiveSegments, liveActionKey, type LiveAction, type LiveReply } from '../../shared/live-reply'
import { handleLocalFileLinkClick, renderMarkdown } from '../lib/markdown'
import { useT } from '../hooks/useI18n'

export function formatTurnDuration(ms: number | undefined, t: ReturnType<typeof useT>): string {
  if (ms == null || !Number.isFinite(ms)) return ''
  if (ms < 1000) return Math.round(ms)+'ms'
  const seconds=Math.floor(ms/1000)
  if(seconds<60)return t('turn.seconds',{n:seconds})
  const mins=Math.floor(seconds/60)
  return t('turn.minutes',{n:mins})+(seconds%60?' '+t('turn.seconds',{n:seconds%60}):'')
}

function commandText(action: LiveAction): string | undefined {
  if(action.toolKind!=='command') return undefined
  try {
    const p=JSON.parse(action.input??'{}')
    const cmd=p.CommandLine??p.Command??p.command??p.cmd
    if(typeof cmd==='string')return cmd
  }catch{}
  return action.target??action.input
}

const ToolRow = memo(function ToolRow({action,complete,now}:{action:LiveAction;complete:boolean;now?:number}){
  const t=useT()
  const [open,setOpen]=useState(false)
  const command=commandText(action)
  const title=action.toolKind==='command'&&action.target?action.target:action.target?`${action.label} · ${action.target}`:action.label
  const status=action.status==='running'?(complete?'unknown':'running'):action.status
  const statusText=status==='notice'?'':t(status==='done'?'turn.action.done':status==='error'?'turn.action.failed':status==='running'?'turn.action.running':'turn.action.unknown')
  const durationMs=action.durationMs??(status==='running'&&now!=null&&action.startedAt!=null?Math.max(0,now-action.startedAt):undefined)
  const time=formatTurnDuration(durationMs,t)
  const detail=!!(command||action.input||action.output||action.outputTruncated||action.exitCode!=null||action.target)
  const RowIcon=status==='error'?Circle:status==='done'?Check:status==='running'?LoaderCircle:action.toolKind==='file'?FileText:action.toolKind==='command'?Terminal:Wrench
  return <div className={`turn-tool ${status==='error'?'turn-tool-error':''}`} data-tool-status={status} data-tool-key={action.key??action.id}>
    <button type="button" className="turn-tool-row" disabled={!detail} aria-expanded={detail?open:undefined} onClick={()=>setOpen(v=>!v)} title={title}>
      <RowIcon size={13} className={status==='error'?'turn-error-dot':status==='running'?'motion-safe:animate-spin':''} aria-hidden="true"/>
      <span className="turn-tool-title">{title}</span>
      <span className="turn-tool-status" title={action.durationSource==='observed'?t('turn.action.observed'):undefined}>
        {[statusText,time].filter(Boolean).join(' · ')}
      </span>
      {detail?<span className="turn-tool-chevron">{open?<ChevronDown size={14}/>:<ChevronRight size={14}/>}</span>:<span className="turn-tool-chevron"/>}
    </button>
    {open&&detail&&<div className="turn-tool-card">
      <div className="turn-tool-command">{command?<><span className="turn-tool-dollar">$</span> {command}</>:title}</div>
      <div className="turn-tool-detail">
        {durationMs!=null&&<div className="turn-tool-meta">{t('turn.action.duration')}: {time}{action.durationSource==='observed'&&<span> ({t('turn.action.observed')})</span>}</div>}
        {action.exitCode!=null&&<div className="turn-tool-meta">{t('turn.action.exit')}: {action.exitCode}</div>}
        {!command&&action.input&&<><div className="turn-tool-meta">{t('turn.action.input')}</div><pre>{action.input}</pre></>}
        {(action.output||action.outputTruncated)&&<><div className="turn-tool-meta">{t('turn.action.output')}</div><pre>{action.output||''}</pre>{action.outputTruncated&&<div className="turn-tool-meta">{t('turn.action.truncated')}</div>}</>}
        {!action.output&&!action.outputTruncated&&<div className="turn-tool-meta">{status==='running'?t('turn.action.waiting'):t('turn.action.noOutput')}</div>}
      </div>
    </div>}
  </div>
})

function TextBlock({text,active,complete}:{text:string;active:boolean;complete:boolean}) {
  const t=useT()
  const boundary=text.lastIndexOf('\n\n')
  const prefix=complete?text:boundary<0?'':text.slice(0,boundary+2)
  const html=useMemo(()=>renderMarkdown(prefix),[prefix])
  return <div className="message-body turn-timeline-text" data-stream-text onClick={event=>{
    handleLocalFileLinkClick(event,error=>window.alert(t('chat.openLocalFileFail',{message:String(error)})))
  }}>
    {html&&<div dangerouslySetInnerHTML={{__html:html}}/>}
    {!complete&&<span className="whitespace-pre-wrap">{text.slice(prefix.length)}</span>}
    {active&&<span className="stream-caret" aria-hidden="true"/>}
  </div>
}

export function TurnTimeline({reply,showTools,active=false,complete=false,now}:{
  reply:LiveReply;showTools:boolean;active?:boolean;complete?:boolean;now?:number
}){
  const t=useT()
  const actions=useMemo(()=>new Map(reply.actions.map((a,i)=>[liveActionKey(a,i),a])),[reply.actions])
  const segments=getLiveSegments(reply)
  if(!showTools)return <div className="stream-body"><TextBlock text={reply.text} active={active} complete={complete}/></div>
  const lastText=segments.map(s=>s.kind).lastIndexOf('text')
  return <div className="turn-timeline stream-body">
    {reply.actionsTruncated&&<div className="turn-tool-meta">{t('turn.action.historyTruncated')}</div>}
    {segments.map((segment,index)=>segment.kind==='text'?
      <TextBlock key={segment.key} text={segment.text} active={active&&index===segments.length-1} complete={complete||index!==segments.length-1}/>:
      actions.has(segment.actionKey)&&<ToolRow key={segment.key} action={actions.get(segment.actionKey)!} complete={complete} now={now}/>)}
    {active&&lastText<0&&<span className="stream-caret" aria-hidden="true"/>}
  </div>
}

import { useEffect, useState } from 'react'
import { ChevronRight, Terminal } from 'lucide-react'
import { useT } from '../hooks/useI18n'
import { useLiveReply } from '../hooks/useLiveReply'
import { TurnHeader } from './TurnHeader'
import { TurnTimeline } from './TurnTimeline'

function formatElapsed(startedAt:string):string{
  const diff=Date.now()-new Date(startedAt).getTime()
  if(Number.isNaN(diff)||diff<0)return ''
  const sec=Math.floor(diff/1000)
  if(sec<60)return `${sec}s`
  const min=Math.floor(sec/60),remainSec=sec%60
  return min<60?`${min}m ${remainSec}s`:`${Math.floor(min/60)}h ${min%60}m`
}

export function RunningStatusMessage({actor,startedAt,round,workspace,task,run,implementer,incomplete}:{
  actor:string;startedAt:string;round:number;workspace:string;task:string;run?:string;implementer:string;incomplete:boolean
}){
  const t=useT()
  const live=useLiveReply(workspace,task,run)
  const [elapsed,setElapsed]=useState(()=>formatElapsed(startedAt))
  const [expanded,setExpanded]=useState(true)
  useEffect(()=>{
    if(incomplete)return
    const timer=setInterval(()=>setElapsed(formatElapsed(startedAt)),1000)
    return()=>clearInterval(timer)
  },[startedAt,incomplete])
  const actions=live?.actions??[], latest=actions.at(-1)
  if(incomplete&&!live?.text&&!actions.length)return null
  return <article className="running-status" data-run={run}>
    <TurnHeader actor={actor} implementer={implementer} round={round}/>
    <button type="button" className="turn-summary" aria-expanded={expanded} disabled={!actions.length} onClick={()=>setExpanded(v=>!v)}>
      {actions.length?<ChevronRight size={14} className={expanded?'rotate-90':''}/>:<Terminal size={14}/>}
      {incomplete?t('turn.partial'):t('running.metaSuffix',{elapsed})}
      {live&&!live.incremental&&<span>· {t('turn.whole')}</span>}
      {latest&&!expanded&&<span className="truncate">{latest.target??latest.label}</span>}
    </button>
    {live?.truncated&&<div className="text-xs text-fg-muted mb-2">{t('turn.truncated')}</div>}
    {live?<TurnTimeline reply={live} showTools={expanded} active={!incomplete&&!!live.incremental&&latest?.status!=='running'} complete={incomplete} now={Date.now()}/>:<div className="stream-body"/>}
  </article>
}

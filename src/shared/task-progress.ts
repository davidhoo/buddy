import type { LiveAction } from './live-reply'
import type { ReportedPlan,PlanItem,TranscriptEntry } from './types'

/** Only display status explicitly reported by an actual completed plan tool. */
export function planFromActions(actions:LiveAction[],actor:string,round:number):ReportedPlan|undefined{
  for(let i=actions.length-1;i>=0;i--){
    const action=actions[i]
    if(action.status!=='done'||!/todo|update.?plan|set.?plan|task.?list/i.test(action.label)||!action.input)continue
    try{
      const args=JSON.parse(action.input)
      const values=Array.isArray(args)?args:args.todos??args.plan??args.items??args.tasks
      if(!Array.isArray(values))continue
      const items:PlanItem[]=values.slice(0,50).flatMap(value=>{
        const title=value?.content??value?.step??value?.title??value?.task??value?.description
        const status=String(value?.status??'').toLowerCase().replace(/[- ]/g,'_')
        const normalized=status==='completed'||status==='done'||status==='complete'?'done':status==='in_progress'||status==='active'?'active':status==='pending'||status==='todo'||status==='not_started'?'pending':null
        return typeof title==='string'&&title.trim()&&normalized?[{title:title.trim().slice(0,300),status:normalized}]:[]
      })
      if(items.length)return {actor,round,items,source:'tool'}
    }catch{}
  }
}
export function planFromTranscript(rows:TranscriptEntry[]):ReportedPlan|undefined{
  for(let i=rows.length-1;i>=0;i--){
    const row=rows[i]
    if(row.role==='system'||row.role==='human')continue
    const items:PlanItem[]=row.content.split('\n').flatMap<PlanItem>(line=>{
      const match=line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.+)$/)
      return match?[{title:match[2].trim().slice(0,300),status:match[1].toLowerCase()==='x'?'done':'pending'}]:[]
    }).slice(0,50)
    if(items.length)return {actor:row.role,round:Number(row.meta?.round??0),items,source:'text'}
  }
}

import type { TaskRunBudget, TaskStats, TranscriptEntry, TaskPauseReason } from '../../shared/types'

const normalize=(value:string)=>value.trim().replace(/\s+/g,' ')
/** Conservative exact repetition of both independent actors, not a guess based
 * on similar phrasing. Human instructions and a new resume window reset it. */
export function repeatedDialogue(rows:TranscriptEntry[],afterRound:number):boolean {
  let afterHuman=-1
  for(let i=rows.length-1;i>=0;i--)if(rows[i].role==='human'){afterHuman=i;break}
  const rounds=rows.slice(afterHuman+1).filter(row=>row.role!=='system'&&row.role!=='human'&&typeof row.meta?.round==='number'&&row.meta.round>afterRound)
  const last=rounds.slice(-6)
  if(last.length!==6||last.some(row=>row.meta?.buddy_type!=='chat'))return false
  const [a,b,c,d,e,f]=last
  if(a.role===b.role||a.role!==c.role||a.role!==e.role||b.role!==d.role||b.role!==f.role)return false
  const x=normalize(a.content), y=normalize(b.content)
  return x.length>=8&&y.length>=8&&[c,e].every(row=>normalize(row.content)===x)&&[d,f].every(row=>normalize(row.content)===y)
}

/** Limits are checked at completed-round boundaries; an active external tool
 * cannot be preempted safely by predicting its future token usage. */
export function evaluateRunBudget(budget:TaskRunBudget|undefined,rows:TranscriptEntry[],startRound:number,stats?:TaskStats|null):TaskPauseReason|undefined {
  const scoped=rows.filter(row=>row.role!=='system'&&row.role!=='human'&&typeof row.meta?.round==='number'&&row.meta.round>startRound)
  if(budget?.max_seconds){
    const elapsedMs=scoped.reduce((sum,row)=>sum+(typeof row.meta?.elapsed_ms==='number'?Math.max(0,row.meta.elapsed_ms):0),0)
    if(elapsedMs>=budget.max_seconds*1000)return 'budget_time'
  }
  if(budget?.max_tokens){
    const known=(stats?.totalInputTokens??0)+(stats?.totalOutputTokens??0)
    if(known>=budget.max_tokens)return 'budget_tokens'
    if(!stats?.tokenAvailability?.input||!stats?.tokenAvailability?.output)return 'budget_usage_unknown'
  }
  if(budget?.detect_loops!==false&&repeatedDialogue(rows,startRound))return 'stalled_dialogue'
  return undefined
}

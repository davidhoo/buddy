import type { TaskDetail, TaskUpdateCursor,TaskUpdate } from './types'
type Row={seq?:number;ts:string}
function signature(rows:Row[],count=rows.length):string|null{
  if(!count)return ''
  const first=rows[0],last=rows[count-1]
  if(!Number.isSafeInteger(first.seq)||!Number.isSafeInteger(last.seq))return null
  return JSON.stringify([first.seq,first.ts,last.seq,last.ts])
}
export function taskUpdateCursor(detail:TaskDetail):TaskUpdateCursor|undefined{
  const events=signature(detail.events), transcript=signature(detail.transcript)
  if(events===null||transcript===null)return undefined
  return {createdAt:detail.state.created_at??'',logRevision:detail.log_revision,eventCount:detail.events.length,transcriptCount:detail.transcript.length,eventSignature:events,transcriptSignature:transcript}
}
function validCount(count:number,rows:Row[],expected:string):boolean{
  return Number.isSafeInteger(count)&&count>=0&&count<=rows.length&&signature(rows,count)===expected
}
export function makeTaskUpdate(detail:TaskDetail,cursor?:TaskUpdateCursor):TaskUpdate{
  const valid=cursor&&cursor.createdAt===(detail.state.created_at??'')&&cursor.logRevision===detail.log_revision&&validCount(cursor.eventCount,detail.events,cursor.eventSignature)&&validCount(cursor.transcriptCount,detail.transcript,cursor.transcriptSignature)
  if(!valid)return {...detail,reset:true}
  return {...detail,reset:false,events:detail.events.slice(cursor.eventCount),transcript:detail.transcript.slice(cursor.transcriptCount)}
}
export function mergeTaskUpdate(previous:TaskDetail|undefined,update:TaskUpdate):TaskDetail{
  const {reset,...detail}=update
  if(reset||!previous||previous.task_id!==detail.task_id||previous.workspace_key!==detail.workspace_key)return detail
  return {...detail,events:detail.events.length?[...previous.events,...detail.events]:previous.events,
    transcript:detail.transcript.length?[...previous.transcript,...detail.transcript]:previous.transcript}
}

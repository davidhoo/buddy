import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { WorktreeSnapshot } from '../../shared/types'
const exec=promisify(execFile)
/** Read-only completion snapshot. It is explicitly a working-tree snapshot,
 * not a claim that every changed file was caused by this task. */
export async function captureWorktreeSnapshot(repo:string|undefined):Promise<WorktreeSnapshot|undefined>{
  if(!repo)return undefined
  const options={cwd:repo,env:{...process.env,GIT_OPTIONAL_LOCKS:'0'},timeout:3000,maxBuffer:2*1024*1024}
  try{
    const proven=await exec('git',['rev-parse','--is-inside-work-tree'],options)
    if(proven.stdout.trim()!=='true')return undefined
    const [status,head]=await Promise.all([
      exec('git',['status','--porcelain=v1','-z','--untracked-files=all'],options),
      exec('git',['rev-parse','HEAD'],options).catch(()=>null)
    ])
    const rows=status.stdout.split('\0')
    const files:WorktreeSnapshot['files']=[]
    for(let i=0;i<rows.length;i++){
      const row=rows[i];if(row.length<4)continue
      const code=row.slice(0,2),path=row.slice(3)
      if(path)files.push({path:path.slice(0,512),status:code.trim()})
      if(/[RC]/.test(code))i++
    }
    return {capturedAt:new Date().toISOString(),head:head?.stdout.trim()||undefined,fileCount:files.length,files:files.slice(0,40)}
  }catch{return undefined}
}

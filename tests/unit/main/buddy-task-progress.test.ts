import { mkdtemp,rm,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { describe,it,expect } from 'vitest'
import { planFromActions,planFromTranscript } from '../../../src/shared/task-progress'
import { captureWorktreeSnapshot } from '../../../src/main/buddy/worktree-snapshot'
describe('real progress evidence',()=>{
 it('uses completed plan-tool calls and does not invent missing plan status',()=>{
  const input=JSON.stringify({plan:[{step:'Prepare',status:'completed'},{step:'Review',status:'in_progress'},{step:'Finish',status:'pending'},{step:'Unknown'}]})
  expect(planFromActions([{label:'update_plan',status:'running',input}],'codebuddy',2)).toBeUndefined()
  const reported=planFromActions([{label:'update_plan',status:'done',input}],'codebuddy',2)
  expect(reported).toEqual({actor:'codebuddy',round:2,source:'tool',items:[{title:'Prepare',status:'done'},{title:'Review',status:'active'},{title:'Finish',status:'pending'}]})
  expect(planFromTranscript([{role:'agy',content:'- [x] First\n- [ ] Second',ts:'',meta:{round:3}}])?.items).toEqual([{title:'First',status:'done'},{title:'Second',status:'pending'}])
 })
 it('captures a git status snapshot read-only, including an actual untracked file',async()=>{
  const root=await mkdtemp(join(tmpdir(),'buddy-worktree-shot-'))
  try{
    expect(await captureWorktreeSnapshot(root)).toBeUndefined()
    execFileSync('git',['init','-q',root])
    await writeFile(join(root,'new file.txt'),'fixture')
    const snapshot=await captureWorktreeSnapshot(root)
    expect(snapshot?.files).toContainEqual({path:'new file.txt',status:'??'})
    expect(snapshot?.fileCount).toBe(1)
    expect(execFileSync('git',['-C',root,'status','--porcelain']).toString()).toContain('??')
  }finally{await rm(root,{recursive:true,force:true})}
 })
})

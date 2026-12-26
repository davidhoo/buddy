// Opt-in acceptance against REAL installed Codex and Claude launchers.
// Does not install adapters, switch accounts, or read credentials. It consumes
// their normal quota; do not run while quota is exhausted. Run in a permitted
// isolated environment with already-authorized launchers.
const { _electron: electron, expect } = require('@playwright/test')
const fs=require('node:fs/promises')
const path=require('node:path')
const {installStreamObserver,getStreamReport}=require('./stream-observer.cjs')

async function main() {
  if(process.env.BUDDY_RUN_REAL_STREAM!=='1')throw Error('Set BUDDY_RUN_REAL_STREAM=1 only after confirming real-agent quota and authorization')
  const [configuration,direction,mode]=process.argv.slice(2)
  if(!configuration||!['codex','claude'].includes(direction))throw Error('Usage: real-stream.cjs <launcher-json> <codex|claude> [resume]')
  const supplied=JSON.parse(await fs.readFile(configuration,'utf8'))
  const launchers={}
  for(const actor of ['claude','codex']){
    const launcher=supplied[actor]
    if(!launcher||!path.isAbsolute(launcher.command)||!['cli','acp'].includes(launcher.protocol)||!Array.isArray(launcher.args)||launcher.env)
      throw Error('Explicit existing absolute command, args and protocol required for '+actor+'; do not place credentials in launcher JSON')
    await fs.access(launcher.command)
    launchers[actor]={protocol:launcher.protocol,command:launcher.command,args:launcher.args,
      ...(launcher.model?{model:launcher.model}:{}),env:{},timeout_seconds:180}
  }
  // Real credentials must not be copied onto the user's unencrypted external SSD.
  const root=await fs.mkdtemp('/private/tmp/buddy-real-stream-')
  await fs.chmod(root,0o700)
  const repo=path.join(root,'sample-repo'),data=path.join(root,'buddy-data')
  await fs.mkdir(repo);await fs.mkdir(data)
  await fs.writeFile(path.join(repo,'sample.txt'),'synthetic sample: apple 17, peach 29, pear 41. No user data.\n')
  const env={...process.env,BUDDY_DATA_ROOT:data}
  // Do not silently substitute a separate API key or endpoint for the user's
  // ordinary installed-agent login/quota. Normal account auth stays managed by
  // the respective launcher. A non-default account needs explicit authorization.
  for(const key of ['OPENAI_API_KEY','OPENAI_BASE_URL','ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','ANTHROPIC_BASE_URL','CODEX_HOME','CLAUDE_CONFIG_DIR'])delete env[key]
  delete env.ELECTRON_RENDERER_URL
  let app
  try {
    app=await electron.launch({args:[path.resolve(__dirname,'../../out/main/index.js'),'--user-data-dir='+path.join(root,'chromium')],env,cwd:repo,timeout:30000})
    const page=await app.firstWindow()
    await page.waitForFunction(()=>typeof window.buddy?.createTask==='function')
    await page.evaluate(()=>window.buddy.updateGlobalSettings({max_rounds:2,max_consecutive_failures:1,max_upgrade_retries:0,countdown_seconds:0,system_notifications_enabled:false,auto_generate_commit_message:false}))
    const input={
      task_id:'real-stream-'+direction,
      repo_root:repo,
      task_text:'这是专用的真实流式界面验收。仅使用当前隔离目录的 sample.txt。不要修改文件、不要访问其他目录、网络工具或子 Agent。执行者与审查者各输出 4 段纯中文文字，每段约 80 字，先说明数据，再解释、核对、总结；按 Buddy 协议回复 chat，内容只用普通文字不使用 Markdown。审查者独立核对这三个虚构数值，不需要完成真实开发。请正常生成，不要人为模拟打字或延迟。',
      settings:{implementer_actor:direction,reviewer_actor:direction==='codex'?'claude':'codex',launchers}
    }
    const task=await page.evaluate(input=>window.buddy.createTask(input),input)
    await page.getByText(input.task_id,{exact:true}).first().click({timeout:15000})
    const read=()=>page.evaluate(t=>window.buddy.getTaskDetail(t.task,t.workspace_key),task)
    const records=[]
    async function attempt(resumed){
      await installStreamObserver(page)
      const initial=await read()
      const before=initial.transcript.length
      await page.evaluate(({task,direction,resumed})=>{
        const args={workspace_key:task.workspace_key,actor:direction}
        const work=resumed?window.buddy.sendMessage(task.task,{...args,message:'继续同一虚构样本的流式验证：分别用 4 段普通中文解释三个数值的加总与排序。保持只读并按 chat 协议回答。'}):
          window.buddy.startTask(task.task,args)
        void work.catch(()=>{})
      },{task,direction,resumed})
      await expect.poll(async()=>{
        const detail=await read()
        if(detail.state.status==='FAILED'||(detail.state.status==='PAUSED'&&detail.latest_failure))return 'FAILED'
        const replies=detail.transcript.slice(before).filter(e=>e.role==='claude'||e.role==='codex')
        if(replies.length>=2&&['PAUSED','DONE','READY'].includes(detail.state.status))return 'DONE'
        return 'RUNNING'
      },{timeout:480000,intervals:[250,500,1000,2000]}).not.toBe('RUNNING')
      const detail=await read()
      const observed=await getStreamReport(page)
      const replies=detail.transcript.slice(before).filter(e=>e.role==='claude'||e.role==='codex')
        .map(e=>({actor:e.role,run:e.meta?.run_id,streamMode:e.meta?.stream_mode,characters:e.content.length,
          sessionMode:detail.events.find(ev=>ev.type==='actor.started'&&ev.run_id===e.meta?.run_id)?.payload?.mode}))
      const result={resumed,status:detail.state.status,replies,observed}
      records.push(result)
      await fs.writeFile(path.join(root,'evidence.json'),JSON.stringify(records,null,2),{mode:0o600})
      for(const reply of replies){
        const run=observed?.runs.filter(r=>r.run===reply.run).at(-1)
        console.log({resumed,actor:reply.actor,streamMode:reply.streamMode,sessionMode:reply.sessionMode,deltas:run?.deltas||0,visibleUpdates:run?.visibleUpdates||0})
      }
      if(detail.latest_failure||replies.length!==2||new Set(replies.map(e=>e.actor)).size!==2||
          replies.some(reply=>{const r=observed?.runs.filter(x=>x.run===reply.run).at(-1);return reply.streamMode!=='incremental'||!r||r.deltas<2||r.visibleUpdates<2}))
        throw Error('Real dual-agent incremental acceptance incomplete; see local evidence. No retry loop.')
    }
    await attempt(false)
    if(mode==='resume')await attempt(true)
    console.log('Real direction verified:',direction,'resume:',mode==='resume','artifact:',root)
  }finally{
    if(app)await app.close().catch(()=>{})
    console.log('Private internal test data:',root)
  }
}
main().catch(error=>{console.error(error.message);process.exitCode=1})

// Opt-in acceptance against REAL installed Codex and Claude launchers.
// Does not install adapters, switch accounts, or read credentials. It consumes
// their normal quota; do not run while quota is exhausted. Run in a permitted
// isolated environment with already-authorized launchers.
const { _electron: electron, expect } = require('@playwright/test')
const fs=require('node:fs/promises')
const path=require('node:path')
const {installStreamObserver,getStreamReport}=require('./stream-observer.cjs')

// Independent check for the synthetic chat-only prompt. A correct DOM can
// still mirror a truncated transcript if only the progress preamble was saved.
function inspectAnswer(raw, content) {
  if (!raw || !content.trim()) return
  raw = raw.trim()
  if (raw === content.trim() && !raw.startsWith('{')) return { progress: 0, matches: true }
  const envelope = /\s*\{\s*"type"\s*:\s*"chat"\s*,\s*"content"\s*:\s*"(?:[^"\\]|\\.)*"\s*\}/y
  let offset = 0, last = '', progress = 0
  while (offset < raw.length) {
    const match = envelope.exec(raw)
    if (!match) return
    let value
    try { value = JSON.parse(match[0]).content } catch { return }
    if (value.trim()) {
      progress += last.length
      last = value
    }
    offset = envelope.lastIndex
  }
  return { progress, matches: last === content }
}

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
    const captured=new Set()
    // Only the isolated synthetic conversation is captured. Keep images private.
    await page.exposeFunction('captureActiveTurn',async run=>{
      if(!/^run_[a-zA-Z0-9_]+$/.test(run)||captured.has(run))return
      captured.add(run)
      await page.screenshot({path:path.join(root,run+'.png')}).catch(()=>{})
    })
    async function attempt(resumed){
      await installStreamObserver(page)
      await page.evaluate(()=>{
        window.__captureObserver?.disconnect()
        const seen=new Set()
        window.__captureObserver=new MutationObserver(()=>{
          const active=document.querySelector('.running-status[data-run]')
          if(!active||seen.has(active.dataset.run))return
          const n=Array.from(active.querySelectorAll('[data-stream-text]')).reduce((n,el)=>n+el.textContent.length,0)
          if(n<65)return
          seen.add(active.dataset.run)
          void window.captureActiveTurn(active.dataset.run)
        })
        window.__captureObserver.observe(document.body,{childList:true,subtree:true,characterData:true})
      })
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
      if(!detail.latest_failure)await expect(page.locator('.conversation-turn .round-events-section')).toHaveCount(resumed?4:2,{timeout:10000})
      const observed=await getStreamReport(page)
      const replies=[]
      for(const [index,e] of detail.transcript.entries()){
        if(index<before||!['claude','codex'].includes(e.role))continue
        const run=e.meta?.run_id
        const events=detail.events.filter(ev=>ev.run_id===run)
        const stream=observed.runs.filter(x=>x.run===run).at(-1)
        const completions=events.filter(ev=>ev.type==='actor.completed')
        const completed=Date.parse(completions[0]?.ts)
        const answer=inspectAnswer(completions[0]?.payload?.raw_text,e.content)
        const rawMatches=completions.length===1&&answer?.matches===true
        // Do not credit a streaming preamble followed by a whole-block answer.
        const beforeEnd=stream?.updates.filter(u=>u.visibleAt<completed&&u.length>(answer?.progress??0))??[]
        const session=detail.state.actor_sessions?.[e.role]
        const previous=initial.state.actor_sessions?.[e.role]
        const selector='.conversation-turn[data-turn-index="'+index+'"] .message-body'
        const finalMatches=await page.evaluate(({selector,content})=>{
          const bodies=document.querySelectorAll(selector)
          const normalize=s=>s.replace(/\s+/g,'')
          return bodies.length===1&&normalize(bodies[0].textContent)===normalize(content)
        },{selector,content:e.content})
        replies.push({actor:e.role,run,protocol:launchers[e.role].protocol,streamMode:e.meta?.stream_mode,
          characters:e.content.length,progressCharacters:answer?.progress,completed,finalMatches,rawMatches,
          sessionMode:events.find(ev=>ev.type==='actor.started')?.payload?.mode,
          sessionVerified:!!session&&(resumed?session===previous:!previous),
          deltas:stream?.deltas??0,updatesBeforeEnd:new Set(beforeEnd.map(u=>u.deltas)).size})
      }
      const result={resumed,status:detail.state.status,replies,observed}
      records.push(result)
      await fs.writeFile(path.join(root,'evidence.json.tmp'),JSON.stringify(records,null,2),{mode:0o600})
      await fs.rename(path.join(root,'evidence.json.tmp'),path.join(root,'evidence.json'))
      await page.screenshot({path:path.join(root,resumed?'resumed.png':'initial.png')})
      console.log({resumed,status:result.status,replies})
      if(detail.latest_failure||replies.length!==2||replies[0].actor!==direction||
          new Set(replies.map(e=>e.actor)).size!==2||new Set(replies.map(e=>e.run)).size!==2||
          replies.some(r=>r.streamMode!=='incremental'||r.deltas<2||r.updatesBeforeEnd<2||
            !r.rawMatches||!r.finalMatches||!r.sessionVerified||r.sessionMode!==(resumed?'resume':'start')))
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

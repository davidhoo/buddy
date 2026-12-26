// Isolated Electron + native CLI parser acceptance. Fixtures named claude/codex
// are absolute local executables containing only synthetic protocol output.
const { _electron: electron, expect } = require('@playwright/test')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')

async function main(){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'buddy-cli-live-'))
  const home=path.join(root,'home'),data=path.join(root,'data'),repo=path.join(root,'repo'),gate=path.join(root,'gate'),bin=path.join(root,'fixtures')
  await Promise.all([home,data,repo,gate,bin].map(p=>fs.mkdir(p,{recursive:true})))
  const script=`#!${process.execPath}
const fs=require('node:fs'),path=require('node:path')
const name=path.basename(process.argv[1])
const args=process.argv.slice(2)
if(args.includes('--help')){console.log('--include-partial-messages --output-format stream-json');process.exit(0)}
if(args.includes('--version')){console.log('fixture 1.0');process.exit(0)}
if(!args.includes('-p')&&!args.includes('exec'))process.exit(0)
const gate=${JSON.stringify(gate)}
const send=o=>process.stdout.write(JSON.stringify(o)+'\\n')
const wait=label=>new Promise(resolve=>{const t=setInterval(()=>{if(fs.existsSync(path.join(gate,label))){clearInterval(t);resolve()}},25)})
const envelope=s=>JSON.stringify({type:'chat',content:s})
const delta=text=>send({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text}}})
process.stdin.resume()
process.stdin.on('end',async()=>{
 if(name==='claude'){
  if(!args.includes('--include-partial-messages')){process.exitCode=2;return}
  send({type:'system',subtype:'init',session_id:'synthetic-claude',model:'fixture'})
  send({type:'stream_event',event:{type:'message_start'}})
  delta('{"type":"chat","content":"CLI Claude 第一段')
  await wait('claude-2')
  send({type:'stream_event',event:{type:'content_block_start',content_block:{type:'tool_use',name:'FixtureTool',id:'t1',input:{path:'fixture.txt'}}}})
  delta(' · 第二段')
  await wait('claude-end')
  send({type:'user',message:{content:[{type:'tool_result',tool_use_id:'t1',content:'TOOL_ONLY'}]}})
  delta(' · 第三段"}')
  const output=envelope('CLI Claude 第一段 · 第二段 · 第三段')
  send({type:'assistant',message:{content:[{type:'text',text:output}]}})
  send({type:'result',subtype:'success',result:output,session_id:'synthetic-claude'})
 }else{
  send({type:'thread.started',thread_id:'synthetic-codex'})
  send({type:'item.started',item:{id:'call',type:'command_execution',command:'fixture no-op',status:'in_progress'}})
  await wait('codex-block')
  send({type:'item.completed',item:{id:'call',type:'command_execution',command:'fixture no-op',status:'completed',exit_code:0}})
  const output=envelope('CLI Codex 整段输出')
  send({type:'item.completed',item:{id:'reply',type:'agent_message',text:output}})
  await wait('codex-end')
  const i=args.indexOf('-o')
  if(i>=0)fs.writeFileSync(args[i+1],output)
  send({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}})
 }
})
`
  for(const n of ['claude','codex'])await fs.writeFile(path.join(bin,n),script,{mode:0o700})
  const env={...process.env,HOME:home,USERPROFILE:home,BUDDY_DATA_ROOT:data,XDG_CONFIG_HOME:path.join(home,'.config'),XDG_CACHE_HOME:path.join(home,'.cache'),PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}
  for(const k of Object.keys(env))if(/api.?key|access.?token|auth.?token|authorization|^CODEX_HOME$|^CLAUDE_CONFIG_DIR$/i.test(k))delete env[k]
  delete env.ELECTRON_RENDERER_URL
  let app
  try{
    app=await electron.launch({args:[path.resolve(__dirname,'../../out/main/index.js'),'--user-data-dir='+path.join(root,'chrome')],env,cwd:repo,timeout:30000})
    const page=await app.firstWindow()
    await page.waitForFunction(()=>typeof window.buddy?.createTask==='function')
    await page.evaluate(()=>window.buddy.updateGlobalSettings({max_rounds:2,countdown_seconds:0,system_notifications_enabled:false}))
    const launcher=name=>({protocol:'cli',command:path.join(bin,name),env:{HOME:home},timeout_seconds:40})
    const input={task_id:'native-cli-fixture',repo_root:repo,task_text:'Native CLI protocol fixture',settings:{implementer_actor:'claude',reviewer_actor:'codex',seed_actor_sessions:{claude:'synthetic-claude',codex:'synthetic-codex'},launchers:{claude:launcher('claude'),codex:launcher('codex')}}}
    const task=await page.evaluate(input=>window.buddy.createTask(input),input)
    await page.getByText('native-cli-fixture',{exact:true}).first().click({timeout:15000})
    await expect(page.getByText('Native CLI protocol fixture',{exact:true})).toBeVisible()
    await page.evaluate(t=>{void window.buddy.startTask(t.task,{workspace_key:t.workspace_key,actor:'claude'}).catch(()=>{})},task)
    const live=page.locator('.running-status .stream-body')
    const detail=()=>page.evaluate(t=>window.buddy.getTaskDetail(t.task,t.workspace_key),task)
    await expect(live).toContainText('CLI Claude 第一段',{timeout:20000})
    if(!(await detail()).state.status.startsWith('RUNNING_'))throw Error('Claude not blocked at first gate')
    await fs.writeFile(path.join(gate,'claude-2'),'go')
    await expect.poll(async()=> (await live.locator('[data-stream-text]').allTextContents()).join('').replace(/\n/g,'')).toContain('CLI Claude 第一段 · 第二段')
    await page.locator('.running-status .turn-tool-row').click()
    await expect(page.locator('.turn-tool-title')).toContainText('FixtureTool')
    await expect(page.locator('.turn-tool-card')).toContainText('fixture.txt')
    if((await live.locator('[data-stream-text]').allTextContents()).join('').includes('TOOL_ONLY'))throw Error('Tool leaked into正文')
    await fs.writeFile(path.join(gate,'claude-end'),'go')
    await expect(page.locator('.conversation-turn .message-body').filter({hasText:'CLI Claude 第一段 · 第二段 · 第三段'})).toHaveCount(1,{timeout:15000})
    console.log('CLI Claude fixture: actual incremental pre-completion display PASS')
    await expect(page.locator('.running-status .turn-header')).toContainText('Codex',{timeout:15000})
    await expect(live).not.toContainText('CLI Codex')
    await fs.writeFile(path.join(gate,'codex-block'),'go')
    await expect.poll(async()=> (await live.locator('[data-stream-text]').allTextContents()).join('').replace(/\n/g,''),{timeout:10000}).toBe('CLI Codex 整段输出')
    await expect(page.locator('.running-status .turn-summary')).toContainText(/Block output|整段返回|整段回傳/)
    if(!(await detail()).state.status.startsWith('RUNNING_'))throw Error('Codex not blocked at full response gate')
    await fs.writeFile(path.join(gate,'codex-end'),'go')
    await expect(page.locator('.conversation-turn .message-body').filter({hasText:'CLI Codex 整段输出'})).toHaveCount(1,{timeout:15000})
    await expect(page.locator('.running-status')).toHaveCount(0)
    const final=await detail()
    const modes=final.transcript.filter(e=>e.role==='claude'||e.role==='codex').map(e=>[e.role,e.meta?.stream_mode])
    if(JSON.stringify(modes)!==JSON.stringify([['claude','incremental'],['codex','block']]))throw Error('Wrong final stream modes '+JSON.stringify(modes))
    await expect(page.locator('.conversation-turn .turn-header').last()).toContainText(/Block output|整段返回|整段回傳/)
    console.log('CLI Codex fixture: whole-block display without synthesized typing PASS')
    console.log('Synthetic native CLI fixture artifacts:',root)
  }finally{if(app)await app.close().catch(()=>{})}
}
main().catch(e=>{console.error(e);process.exitCode=1})

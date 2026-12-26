// Native Electron acceptance with deterministic, gated ACP fixtures.
// Never invokes a real agent or uses the installed Buddy profile.
const { _electron: electron, expect } = require('@playwright/test')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const {execFileSync}=require('node:child_process')
const {installStreamObserver,getStreamReport}=require('./stream-observer.cjs')

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'buddy-native-live-'))
  const data = path.join(root, 'data')
  const home = path.join(root, 'home')
  const repo = path.join(root, 'fixture-repo')
  const gate = path.join(root, 'gates')
  await Promise.all([data, home, repo, gate].map(p => fs.mkdir(p, { recursive: true })))
  const fake = path.join(root, 'acp-fixture.cjs')
  await fs.writeFile(fake, `
const readline = require('node:readline')
const fs = require('node:fs')
const path = require('node:path')
const role = process.argv[2]
const gate = process.argv[3]
const rl = readline.createInterface({input:process.stdin})
let sessionId = role + '-fixture-session'
const send = value => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...value})+'\\n')
const update = payload => send({method:'session/update',params:{sessionId,update:payload}})
const text = value => update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:value}})
const wait = name => new Promise(resolve => { const timer=setInterval(()=>{if(fs.existsSync(path.join(gate,role+'-'+name))){clearInterval(timer);resolve()}},25) })
rl.on('line',async line=>{
 const r=JSON.parse(line)
 if(r.method==='initialize')send({id:r.id,result:{protocolVersion:'1.0',agentInfo:{name:'local-fixture',version:'1'},agentCapabilities:{loadSession:true}}})
 else if(r.method==='session/new'||r.method==='session/load'){sessionId=r.params?.sessionId||sessionId;send({id:r.id,result:{sessionId}})}
 else if(r.method==='session/prompt'){
   text('{"type":"'+(role.endsWith('-finish')?'break':'chat')+'","content":"'+role+' 第一段')
   await wait('second')
   update({sessionUpdate:'tool_call',toolCallId:'t1',title:'Read fixture',status:'in_progress',rawInput:{path:'fixture.txt'}})
   text(' · 第二段')
   if(role==='perf')for(let i=0;i<30;i++){await new Promise(r=>setTimeout(r,12));text(' ·p'+String(i).padStart(2,'0'))}
   await wait('complete')
   update({sessionUpdate:'tool_call_update',toolCallId:'t1',status:'completed',content:[{type:'text',text:'TOOL_RESULT_NOT_BODY'}]})
   text(' · 第三段 完成"}')
   send({id:r.id,result:{stopReason:'end_turn'}})
 }
 else if(r.id)send({id:r.id,result:{}})
})
`)
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, BUDDY_DATA_ROOT: data,
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_CACHE_HOME: path.join(home, '.cache'),
    // Use only synthetic launchers, no inherited agent/model credentials.
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin'
  }
  for (const key of Object.keys(env)) if (/api.?key|access.?token|auth.?token|authorization|^CODEX_HOME$|^CLAUDE_CONFIG_DIR$/i.test(key)) delete env[key]
  delete env.ELECTRON_RENDERER_URL
  let app
  try {
    app = await electron.launch({
      args: [path.resolve(__dirname,'../../out/main/index.js'), '--user-data-dir='+path.join(root,'chrome')],
      env, cwd: repo, timeout: 30000
    })
    const page = await app.firstWindow()
    page.on('pageerror', error => console.error('Renderer page error:',error.message))
    await page.waitForFunction(() => typeof window.buddy?.createTask === 'function')
    await page.evaluate(async () => { await window.buddy.updateGlobalSettings({max_rounds:2,countdown_seconds:0,system_notifications_enabled:false}) })
    const launcher = role => ({protocol:'acp',command:process.execPath,args:[fake,role,gate],env:{HOME:home},timeout_seconds:60})
    const input = {task_id:'native-stream-fixture',repo_root:repo,task_text:'Gate-controlled native conversation',
      settings:{implementer_actor:'opencode',reviewer_actor:'cursor',seed_actor_sessions:{opencode:'opencode-fixture-session',cursor:'cursor-fixture-session'},
      launchers:{opencode:launcher('opencode'),cursor:launcher('cursor')}}}
    const task = await page.evaluate(input => window.buddy.createTask(input),input)
    const standby = await page.evaluate(input => window.buddy.createTask({...input,task_id:'native-standby-fixture',task_text:'Standby fixture'}),input)
    const fixtureFile=path.join(root,'picked.txt')
    await fs.writeFile(fixtureFile,'synthetic attachment')
    // Only the private test Electron instance is mocked at its native dialog boundary;
    // IPC, file stat, composer attachment state and removal are real.
    await app.evaluate(({dialog}, file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]})},fixtureFile)

    await page.getByText('native-stream-fixture',{exact:true}).first().click({timeout:15000})
    await expect(page.getByText('Gate-controlled native conversation',{exact:true})).toBeVisible()
    await page.getByRole('button',{name:/添加附件|新增附件|Add attachment/}).click()
    await expect(page.getByText('picked.txt',{exact:true})).toBeVisible()
    await page.locator('button[title]').filter({has:page.locator('svg.lucide-x')}).first().click()
    await expect(page.getByText('picked.txt',{exact:true})).toHaveCount(0)
    console.log('Native isolated attachment IPC and removal PASS')
    await page.evaluate(task => { void window.buddy.startTask(task.task,{workspace_key:task.workspace_key,actor:'opencode'}).catch(()=>{}); },task)
    const detail = () => page.evaluate(task => window.buddy.getTaskDetail(task.task,task.workspace_key),task)
    for (const role of ['opencode','cursor']) {
      const live = page.locator('.running-status .stream-body')
      await expect(live).toContainText(role+' 第一段',{timeout:20000})
      if(role==='opencode') {
        await page.getByText('native-standby-fixture',{exact:true}).first().click()
        await expect(page.getByText('Standby fixture',{exact:true})).toBeVisible()
        await expect(page.locator('.running-status')).toHaveCount(0)
        await page.getByText('native-stream-fixture',{exact:true}).first().click()
        await expect(live).toContainText(role+' 第一段')
        await page.reload()
        await page.getByText('native-stream-fixture',{exact:true}).first().click({timeout:15000})
        await expect(live).toContainText(role+' 第一段')
        console.log('Native task switch and renderer reload restored live snapshot PASS')
        await page.locator('.conversation-composer textarea').fill('temporary queued instruction')
        await page.getByRole('button',{name:/加入指令队列|加入指令佇列|Queue instruction/}).click()
        await expect(page.locator('.queue-tray')).toContainText('temporary queued instruction')
        await page.locator('.queue-tray button[title]').filter({has:page.locator('svg.lucide-trash-2')}).click()
        await expect(page.locator('.queue-tray')).toHaveCount(0)
        console.log('Native queue add/remove while running PASS')
      }
      let before = await detail()
      if(!before.state.status.startsWith('RUNNING_') || before.transcript.some(e=>e.content.includes(role+' 第一段'))) throw Error('Fixture completed before first gate')
      await fs.writeFile(path.join(gate,role+'-second'),'go')
      await expect.poll(async()=> (await live.locator('[data-stream-text]').allTextContents()).join('').replace(/\n/g,''),{timeout:10000}).toContain(role+' 第一段 · 第二段')
      await page.locator('.running-status .turn-tool-row').first().click()
      await expect(page.locator('.turn-tool-title')).toContainText('Read fixture')
      await expect(page.locator('.turn-tool-card')).toContainText('fixture.txt')
      if((await live.locator('[data-stream-text]').allTextContents()).join('').includes('TOOL_RESULT_NOT_BODY'))throw Error('Tool result leaked into正文')
      if(role==='cursor') {
        await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1000,700))
        const noOverflow=await page.locator('.conversation-shell').evaluate(el=>el.scrollWidth <= el.clientWidth+1)
        if(!noOverflow)throw Error('Narrow middle has overflow')
        console.log('Native narrow viewport PASS')
      }
      const screenshot = path.join(root,role+'-running.png')
      await page.screenshot({path:screenshot})
      console.log(role+' native screenshot:',screenshot)
      before = await detail()
      if(!before.state.status.startsWith('RUNNING_') || before.transcript.some(e=>e.content.includes(role+' 第二段'))) throw Error('Fixture completed before second gate')
      await fs.writeFile(path.join(gate,role+'-complete'),'go')
      await expect(page.locator('.conversation-turn .message-body').filter({hasText:role+' 第一段 · 第二段 · 第三段 完成'})).toHaveCount(1,{timeout:15000})
      console.log(role+' gated live chunks, tool state, and final copy: PASS')
    }
    const final = await detail()
    const answers = final.transcript.filter(e=>e.role==='opencode'||e.role==='cursor')
    if(answers.length!==2 || answers.some(e=>e.meta?.stream_mode!=='incremental')) throw Error('Expected two incremental final replies: '+answers.length)
    await page.locator('.conversation-turn .round-events-toggle').first().click()
    await expect(page.locator('.round-timeline-expanded .turn-tool-title').first()).toContainText('Read fixture')
    await page.locator('.conversation-turn .round-events-toggle').first().click()
    await expect(page.locator('.round-timeline-expanded')).toHaveCount(0)
    await expect(page.locator('.running-status')).toHaveCount(0,{timeout:10000})
    await page.screenshot({path:path.join(root,'final.png')})
    console.log('Native controlled two-role flow PASS; artifacts:',root)
    // Second fixture: inspect a long history while a later reply arrives, then
    // interrupt and verify the partial answer survives changing tasks.
    const longGate=path.join(root,'long-gate')
    await fs.mkdir(longGate)
    const longer={...input,task_id:'native-long-history',task_text:'Long history test',
      settings:{...input.settings,launchers:{opencode:{...launcher('opencode'),args:[fake,'opencode',longGate]},cursor:launcher('cursor')}}}
    const longTask=await page.evaluate(input=>window.buddy.createTask(input),longer)
    const entries=Array.from({length:12},(_,i)=>({seq:i+1,role:i%2?'opencode':'human',ts:new Date().toISOString(),
      content:(i%2?'Historical answer '+i+'\n\n'+'Long paragraph. '.repeat(130):'Repeated human instruction'),meta:{round:i+1}}))
    await fs.writeFile(path.join(longTask.path,'transcript.jsonl'),entries.map(e=>JSON.stringify(e)).join('\n')+'\n')
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1400,900))
    await page.getByText('native-long-history',{exact:true}).first().click()
    await expect(page.getByText('Repeated human instruction',{exact:true})).toHaveCount(6)
    await expect(page.locator('.conversation-nav button')).toHaveCount(12)
    await page.evaluate(t=>{void window.buddy.startTask(t.task,{workspace_key:t.workspace_key,actor:'opencode'}).catch(()=>{})},longTask)
    await expect(page.locator('.running-status .stream-body')).toContainText('opencode 第一段')
    await page.locator('.conversation-nav button').first().focus()
    await expect(page.getByRole('tooltip')).toContainText('Repeated human instruction')
    await page.locator('.conversation-nav button').first().click()
    const beforeY=await page.locator('.conversation-scroll').evaluate(e=>e.scrollTop)
    await fs.writeFile(path.join(longGate,'opencode-second'),'go')
    await expect(page.locator('.running-status .stream-body')).toContainText('第二段')
    const afterY=await page.locator('.conversation-scroll').evaluate(e=>e.scrollTop)
    if(Math.abs(afterY-beforeY)>12)throw Error('Streaming displaced historical reading position')
    await page.getByRole('button',{name:/回到最新|回到最底|滚动到底部|捲動到底部|Scroll to bottom|跳至底部/i}).first().click().catch(async()=>page.locator('.conversation-shell button[title]').filter({has:page.locator('svg path[d="M4 6L8 10L12 6"]')}).first().click())
    await page.evaluate(t=>window.buddy.interrupt(t.task,t.workspace_key),longTask)
    await expect(page.locator('.running-status')).toContainText(/未完成|Incomplete/)
    await expect(page.locator('.running-status .stream-body')).toContainText('第二段')
    await page.getByText('native-standby-fixture',{exact:true}).first().click()
    await page.getByText('native-long-history',{exact:true}).first().click()
    await expect(page.locator('.running-status .stream-body')).toContainText('第二段')
    if((await page.evaluate(t=>window.buddy.getTaskDetail(t.task,t.workspace_key),longTask)).transcript.length!==12)throw Error('Incomplete text persisted into formal transcript')
    console.log('Native long history, jump, reading-position stability and interruption recovery PASS')
    const bigTask=await page.evaluate(input=>window.buddy.createTask(input),{...longer,task_id:'native-windowed-history',task_text:'Windowed history test'})
    const many=Array.from({length:150},(_,i)=>({seq:i+1,role:i%2?'opencode':'human',ts:new Date().toISOString(),content:'Window row '+i,meta:{round:i+1}}))
    await fs.writeFile(path.join(bigTask.path,'transcript.jsonl'),many.map(e=>JSON.stringify(e)).join('\n')+'\n')
    await page.getByText('native-windowed-history',{exact:true}).first().click()
    await expect(page.locator('.conversation-turn')).toHaveCount(80)
    await expect(page.getByText('Window row 149',{exact:true})).toBeVisible()
    await expect(page.getByText('Window row 0',{exact:true})).toHaveCount(0)
    await page.locator('.conversation-nav button').first().click()
    await expect(page.getByText('Window row 0',{exact:true})).toBeVisible()
    await expect(page.locator('.conversation-turn')).toHaveCount(80)
    await expect(page.getByText('Window row 149',{exact:true})).toHaveCount(0)
    await page.locator('.conversation-nav button').last().click()
    await expect(page.getByText('Window row 149',{exact:true})).toBeVisible()
    await expect(page.locator('.conversation-turn')).toHaveCount(80)
    const delta=await page.evaluate(async t=>{
      const before=await window.buddy.getTaskDetail(t.task,t.workspace_key)
      const sig=rows=>rows.length?JSON.stringify([rows[0].seq,rows[0].ts,rows.at(-1).seq,rows.at(-1).ts]):''
      return window.buddy.getTaskUpdate(t.task,t.workspace_key,{createdAt:before.state.created_at??'',logRevision:before.log_revision,eventCount:before.events.length,transcriptCount:before.transcript.length,eventSignature:sig(before.events),transcriptSignature:sig(before.transcript)})
    },bigTask)
    if(delta.reset||delta.transcript.length||delta.events.length)throw Error('Unchanged history returned duplicate rows')
    console.log('Native 150-turn bounded window, non-rendered jump and empty incremental IPC PASS')
    const search=page.getByRole('textbox',{name:/Search tasks and history|搜索任务和历史正文|搜尋任務和歷史正文/})
    await expect(page.getByRole('combobox',{name:/Task status filter|任务状态筛选|任務狀態篩選/})).toHaveCount(0)
    await search.fill('Window row 42')
    await expect(page.getByText('native-windowed-history',{exact:true})).toBeVisible()
    await expect(page.locator('.group\/task').filter({hasText:'Window row 42'})).toHaveCount(1,{timeout:15000}).catch(async()=>await expect(page.getByText(/Window row 42/).first()).toBeVisible())
    await page.getByText('native-windowed-history',{exact:true}).first().click()
    await expect(page.locator('.conversation-turn').getByText('Window row 42',{exact:true})).toBeVisible()
    await expect(page.getByText('Window row 149',{exact:true})).toHaveCount(0)
    await search.fill('')
    console.log('Native global history search and matching-turn navigation PASS')


    await page.evaluate(()=>{localStorage.setItem('theme-mode','dark');localStorage.setItem('buddy.language','zh-TW')})
    await page.reload()
    await page.getByText('native-long-history',{exact:true}).first().click({timeout:15000})
    await page.screenshot({path:path.join(root,'dark-history.png')})
    // Timing: 30 real producer fragments, not artificial typing animation.
    const perfGate=path.join(root,'perf-gate')
    await fs.mkdir(perfGate)
    const perfInput={...input,task_id:'native-stream-perf',task_text:'Native streaming latency sample',
      settings:{...input.settings,seed_actor_sessions:{opencode:'fixture-perf',cursor:'fixture-cursor'},launchers:{opencode:{...launcher('opencode'),args:[fake,'perf',perfGate]},cursor:launcher('cursor')}}}
    await page.evaluate(()=>window.buddy.updateGlobalSettings({max_rounds:1,countdown_seconds:0,system_notifications_enabled:false}))
    const perfTask=await page.evaluate(input=>window.buddy.createTask(input),perfInput)
    await page.getByText('native-stream-perf',{exact:true}).first().click()
    await installStreamObserver(page)
    await page.evaluate(t=>{void window.buddy.startTask(t.task,{workspace_key:t.workspace_key,actor:'opencode'}).catch(()=>{})},perfTask)
    await expect(page.locator('.running-status .stream-body')).toContainText('perf 第一段')
    await fs.writeFile(path.join(perfGate,'perf-second'),'go')
    await expect(page.locator('.running-status .stream-body')).toContainText('·p29')
    const measured=await getStreamReport(page)
    const delays=measured.samples.map(s=>s.ms).sort((a,b)=>a-b)
    if(delays.length<25)throw Error('Insufficient measured native live samples: '+delays.length)
    const p95=delays[Math.ceil(delays.length*.95)-1]
    console.log('Native foreground IPC-to-DOM latency samples:',delays.length,'p95 ms:',p95,'max ms:',delays.at(-1))
    await fs.writeFile(path.join(root,'stream-latency.json'),JSON.stringify({p95,samples:measured},null,2))
    await fs.writeFile(path.join(perfGate,'perf-complete'),'go')
    await expect(page.locator('.running-status')).toHaveCount(0,{timeout:10000})
    // Dual-break completion and changed-files entry (all files synthetic).
    const finishGate=path.join(root,'finish-gate'),doneRepo=path.join(root,'done-repo')
    await fs.mkdir(finishGate);await fs.mkdir(doneRepo)
    execFileSync('/usr/bin/git',['init','-q',doneRepo],{stdio:'ignore'})
    await fs.writeFile(path.join(doneRepo,'changed-fixture.txt'),'synthetic change')
    await page.evaluate(()=>window.buddy.updateGlobalSettings({max_rounds:2,countdown_seconds:0,system_notifications_enabled:false}))
    const doneInput={...input,task_id:'native-dual-finish',repo_root:doneRepo,task_text:'Dual completion fixture',
      settings:{...input.settings,launchers:{opencode:{...launcher('opencode'),args:[fake,'opencode-finish',finishGate]},cursor:{...launcher('cursor'),args:[fake,'cursor-finish',finishGate]}}}}
    const doneTask=await page.evaluate(input=>window.buddy.createTask(input),doneInput)
    await page.getByText('native-dual-finish',{exact:true}).first().click()
    await page.evaluate(t=>{void window.buddy.startTask(t.task,{workspace_key:t.workspace_key,actor:'opencode'}).catch(()=>{})},doneTask)
    for(const role of ['opencode-finish','cursor-finish']){
      await expect(page.locator('.running-status .stream-body')).toContainText(role+' 第一段')
      if(role==='cursor-finish')await expect(page.locator('.conversation-turn').filter({hasText:/等待.*确认/})).toHaveCount(1)
      await fs.writeFile(path.join(finishGate,role+'-second'),'go')
      await expect(page.locator('.running-status .stream-body')).toContainText('第二段')
      await fs.writeFile(path.join(finishGate,role+'-complete'),'go')
    }
    await expect.poll(async()=> (await page.evaluate(t=>window.buddy.getTaskDetail(t.task,t.workspace_key),doneTask)).state.status,{timeout:10000}).toBe('DONE')
    await expect(page.locator('.conversation-turn').filter({hasText:/均确认任务完成/})).toHaveCount(1)
    const stats=page.getByRole('button',{name:/Usage|用量统计|用量統計/})
    await expect(stats).toHaveAttribute('aria-expanded','true')
    await expect(page.locator('.task-done-stats')).toBeVisible()
    const changed=page.getByRole('button',{name:/Changed files|变更文件|變更檔案/})
    await expect(changed).toBeVisible()
    await changed.click()
    await expect(page.getByText('changed-fixture.txt',{exact:true}).last()).toBeVisible()
    const finishedRow=page.locator('[class~="group/task"]').getByText('native-dual-finish',{exact:true})
    // The changes modal may still be open; dismiss it before the sidebar action.
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-buddy-modal]')).toHaveCount(0)
    await finishedRow.click({button:'right'})
    const archive=page.getByText(/Archive task|归档任务|歸檔任務/,{exact:true})
    await archive.click()
    const state=()=>page.evaluate(t=>window.buddy.getTaskDetail(t.task,t.workspace_key),doneTask)
    await expect.poll(async()=>Boolean((await state()).state.archived_at)).toBe(true)
    await expect(finishedRow).toHaveCount(0)
    await search.fill('Dual completion fixture')
    await expect(finishedRow).toBeVisible()
    await finishedRow.click({button:'right'})
    await page.getByRole('menuitem',{name:/Restore from archive|取消归档|取消歸檔/}).click()
    await expect.poll(async()=>Boolean((await state()).state.archived_at)).toBe(false)
    await search.fill('')
    await expect(finishedRow).toBeVisible()
    const progress=page.locator('[data-task-progress]')
    await expect(progress).toContainText(/Both agents confirmed|双方已确认|雙方已確認/)
    await progress.locator('button').first().click()
    await expect(progress).toContainText(/Final review|最终审查结论|最終審查結論/)
    await expect(progress).toContainText('changed-fixture.txt')
    await expect(progress).toContainText(/Completion worktree snapshot|完成时工作区快照|完成時工作區快照/)

    console.log('Native dual-break confirmation, default-expanded statistics, changed-file entry and archive/restore PASS')
    console.log('Final isolated artifacts:',root)

  } catch (error) {
    console.log('Native fixture directory:',root)
    throw error
  } finally {
    if (app) await app.close().catch(()=>{})
  }
}
main().catch(error=>{console.error(error);process.exitCode=1})

// Helper for native synthetic fixtures and later real-agent acceptance.
// Records timings and lengths only; does not retain prompt, answer text or credentials.
async function installStreamObserver(page) {
  await page.evaluate(() => {
    window.__buddyStreamObserver?.dispose?.()
    const perRun = new Map()
    const pending = []
    const samples = []
    const lengths = new Map()
    const unsubscribe = window.buddy.onTaskEvent(({workspace_key,task_id,event}) => {
      const patch=event.payload?.patch
      if(event.type!=='actor.stdout'||!event.run_id||!patch)return
      const key=JSON.stringify([workspace_key,task_id,event.run_id,patch.attempt])
      let run=perRun.get(key)
      if(!run){run={run:event.run_id,actor:event.actor,attempt:patch.attempt,seq:0,length:0,deltas:0};perRun.set(key,run)}
      if(patch.seq<=run.seq)return
      run.seq=patch.seq
      if(patch.change.kind==='start')run.length=0
      if(patch.change.kind==='replace')run.length=patch.change.text.length
      if(patch.change.kind==='append'){
        run.length+=patch.change.text.length;run.deltas++
        pending.push({run:event.run_id,actor:event.actor,attempt:patch.attempt,seq:patch.seq,expectedLength:run.length,emitted:Date.parse(event.ts)})
      }
    })
    function check(){
      const active=document.querySelector('.running-status[data-run]')
      if(!active)return
      const run=active.getAttribute('data-run')
      const body=active.querySelector('.stream-body')
      if(!run||!body||!body.getClientRects().length)return
      const length=Array.from(body.querySelectorAll('[data-stream-text]')).reduce((n,el)=>n+(el.textContent?.length||0),0)
      if(length>0){
        const seen=lengths.get(run)||[]
        if(seen.at(-1)!==length){seen.push(length);lengths.set(run,seen)}
      }
      // Plain-text fixtures only: a visible text length proves it reached DOM.
      // Markdown-rich real replies still report only conservative observed updates.
      for(let i=pending.length-1;i>=0;i--){
        const item=pending[i]
        if(item.run!==run||length<item.expectedLength)continue
        pending.splice(i,1)
        samples.push({...item,visibleAt:Date.now(),ms:Math.max(0,Date.now()-item.emitted)})
      }
    }
    const observer=new MutationObserver(check)
    observer.observe(document.body,{childList:true,subtree:true,characterData:true})
    window.__buddyStreamObserver={
      report:()=>({samples:[...samples],runs:[...perRun.values()].map(r=>({...r,visibleUpdates:(lengths.get(r.run)||[]).length})),pending:pending.length}),
      dispose:()=>{observer.disconnect();unsubscribe()}
    }
  })
}
async function getStreamReport(page){return page.evaluate(()=>window.__buddyStreamObserver?.report())}
module.exports={installStreamObserver,getStreamReport}

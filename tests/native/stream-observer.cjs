// Helper for native synthetic fixtures and later real-agent acceptance.
// Records timings and lengths only; does not retain prompt, answer text or credentials.
async function installStreamObserver(page) {
  await page.evaluate(() => {
    window.__buddyStreamObserver?.dispose?.()
    const perRun = new Map()
    const pending = []
    const samples = []
    const activeAttempts = new Map()
    const unsubscribe = window.buddy.onTaskEvent(({workspace_key,task_id,event}) => {
      const patch=event.payload?.patch
      if(event.type!=='actor.stdout'||!event.run_id||!patch)return
      const key=JSON.stringify([workspace_key,task_id,event.run_id,patch.attempt])
      let run=perRun.get(key)
      if(!run){
        run={run:event.run_id,actor:event.actor,attempt:patch.attempt,seq:0,length:0,deltas:0,updates:[]}
        perRun.set(key,run)
        activeAttempts.set(event.run_id,run)
      }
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
      const current=activeAttempts.get(run)
      if(length>0 && current && current.deltas>0 && current.updates.at(-1)?.length!==length){
        current.updates.push({length,visibleAt:Date.now(),deltas:current.deltas})
      }
      // Plain-text fixtures only: a visible text length proves it reached DOM.
      // Markdown-rich real replies still report only conservative observed updates.
      for(let i=pending.length-1;i>=0;i--){
        const item=pending[i]
        if(item.run!==run||item.attempt!==current?.attempt||length<item.expectedLength)continue
        pending.splice(i,1)
        samples.push({...item,visibleAt:Date.now(),ms:Math.max(0,Date.now()-item.emitted)})
      }
    }
    const observer=new MutationObserver(check)
    observer.observe(document.body,{childList:true,subtree:true,characterData:true})
    window.__buddyStreamObserver={
      report:()=>({samples:[...samples],runs:[...perRun.values()].map(r=>({...r,visibleUpdates:r.updates.length})),pending:pending.length}),
      dispose:()=>{observer.disconnect();unsubscribe()}
    }
  })
}
async function getStreamReport(page){return page.evaluate(()=>window.__buddyStreamObserver?.report())}
module.exports={installStreamObserver,getStreamReport}

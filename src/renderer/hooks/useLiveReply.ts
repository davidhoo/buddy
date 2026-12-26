import { useEffect, useState } from 'react'
import { applyLivePatch, type LiveReply, type LivePatch } from '../../shared/live-reply'
import { api } from '../lib/api'

export function useLiveReply(workspace: string, task: string, run: string | undefined) {
  const key = JSON.stringify([workspace, task, run])
  const [view, setView] = useState<{ key: string; reply: LiveReply }>()
  useEffect(() => {
    if (!run) return
    let disposed = false
    let frame: number | undefined
    let reply: LiveReply | undefined
    // Subscribe before asking for a snapshot. The snapshot may already include
    // queued patches, or a retry may have started while the call was in flight.
    let pending: LivePatch[] | undefined = []
    function paint() {
      if (!reply || disposed || frame !== undefined) return
      frame = requestAnimationFrame(() => {
        frame = undefined
        if (reply && !disposed) setView({ key, reply })
      })
    }
    const unsubscribe = api.onTaskEvent(envelope => {
      const event = envelope.event
      if (envelope.workspace_key !== workspace || envelope.task_id !== task ||
          event.run_id !== run || event.type !== 'actor.stdout') return
      const patch = event.payload.patch as LivePatch | undefined
      if (!patch) return
      if (pending) pending.push(patch)
      else { reply = applyLivePatch(reply, patch); paint() }
    })
    Promise.resolve(api.getLiveReply?.(workspace, task, run)).catch(() => undefined).then(snapshot => {
      if (disposed) return
      reply = snapshot
      for (const patch of pending ?? []) reply = applyLivePatch(reply, patch)
      pending = undefined
      paint()
    })
    return () => {
      disposed = true
      unsubscribe()
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  }, [key, workspace, task, run])
  return view?.key === key ? view.reply : undefined
}

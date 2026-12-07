import type { BrowserWindow } from 'electron'
import type { TaskEventEnvelope } from '../../shared/types'

type Subscriber = (event: TaskEventEnvelope) => void

export class BuddyEventBus {
  private readonly subscribers = new Set<Subscriber>()

  subscribe(callback: Subscriber): () => void {
    this.subscribers.add(callback)
    return () => this.subscribers.delete(callback)
  }

  publish(event: TaskEventEnvelope): void {
    for (const subscriber of this.subscribers) {
      try {
        subscriber(event)
      } catch {
        // Isolate subscriber errors so a failing listener cannot abort publishers or other subscribers.
      }
    }
  }

  publishToWindow(window: BrowserWindow, event: TaskEventEnvelope): void {
    if (window.isDestroyed() || window.webContents.isDestroyed()) return
    try {
      window.webContents.send('buddy:event', event)
    } catch {
      // Ignore sends to a closing or destroyed window.
    }
  }
}

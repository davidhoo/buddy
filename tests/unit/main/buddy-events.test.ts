import { describe, expect, it, vi } from 'vitest'
import { BuddyEventBus } from '../../../src/main/buddy/events'

describe('BuddyEventBus', () => {
  it('publishes task event envelopes to subscribers', () => {
    const bus = new BuddyEventBus()
    const callback = vi.fn()
    const unsubscribe = bus.subscribe(callback)

    bus.publish({
      workspace_key: 'abc123def456',
      task_id: 'demo',
      event: {
        seq: 1,
        type: 'task.updated',
        ts: '2026-05-26T00:00:00.000Z',
        payload: {}
      }
    })

    expect(callback).toHaveBeenCalledWith(expect.objectContaining({ task_id: 'demo' }))

    unsubscribe()
    bus.publish({
      workspace_key: 'abc123def456',
      task_id: 'demo',
      event: {
        seq: 2,
        type: 'task.updated',
        ts: '2026-05-26T00:00:01.000Z',
        payload: {}
      }
    })

    expect(callback).toHaveBeenCalledTimes(1)
  })

  it('isolates subscriber errors so destroyed-window throws do not abort publish or other subscribers', () => {
    const bus = new BuddyEventBus()
    const failingSubscriber = vi.fn(() => {
      throw new TypeError('Object has been destroyed')
    })
    const healthySubscriber = vi.fn()

    bus.subscribe(failingSubscriber)
    bus.subscribe(healthySubscriber)

    const envelope = {
      workspace_key: 'abc123def456',
      task_id: 'demo',
      event: {
        seq: 1,
        type: 'actor.stdout',
        ts: '2026-12-07T00:00:00.000Z',
        payload: { text: 'hello' }
      }
    }

    expect(() => bus.publish(envelope)).not.toThrow()
    expect(failingSubscriber).toHaveBeenCalledTimes(1)
    expect(healthySubscriber).toHaveBeenCalledWith(envelope)
  })

  it('publishToWindow skips destroyed windows/webContents and catches send errors', () => {
    const bus = new BuddyEventBus()
    const envelope = {
      workspace_key: 'abc123def456',
      task_id: 'demo',
      event: {
        seq: 1,
        type: 'actor.stdout',
        ts: '2026-12-07T00:00:00.000Z',
        payload: {}
      }
    }

    const destroyedWindow = {
      isDestroyed: () => true,
      webContents: { isDestroyed: () => false, send: vi.fn() }
    }
    bus.publishToWindow(destroyedWindow as never, envelope)
    expect(destroyedWindow.webContents.send).not.toHaveBeenCalled()

    const destroyedContentsWindow = {
      isDestroyed: () => false,
      webContents: { isDestroyed: () => true, send: vi.fn() }
    }
    bus.publishToWindow(destroyedContentsWindow as never, envelope)
    expect(destroyedContentsWindow.webContents.send).not.toHaveBeenCalled()

    const throwingWindow = {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        send: vi.fn(() => {
          throw new TypeError('Object has been destroyed')
        })
      }
    }
    expect(() => bus.publishToWindow(throwingWindow as never, envelope)).not.toThrow()
    expect(throwingWindow.webContents.send).toHaveBeenCalledWith('buddy:event', envelope)
  })
})

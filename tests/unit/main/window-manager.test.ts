import { beforeEach, describe, expect, it, vi } from 'vitest'

type Handler = (...args: unknown[]) => void

interface MockBrowserWindowInstance {
  handlers: Map<string, Handler[]>
  destroyed: boolean
  webContentsDestroyed: boolean
  show: ReturnType<typeof vi.fn>
  loadURL: ReturnType<typeof vi.fn>
  loadFile: ReturnType<typeof vi.fn>
  isDestroyed: () => boolean
  on: (event: string, cb: Handler) => void
  emit: (event: string, ...args: unknown[]) => void
  webContents: {
    isDestroyed: () => boolean
    send: ReturnType<typeof vi.fn>
    setWindowOpenHandler: ReturnType<typeof vi.fn>
    on: ReturnType<typeof vi.fn>
  }
}

const createdWindows: MockBrowserWindowInstance[] = []

vi.mock('electron', () => {
  class MockBrowserWindow implements MockBrowserWindowInstance {
    handlers = new Map<string, Handler[]>()
    destroyed = false
    webContentsDestroyed = false
    show = vi.fn()
    loadURL = vi.fn()
    loadFile = vi.fn()
    webContents = {
      isDestroyed: () => this.webContentsDestroyed,
      send: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      on: vi.fn()
    }

    constructor() {
      createdWindows.push(this)
    }

    isDestroyed(): boolean {
      return this.destroyed
    }

    on(event: string, cb: Handler): void {
      const list = this.handlers.get(event) ?? []
      list.push(cb)
      this.handlers.set(event, list)
    }

    emit(event: string, ...args: unknown[]): void {
      for (const cb of this.handlers.get(event) ?? []) {
        cb(...args)
      }
    }
  }

  return {
    BrowserWindow: MockBrowserWindow,
    shell: { openExternal: vi.fn() }
  }
})

vi.mock('@electron-toolkit/utils', () => ({
  is: { dev: false }
}))

import { WindowManager } from '../../../src/main/window-manager'

describe('WindowManager', () => {
  beforeEach(() => {
    createdWindows.length = 0
  })

  it('clears mainWindow on closed and returns null when destroyed', () => {
    const manager = new WindowManager()
    expect(manager.getMainWindow()).toBeNull()

    const win = manager.createWindow() as unknown as MockBrowserWindowInstance
    expect(manager.getMainWindow()).toBe(win)

    win.destroyed = true
    expect(manager.getMainWindow()).toBeNull()

    win.destroyed = false
    expect(manager.getMainWindow()).toBe(win)

    win.emit('closed')
    expect(manager.getMainWindow()).toBeNull()
  })

  it('does not clear a newer mainWindow when an older window emits closed', () => {
    const manager = new WindowManager()
    const first = manager.createWindow() as unknown as MockBrowserWindowInstance
    const second = manager.createWindow() as unknown as MockBrowserWindowInstance

    first.emit('closed')
    expect(manager.getMainWindow()).toBe(second)
  })

  it('skips full-screen IPC send when window or webContents is destroyed', () => {
    const manager = new WindowManager()
    const win = manager.createWindow() as unknown as MockBrowserWindowInstance

    win.webContentsDestroyed = true
    win.emit('enter-full-screen')
    expect(win.webContents.send).not.toHaveBeenCalled()

    win.webContentsDestroyed = false
    win.destroyed = true
    win.emit('leave-full-screen')
    expect(win.webContents.send).not.toHaveBeenCalled()

    win.destroyed = false
    win.emit('enter-full-screen')
    expect(win.webContents.send).toHaveBeenCalledWith('window:fullScreenChange', true)
  })
})

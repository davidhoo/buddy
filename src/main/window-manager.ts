import { BrowserWindow, shell } from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'

export class WindowManager {
  private mainWindow: BrowserWindow | null = null

  createWindow(): BrowserWindow {
    const win = new BrowserWindow({
      width: 1400,
      height: 900,
      minWidth: 1000,
      minHeight: 600,
      show: false,
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 16, y: 19 },
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        sandbox: false
      }
    })
    this.mainWindow = win

    win.on('closed', () => {
      if (this.mainWindow === win) {
        this.mainWindow = null
      }
    })

    win.on('ready-to-show', () => {
      if (!win.isDestroyed()) {
        win.show()
      }
    })

    win.webContents.setWindowOpenHandler((details) => {
      shell.openExternal(details.url)
      return { action: 'deny' }
    })

    // Intercept in-app navigation (e.g. <a> tag clicks) and open in system browser
    win.webContents.on('will-navigate', (event, url) => {
      const isLocal = url.startsWith('file://') ||
        (is.dev && url.startsWith(process.env['ELECTRON_RENDERER_URL'] ?? ''))
      if (!isLocal) {
        event.preventDefault()
        shell.openExternal(url)
      }
    })

    if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
      win.loadURL(process.env['ELECTRON_RENDERER_URL'])
    } else {
      win.loadFile(join(__dirname, '../renderer/index.html'))
    }

    win.on('enter-full-screen', () => {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('window:fullScreenChange', true)
      }
    })

    win.on('leave-full-screen', () => {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('window:fullScreenChange', false)
      }
    })

    return win
  }

  getMainWindow(): BrowserWindow | null {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      return null
    }
    return this.mainWindow
  }
}

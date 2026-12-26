import { contextBridge, ipcRenderer } from 'electron'
import { createBuddyPreloadApi } from './buddy-api'

const api = {
  selectDirectory: (defaultPath?: string): Promise<string | null> =>
    ipcRenderer.invoke('dialog:selectDirectory', defaultPath),
  selectFiles: (): Promise<Array<{ path: string; size: number }>> => ipcRenderer.invoke('dialog:selectFiles'),
  openInFinder: (path: string): Promise<void> =>
    ipcRenderer.invoke('shell:openInFinder', path),
  // Opens a file with its OS default application (a directory opens in Finder).
  openPath: (path: string): Promise<void> =>
    ipcRenderer.invoke('shell:openPath', path),
  openExternal: (url: string): Promise<void> =>
    ipcRenderer.invoke('shell:openExternal', url),
  onFullScreenChange: (callback: (isFullScreen: boolean) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, isFullScreen: boolean) => callback(isFullScreen)
    ipcRenderer.on('window:fullScreenChange', handler)
    return () => { ipcRenderer.removeListener('window:fullScreenChange', handler) }
  },
  onMenuAction: (callback: (action: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, action: string) => callback(action)
    ipcRenderer.on('menu:action', handler)
    return () => { ipcRenderer.removeListener('menu:action', handler) }
  },
  isFullScreen: (): Promise<boolean> =>
    ipcRenderer.invoke('window:isFullScreen'),
  updateMenuLanguage: (lang: string): void => {
    ipcRenderer.send('menu:updateLanguage', lang)
  },
  readClipboardFilePaths: (): Promise<Array<{ path: string; size: number }>> =>
    ipcRenderer.invoke('clipboard:readFilePaths'),
  saveAttachmentBuffer: (taskId: string, workspaceKey: string, name: string, bufferBase64: string): Promise<string> =>
    ipcRenderer.invoke('attachment:saveBuffer', taskId, workspaceKey, name, bufferBase64),
  readFileAsDataURL: (filePath: string, mimeType: string): Promise<string> =>
    ipcRenderer.invoke('attachment:readFileAsDataURL', filePath, mimeType),
  checkForUpdates: (): Promise<{ error?: string } | void> => {
    return ipcRenderer.invoke('updater:check')
  },
  downloadUpdate: (): Promise<{ error?: string } | void> => {
    return ipcRenderer.invoke('updater:download')
  },
  installUpdate: (): Promise<{ error?: string } | void> => {
    return ipcRenderer.invoke('updater:install')
  },
  onUpdaterEvent: (callback: (event: unknown) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload)
    ipcRenderer.on('updater:event', handler)
    return () => { ipcRenderer.removeListener('updater:event', handler) }
  },
  getCliInstallStatus: (): Promise<import('../shared/types').CliInstallStatus> =>
    ipcRenderer.invoke('cli:getStatus'),
  installCli: (): Promise<import('../shared/types').CliInstallStatus> =>
    ipcRenderer.invoke('cli:install'),
  uninstallCli: (): Promise<import('../shared/types').CliInstallStatus> =>
    ipcRenderer.invoke('cli:uninstall')
}

const buddy = createBuddyPreloadApi(ipcRenderer)

contextBridge.exposeInMainWorld('api', api)
contextBridge.exposeInMainWorld('buddy', buddy)

export type Api = typeof api
export type BuddyApi = typeof buddy

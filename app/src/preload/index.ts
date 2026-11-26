import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { NextExamApi } from './index.d'

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_: IpcRendererEvent, payload: T): void => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.off(channel, listener)
}

const api: NextExamApi = {
  startIde: () => ipcRenderer.invoke('ide:start'),
  stopIde: () => ipcRenderer.invoke('ide:stop'),
  snapshotNow: () => ipcRenderer.invoke('workspace:snapshot'),
  latestSnapshot: () => ipcRenderer.invoke('workspace:latest'),
  integrityAlerts: () => ipcRenderer.invoke('integrity:list'),
  onIntegrityAlert: (cb) => subscribe('integrity:alert', cb),
  onSnapshot: (cb) => subscribe('workspace:snapshot', cb)
}

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('api', api)
} else {
  // @ts-ignore (define in dts)
  window.api = api
}

import { contextBridge, ipcRenderer } from 'electron'
import type { NextExamApi } from './index.d'

const api: NextExamApi = {
  /** Connects to the sandbox container and returns the tunnel URL for the IDE. */
  startIde: (): Promise<{ url: string; containerName: string }> => ipcRenderer.invoke('ide:start'),
  stopIde: (): Promise<void> => ipcRenderer.invoke('ide:stop')
}

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('api', api)
} else {
  // @ts-ignore (define in dts)
  window.api = api
}

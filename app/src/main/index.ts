import { app, BrowserWindow, ipcMain, session, type WebContents } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { SandboxTunnel, createDockerClient, TOKEN_COOKIE, type IdeSession } from './sandbox'

/** Session partition used exclusively by the IDE webview (in-memory). */
export const IDE_PARTITION = 'nextexam-ide'
const CONTAINER_NAME = process.env.NEXTEXAM_CONTAINER ?? 'nextexam-java-demo'

const tunnel = new SandboxTunnel(createDockerClient(), CONTAINER_NAME)

function isIdeUrl(url: string): boolean {
  const origin = tunnel.current?.origin
  if (!origin) return false
  try {
    return new URL(url).origin === origin
  } catch {
    return false
  }
}

async function startIde(): Promise<{ url: string; containerName: string }> {
  const s: IdeSession = await tunnel.start()
  // The tunnel only accepts connections carrying this cookie.
  await session.fromPartition(IDE_PARTITION).cookies.set({
    url: s.origin,
    name: TOKEN_COOKIE,
    value: s.token,
    httpOnly: true,
    sameSite: 'strict'
  })
  return { url: s.url, containerName: s.containerName }
}

/** Lockdown for the IDE webview: no navigation away, no popups, no DevTools. */
function lockDownWebview(contents: WebContents): void {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))

  const blockForeign = (event: Electron.Event, url: string): void => {
    if (!isIdeUrl(url)) {
      console.warn('[lockdown] blocked navigation to', url)
      event.preventDefault()
    }
  }
  contents.on('will-navigate', blockForeign)
  contents.on('will-redirect', blockForeign)

  if (!is.dev) {
    contents.on('devtools-opened', () => contents.closeDevTools())
  }
}

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    show: false,
    autoHideMenuBar: true,
    title: 'Next-Exam – Programming Mode Demo',
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      webviewTag: true
    }
  })

  mainWindow.on('ready-to-show', () => mainWindow.show())
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

  // Only allow <webview>s that point at the tunnel and use the IDE partition.
  mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.nodeIntegrationInSubFrames = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true

    if (!isIdeUrl(params.src) || params.partition !== IDE_PARTITION) {
      console.warn('[lockdown] blocked webview', params.src, params.partition)
      event.preventDefault()
    }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  electronApp.setAppUserModelId('at.bildungsportal.nextexam.programming-demo')

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  app.on('web-contents-created', (_, contents) => {
    if (contents.getType() === 'webview') lockDownWebview(contents)
  })

  ipcMain.handle('ide:start', () => startIde())
  ipcMain.handle('ide:stop', () => tunnel.stop())

  createWindow()

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  void tunnel.stop()
})

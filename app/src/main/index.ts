import { app, BrowserWindow, ipcMain, session, type WebContents } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { readFileSync } from 'fs'
import {
  SandboxTunnel,
  createDockerClient,
  inspectSandbox,
  TOKEN_COOKIE,
  type IdeSession
} from './sandbox'
import { IntegrityWatchdog, type IntegrityAlert } from './watchdog'
import { WorkspaceVault, type SnapshotInfo } from './workspace'

/** Session partition used exclusively by the IDE webview (in-memory). */
export const IDE_PARTITION = 'nextexam-ide'
const CONTAINER_NAME = process.env.NEXTEXAM_CONTAINER ?? 'nextexam-java-demo'
const SNAPSHOT_INTERVAL_MS = Number(process.env.NEXTEXAM_SNAPSHOT_INTERVAL_MS ?? 30_000)

const docker = createDockerClient()
const watchdog = new IntegrityWatchdog(docker)
const tunnel = new SandboxTunnel(docker, CONTAINER_NAME, watchdog.exec)
let vault: WorkspaceVault
let snapshotTimer: NodeJS.Timeout | undefined
let starting: Promise<IdeStartResult> | undefined

interface IdeStartResult {
  url: string
  containerName: string
  workspace: 'snapshot' | 'seed'
  recoverableByTeacher: boolean
}

function broadcast(channel: string, payload: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send(channel, payload)
}

function createVault(): WorkspaceVault {
  const pubKeyPath = process.env.NEXTEXAM_TEACHER_PUBKEY
  const v = new WorkspaceVault(docker, watchdog.exec, {
    snapshotDir: process.env.NEXTEXAM_SNAPSHOT_DIR ?? join(app.getPath('userData'), 'snapshots'),
    // Demo: the assignment is ../code. In Next-Exam it comes from the teacher.
    seedDir: process.env.NEXTEXAM_SEED_DIR ?? join(app.getAppPath(), '..', 'code'),
    teacherPublicKeyPem: pubKeyPath ? readFileSync(pubKeyPath, 'utf8') : undefined
  })
  if (!v.recoverableByTeacher) {
    console.warn(
      '[vault] NEXTEXAM_TEACHER_PUBKEY not set – snapshots can only be decrypted by this app run'
    )
  }
  v.on('snapshot', (info: SnapshotInfo) => broadcast('workspace:snapshot', info))
  v.on('tamper', (detail: string) => {
    const alert: IntegrityAlert = {
      severity: 'critical',
      action: 'tamper',
      detail,
      time: Date.now()
    }
    watchdog.alerts.push(alert)
    broadcast('integrity:alert', alert)
  })
  return v
}

function isIdeUrl(url: string): boolean {
  const origin = tunnel.current?.origin
  if (!origin) return false
  try {
    return new URL(url).origin === origin
  } catch {
    return false
  }
}

function startIde(): Promise<IdeStartResult> {
  starting ??= doStartIde().finally(() => (starting = undefined))
  return starting
}

let lastStart: IdeStartResult | undefined

async function doStartIde(): Promise<IdeStartResult> {
  // Idempotent: a renderer reload must not restart the container.
  if (tunnel.current && lastStart) return lastStart

  const { container, info } = await inspectSandbox(docker, CONTAINER_NAME)

  // 1) Watch Docker events *before* touching the container.
  await watchdog.watch(info.Id)

  // 2) Fresh container: empties the tmpfs workspace and kills any process
  //    someone may have planted with `docker exec` before the app started.
  await watchdog.selfOperation(() =>
    info.State?.Running ? container.restart({ t: 2 }) : container.start()
  )

  // 3) Fill /workspace (RAM) – newest authentic snapshot, else the assignment.
  const workspace = await vault.load(container)

  // 4) Tunnel to code-server.
  const s: IdeSession = await tunnel.start(container)
  // The tunnel only accepts connections carrying this cookie.
  await session.fromPartition(IDE_PARTITION).cookies.set({
    url: s.origin,
    name: TOKEN_COOKIE,
    value: s.token,
    httpOnly: true,
    sameSite: 'strict'
  })

  clearInterval(snapshotTimer)
  snapshotTimer = setInterval(() => {
    vault.snapshot(container).catch((err) => console.error('[vault] snapshot failed:', err))
  }, SNAPSHOT_INTERVAL_MS)

  lastStart = {
    url: s.url,
    containerName: s.containerName,
    workspace,
    recoverableByTeacher: vault.recoverableByTeacher
  }
  return lastStart
}

/** Final encrypted snapshot, then close the tunnel. */
async function stopIde(): Promise<void> {
  await starting?.catch(() => undefined)
  clearInterval(snapshotTimer)
  snapshotTimer = undefined
  if (tunnel.current) {
    await vault
      .snapshot(docker.getContainer(CONTAINER_NAME))
      .catch((err) => console.error('[vault] final snapshot failed:', err))
  }
  lastStart = undefined
  await tunnel.stop()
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

  vault = createVault()
  watchdog.on('alert', (alert: IntegrityAlert) => broadcast('integrity:alert', alert))

  ipcMain.handle('ide:start', () => startIde())
  ipcMain.handle('ide:stop', () => stopIde())
  ipcMain.handle('integrity:list', () => watchdog.alerts)
  ipcMain.handle('workspace:snapshot', async () => {
    if (!tunnel.current) return null
    return (await vault.snapshot(docker.getContainer(CONTAINER_NAME))) ?? null
  })
  ipcMain.handle('workspace:latest', () => vault.latest ?? null)

  createWindow()

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// Ctrl+C in `npm run dev` etc. → same path as a normal quit (final snapshot).
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => app.quit())

let quitting = false
app.on('before-quit', (event) => {
  if (quitting) return
  event.preventDefault()
  quitting = true
  void (async () => {
    await stopIde()
    // Stop the container so the plaintext workspace (RAM) is gone and cannot
    // be read via `docker exec` once nobody is watching anymore.
    watchdog.stop()
    await docker
      .getContainer(CONTAINER_NAME)
      .stop({ t: 2 })
      .catch(() => undefined)
    app.quit()
  })()
})

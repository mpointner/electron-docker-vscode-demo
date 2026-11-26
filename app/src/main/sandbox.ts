/**
 * SandboxTunnel – connects the Electron app to code-server running in a
 * network-less Docker container.
 *
 *   webview ──HTTP/WS──▶ 127.0.0.1:<random>  (this module, token-gated)
 *                              │  one `docker exec` per TCP connection
 *                              ▼
 *            socat - UNIX-CONNECT:/run/code-server/code-server.sock
 *                              ▼
 *                         code-server
 *
 * The container has no network interface (`network_mode: none`), so nothing is
 * published. Every TCP connection accepted here is bridged over the stdio of a
 * fresh `docker exec … socat` process via the Docker Engine API (dockerode).
 */
import Docker from 'dockerode'
import net from 'node:net'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { PassThrough, type Duplex } from 'node:stream'
import type { ExecFn } from './watchdog'

export const TOKEN_COOKIE = 'nextexam_tkn'
const SOCKET_PATH = '/run/code-server/code-server.sock'
export const WORKSPACE_PATH = '/workspace'
const MAX_HEADER_BYTES = 64 * 1024

export interface IdeSession {
  url: string
  origin: string
  token: string
  containerName: string
}

export function createDockerClient(): Docker {
  // docker-modem understands DOCKER_HOST (tcp://, npipe://, unix://) itself.
  if (process.env.DOCKER_HOST) return new Docker()
  if (process.platform === 'win32') return new Docker({ socketPath: '//./pipe/docker_engine' })
  return new Docker({ socketPath: '/var/run/docker.sock' })
}

/**
 * Connects to the sandbox container and refuses to use it unless it is
 * isolated: no network and no host path mounted (the workspace must be a
 * tmpfs, so student files never exist on the host file system).
 */
export async function inspectSandbox(
  docker: Docker,
  containerName: string
): Promise<{ container: Docker.Container; info: Docker.ContainerInspectInfo }> {
  await docker.ping().catch((err) => {
    throw new Error(`Docker Engine not reachable – is Docker running? (${errMsg(err)})`)
  })

  const container = docker.getContainer(containerName)
  const info = await container.inspect().catch(() => {
    throw new Error(
      `Container "${containerName}" not found. ` +
        'Run "docker compose up -d java" in the demo folder first.'
    )
  })

  if (info.HostConfig?.NetworkMode !== 'none') {
    throw new Error(
      `Refusing to connect: container "${containerName}" has network mode ` +
        `"${info.HostConfig?.NetworkMode}" (expected "none").`
    )
  }
  const hostMounts = (info.Mounts ?? []).filter((m) =>
    ['bind', 'volume', 'npipe'].includes((m as { Type?: string }).Type ?? 'bind')
  )
  if (hostMounts.length > 0) {
    throw new Error(
      `Refusing to connect: container "${containerName}" mounts host storage at ` +
        `${hostMounts.map((m) => m.Destination).join(', ')}. ` +
        'Recreate it with "docker compose up -d --force-recreate java".'
    )
  }
  const tmpfs = (info.HostConfig as { Tmpfs?: Record<string, string> }).Tmpfs ?? {}
  if (!(WORKSPACE_PATH in tmpfs)) {
    throw new Error(
      `Refusing to connect: ${WORKSPACE_PATH} in "${containerName}" is not a tmpfs. ` +
        'Recreate it with "docker compose up -d --force-recreate java".'
    )
  }
  return { container, info }
}

export class SandboxTunnel {
  private server?: net.Server
  private readonly sockets = new Set<net.Socket>()
  private session?: IdeSession

  constructor(
    private readonly docker: Docker,
    private readonly containerName: string,
    /** All execs go through the watchdog so they count as "own" execs. */
    private readonly exec: ExecFn
  ) {}

  get current(): IdeSession | undefined {
    return this.session
  }

  async start(container: Docker.Container): Promise<IdeSession> {
    if (this.session) return this.session

    await this.waitForSocket(container)

    const token = randomBytes(32).toString('hex')
    const server = net.createServer((socket) => this.handleConnection(socket, container, token))
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    this.server = server

    const { port } = server.address() as net.AddressInfo
    const origin = `http://127.0.0.1:${port}`
    this.session = { url: `${origin}/`, origin, token, containerName: this.containerName }
    return this.session
  }

  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy()
    this.sockets.clear()
    await new Promise<void>((resolve) =>
      this.server ? this.server.close(() => resolve()) : resolve()
    )
    this.server = undefined
    this.session = undefined
  }

  /** Waits until code-server has created its Unix socket inside the container. */
  private async waitForSocket(container: Docker.Container, timeoutMs = 60_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if ((await this.execExitCode(container, ['test', '-S', SOCKET_PATH])) === 0) return
      await new Promise((r) => setTimeout(r, 500))
    }
    throw new Error(`code-server socket ${SOCKET_PATH} did not appear within ${timeoutMs / 1000}s`)
  }

  private async execExitCode(container: Docker.Container, cmd: string[]): Promise<number> {
    const exec = await this.exec(container, { Cmd: cmd, AttachStdout: true, AttachStderr: true })
    const stream = await exec.start({})
    await new Promise<void>((resolve) => {
      stream.on('end', resolve)
      stream.on('close', resolve)
      stream.on('error', () => resolve())
      stream.resume()
    })
    const { ExitCode } = await exec.inspect()
    return ExitCode ?? -1
  }

  private handleConnection(socket: net.Socket, container: Docker.Container, token: string): void {
    this.sockets.add(socket)
    socket.on('close', () => this.sockets.delete(socket))
    socket.on('error', () => socket.destroy())

    // 1) Read the first HTTP request head and check the session token cookie.
    //    Only then is the connection bridged into the container.
    let head = Buffer.alloc(0)
    const onData = (chunk: Buffer): void => {
      head = Buffer.concat([head, chunk])
      if (head.indexOf('\r\n\r\n') === -1) {
        if (head.length > MAX_HEADER_BYTES) socket.destroy()
        return
      }
      socket.off('data', onData)
      socket.pause()

      if (!hasValidToken(head, token)) {
        socket.end(
          'HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nContent-Length: 9\r\n' +
            'Connection: close\r\n\r\nForbidden'
        )
        return
      }
      this.bridge(socket, container, head).catch((err) => {
        console.error('[tunnel] exec failed:', errMsg(err))
        socket.destroy()
      })
    }
    socket.on('data', onData)
  }

  /** 2) Pipe the TCP connection through `docker exec … socat` to the Unix socket. */
  private async bridge(
    socket: net.Socket,
    container: Docker.Container,
    head: Buffer
  ): Promise<void> {
    const exec = await this.exec(container, {
      Cmd: ['socat', '-', `UNIX-CONNECT:${SOCKET_PATH}`],
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
      Tty: false // no TTY → binary-safe, but stdout/stderr are multiplexed
    })
    const stream = (await exec.start({ hijack: true, stdin: true })) as Duplex
    if (socket.destroyed) {
      stream.destroy()
      return
    }

    const stdout = new PassThrough()
    const stderr = new PassThrough()
    this.docker.modem.demuxStream(stream, stdout, stderr)
    stderr.on('data', (d: Buffer) => console.warn('[tunnel] socat:', d.toString().trim()))

    stdout.pipe(socket)
    stream.on('end', () => stdout.end())
    stream.on('close', () => stdout.end())
    stream.on('error', () => socket.destroy())

    stream.write(head)
    socket.pipe(stream)
    socket.on('close', () => stream.destroy())
  }
}

function hasValidToken(head: Buffer, token: string): boolean {
  const cookieLine = head
    .toString('latin1')
    .split('\r\n')
    .find((l) => l.toLowerCase().startsWith('cookie:'))
  if (!cookieLine) return false
  const expected = Buffer.from(token)
  return cookieLine
    .slice('cookie:'.length)
    .split(';')
    .map((c) => c.trim())
    .filter((c) => c.startsWith(`${TOKEN_COOKIE}=`))
    .some((c) => {
      const value = Buffer.from(c.slice(TOKEN_COOKIE.length + 1))
      return value.length === expected.length && timingSafeEqual(value, expected)
    })
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

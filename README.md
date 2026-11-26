# Next-Exam – Programming Mode Demo (Phase 1 PoC)

Demo for [`next-exam-programming-mode-plan.md`](next-exam-programming-mode-plan.md):
the real VS Code workbench (**code-server**) runs in a **network-less Docker
container**. An Electron + Vue app shows it in a `<webview>`. Student code lives
**only in the container's RAM** (tmpfs `/workspace`) and runs only there. No host path is
mounted: the app pushes the assignment (`./code`) in and stores **AES-256-GCM encrypted
snapshots** on the host. A Docker-event watchdog flags every `docker exec` or `docker cp` the app
didn't make itself.

```
Electron (app/)
 ├─ CodeEditor.vue  <webview src="http://127.0.0.1:<random>/">   (partition "nextexam-ide")
 └─ main/sandbox.ts  TCP 127.0.0.1:<random>  ── token cookie check ──┐
                                                                     │ dockerode: one `docker exec` per connection
Container nextexam-java-demo  (network_mode: none, read-only, cap_drop ALL)
 ├─ socat - UNIX-CONNECT:/run/code-server/code-server.sock  ◀────────┘
 ├─ code-server --socket … --auth none   (AI/telemetry/marketplace off)
 ├─ JDK 21 (Temurin) · Gradle · redhat.java · vscjava.vscode-java-debug
 └─ /workspace  (tmpfs, RAM only – no host mount)
        ▲ tar -x  (seed ./code or latest snapshot)      │ tar -c every 30 s + on quit
        └──────────── main/workspace.ts ◀───────────────┘ → AES-256-GCM *.nxsnap on host
                      main/watchdog.ts: docker events → foreign exec/cp/attach = alert
```

## Layout

| Path | Content |
|---|---|
| `docker/base/` | `nextexam/base:dev`: code-server 4.146.0, socat, `student` user (uid 1000), entrypoint, lockdown settings (`settings.d/00-base.json`) |
| `docker/java/` | `nextexam/java:21-dev`: base + Temurin JDK 21, Gradle 9.9.2, Red Hat Java 1.58.0, Java Debugger 0.60.0 (from Open VSX), Java settings |
| `compose.yaml` | Builds both images and defines the hardened `java` sandbox service |
| `code/` | The assignment (seed). Copied into the RAM workspace at session start and never written back |
| `app/` | Electron (electron-vite, Vue 3, TypeScript) |

## Run

Prerequisites: Docker Desktop (or Docker Engine), Node.js 20+.

```bash
# 1. build the images (network is only needed here)
docker compose build

# 2. start the sandbox – no ports, no network
docker compose up -d java

# 3. start the Electron app
cd app
npm install
npm run dev
```

The app finds the container `nextexam-java-demo` (override with `NEXTEXAM_CONTAINER`),
waits for the code-server socket, opens the tunnel and loads VS Code.
Open `Main.java` and click **Run** above `main`, or press F5. The program prints
`Network blocked as expected`.

Stop: close the app. It takes a final encrypted snapshot and stops the container, so the
plaintext workspace in RAM is gone. Then run `docker compose down`.

> After upgrading from the bind-mount version, recreate the container once:
> `docker compose up -d --force-recreate java`. The app refuses containers that mount
> host storage or whose `/workspace` is not a tmpfs.

### Encrypted workspace & integrity watchdog

| Env var | Default | Meaning |
|---|---|---|
| `NEXTEXAM_SEED_DIR` | `../code` | Assignment pushed into an empty workspace |
| `NEXTEXAM_SNAPSHOT_DIR` | `%APPDATA%/next-exam-programming-mode-demo/snapshots` | Where `*.nxsnap` files go (one folder per session, last 10 kept) |
| `NEXTEXAM_SNAPSHOT_INTERVAL_MS` | `30000` | Snapshot interval (unchanged workspace → no new file) |
| `NEXTEXAM_TEACHER_PUBKEY` | – | RSA public key (PEM). The session key is additionally wrapped with it, so the teacher can decrypt submissions |

```bash
node app/scripts/snapshot-tool.mjs keygen ./teacher-keys        # once, on the teacher machine
NEXTEXAM_TEACHER_PUBKEY=./teacher-keys/teacher-public.pem npm run dev
node app/scripts/snapshot-tool.mjs decrypt <file.nxsnap> ./teacher-keys/teacher-private.pem out.tar
```

- **Key**: 256 bits from `crypto.randomBytes`, generated per app run. It lives only in the
  main process's memory and never enters the container or touches the disk in plain text.
- **Format**: `"NXSNAP1
" | u32 len | header JSON | ciphertext | GCM tag`. The header
  (session ID, sequence number, IV, wrapped key) is authenticated as GCM AAD. A modified,
  truncated, swapped or replayed snapshot is rejected on restore and raises an alert. The
  app then falls back to the previous authentic snapshot, or to the assignment.
- **Restore**: on *Reconnect* the app takes a snapshot, restarts the container (empty
  tmpfs, kills anything planted earlier) and restores the latest snapshot.
- **Watchdog** (`app/src/main/watchdog.ts`): subscribes to `docker events` for the
  container *before* touching it. All of the app's own execs (tunnel, `tar`, socket probe)
  go through `watchdog.exec()`, which records their IDs. Alerts:
  - critical: `exec_create` with an unknown ID, `docker cp` in either direction
    (`archive-path` / `extract-to-dir`), `attach`, `export`, `commit`
  - warning: `top`, any stop/kill/restart/pause/update the app didn't start itself, or
    the event stream dropping (it reconnects and replays from the last event)

  Alerts appear as a red banner in the app. In Next-Exam they would go to the teacher.
  `healthcheck` is disabled in compose, because healthcheck execs would look foreign.
  `logging: none` removes the `docker logs` side channel.

## What the demo covers

**Sandbox** (`compose.yaml`): `network_mode: none`, `read_only: true`, tmpfs for
`/tmp`, `/home/student` and `/run/code-server`, `user: 1000:1000`, `cap_drop: ALL`,
`no-new-privileges`, `pids_limit: 256`, `mem_limit: 2g`, `cpus: 2`. `/workspace` is a
tmpfs too, so **no host path is mounted at all**. The Docker socket is never mounted.

**Tunnel** (`app/src/main/sandbox.ts`): binds only to `127.0.0.1` on a random port.
It uses a random 256-bit token per session, sent as an HttpOnly cookie that main sets
in the webview's partition. Connections without the token get `403`. The app refuses
any container whose network mode is not `none`.

**VS Code lockdown** (basic): machine settings disable chat/AI, telemetry, update
checks, workspace trust, experiments, settings sync and port forwarding.
`extensions.allowed` contains only the bundled extensions. code-server runs with
`--disable-telemetry --disable-update-check --disable-workspace-trust --disable-proxy`.
Extensions are preinstalled in a read-only dir, and with no network the marketplace
can't be reached.

**Electron lockdown** (`app/src/main/index.ts`): `will-attach-webview` checks the src
origin and partition and removes preload and Node integration. The webview can't
navigate or redirect off the tunnel origin. `window.open` and popups are denied.
DevTools are closed in production builds.

## Known limitations (later phases of the plan)

- `chat.disableAIFeatures` might not hide every chat UI element (see openvscode-server
  #643). A custom `product.json` and chat patch belong to Phase 2.
- Workspace settings (`/workspace/.vscode/settings.json`) can override Machine
  settings. A patched build or policy is needed for settings students can't change.
- The `docker exec` per TCP connection adds about 50–100 ms per new connection.
  Keep-alive connections and WebSockets are reused, so it's fine for a PoC.
- The container is managed by compose and not created per exam session by the app.
  Orphan cleanup and preflight checks aren't implemented.
- The snapshot key is per app run. Without `NEXTEXAM_TEACHER_PUBKEY`, snapshots from a
  crashed run can't be recovered. In Next-Exam the key should come from, or be escrowed
  with, the teacher instance.
- The watchdog **detects**; it doesn't prevent. Students are in `docker-users`, so they
  can reach the Docker API. Also, with Docker Desktop/WSL2 a root shell in the VM
  (`wsl -d docker-desktop`) could `nsenter` the container without any Docker event.
  Next-Exam's process/kiosk controls must cover `wsl.exe` and docker CLI usage. Docker
  Desktop *Enhanced Container Isolation* (Business tier) closes the VM path.
- A host program can still read the screen. This design removes the file-system channel
  for AI tools; it doesn't replace screen and process monitoring.
- Gradle runs **offline**. Plain `java` or `application` builds work. Builds that need
  dependencies from Maven Central would need them baked into the image.

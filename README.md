# Next-Exam – Programming Mode Demo (Phase 1 PoC)

Demo for [`next-exam-programming-mode-plan.md`](next-exam-programming-mode-plan.md):
the real VS Code workbench (**code-server**) runs in a **network-less Docker
container**. An Electron + Vue app shows it in a `<webview>`. Student code lives
in `./code`, which is bind-mounted to `/workspace`, and runs **only inside the container**.

```
Electron (app/)
 ├─ CodeEditor.vue  <webview src="http://127.0.0.1:<random>/">   (partition "nextexam-ide")
 └─ main/sandbox.ts  TCP 127.0.0.1:<random>  ── token cookie check ──┐
                                                                     │ dockerode: one `docker exec` per connection
Container nextexam-java-demo  (network_mode: none, read-only, cap_drop ALL)
 ├─ socat - UNIX-CONNECT:/run/code-server/code-server.sock  ◀────────┘
 ├─ code-server --socket … --auth none   (AI/telemetry/marketplace off)
 ├─ JDK 21 (Temurin) · Gradle · redhat.java · vscjava.vscode-java-debug
 └─ /workspace  ⇄  ./code   (the only host path)
```

## Layout

| Path | Content |
|---|---|
| `docker/base/` | `nextexam/base:dev`: code-server 4.146.0, socat, `student` user (uid 1000), entrypoint, lockdown settings (`settings.d/00-base.json`) |
| `docker/java/` | `nextexam/java:21-dev`: base + Temurin JDK 21, Gradle 9.9.2, Red Hat Java 1.58.0, Java Debugger 0.60.0 (from Open VSX), Java settings |
| `compose.yaml` | Builds both images and defines the hardened `java` sandbox service |
| `code/` | Bind-mounted workspace (`/workspace` in the container). Contains a sample `Main.java` |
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

Stop: close the app, then `docker compose down`.

## What the demo covers

**Sandbox** (`compose.yaml`): `network_mode: none`, `read_only: true`, tmpfs for
`/tmp`, `/home/student` and `/run/code-server`, `user: 1000:1000`, `cap_drop: ALL`,
`no-new-privileges`, `pids_limit: 256`, `mem_limit: 2g`, `cpus: 2`. The only host
path is `./code`. The Docker socket is never mounted.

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
- Host-side symlink/hard-link guards (plan §7) aren't implemented, because the demo
  has no autosave or backup.
- Gradle runs **offline**. Plain `java` or `application` builds work. Builds that need
  dependencies from Maven Central would need them baked into the image.

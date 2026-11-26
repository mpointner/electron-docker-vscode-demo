<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import CodeEditor from './components/CodeEditor.vue'
import type { IntegrityAlert, SnapshotInfo } from '../../preload/index.d'

type Status = 'connecting' | 'ready' | 'error'

const status = ref<Status>('connecting')
const message = ref('Connecting to sandbox…')
const ideUrl = ref<string>()
const container = ref<string>()
const editor = ref<InstanceType<typeof CodeEditor>>()
const alerts = ref<IntegrityAlert[]>([])
const snapshot = ref<SnapshotInfo | null>(null)
const saving = ref(false)
const critical = computed(() => alerts.value.filter((a) => a.severity === 'critical'))
const unsubscribe: Array<() => void> = []

const snapshotLabel = computed(() =>
  snapshot.value
    ? `Encrypted snapshot #${snapshot.value.seq} · ${new Date(snapshot.value.createdAt).toLocaleTimeString()}`
    : 'No snapshot yet'
)

async function saveNow(): Promise<void> {
  saving.value = true
  try {
    snapshot.value = (await window.api.snapshotNow()) ?? snapshot.value
  } finally {
    saving.value = false
  }
}

async function connect(): Promise<void> {
  status.value = 'connecting'
  message.value = 'Connecting to sandbox…'
  ideUrl.value = undefined
  try {
    const { url, containerName, workspace } = await window.api.startIde()
    container.value = containerName
    ideUrl.value = url
    status.value = 'ready'
    message.value =
      `Sandbox ${containerName} · no network · workspace in RAM` +
      (workspace === 'snapshot' ? ' (restored)' : '')
  } catch (err) {
    status.value = 'error'
    message.value =
      err instanceof Error
        ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
        : String(err)
  }
}

async function reconnect(): Promise<void> {
  await window.api.stopIde()
  await connect()
}

function onFailed(msg: string): void {
  status.value = 'error'
  message.value = `VS Code could not be loaded: ${msg}`
}

onMounted(async () => {
  unsubscribe.push(
    window.api.onIntegrityAlert((a) => alerts.value.push(a)),
    window.api.onSnapshot((info) => (snapshot.value = info))
  )
  alerts.value = await window.api.integrityAlerts()
  snapshot.value = await window.api.latestSnapshot()
  await connect()
})

onBeforeUnmount(() => unsubscribe.forEach((u) => u()))
</script>

<template>
  <div class="layout">
    <header class="topbar">
      <strong>Next-Exam</strong>
      <span class="mode">Programming · Java</span>
      <span class="status" :class="status">
        <span class="dot" />
        {{ message }}
      </span>
      <span class="spacer" />
      <span class="snapshot" :title="snapshot?.file">{{ snapshotLabel }}</span>
      <button v-if="status === 'ready'" :disabled="saving" @click="saveNow">Save now</button>
      <button v-if="status === 'ready'" @click="editor?.reload()">Reload IDE</button>
      <button @click="reconnect">Reconnect</button>
    </header>

    <div v-if="alerts.length" class="alerts" :class="{ critical: critical.length > 0 }">
      <strong>
        {{ critical.length ? 'Integrity violation' : 'Integrity warning' }}
        ({{ alerts.length }})
      </strong>
      <span>
        {{ new Date(alerts[alerts.length - 1].time).toLocaleTimeString() }} –
        {{ alerts[alerts.length - 1].detail }}
      </span>
    </div>

    <CodeEditor v-if="ideUrl" ref="editor" :src="ideUrl" @failed="onFailed" />
    <main v-else class="placeholder">
      <p v-if="status === 'connecting'">Starting sandbox and VS Code…</p>
      <template v-else>
        <p class="error-text">{{ message }}</p>
        <p class="hint">
          Build and start the sandbox in the demo folder:<br />
          <code>docker compose build</code><br />
          <code>docker compose up -d java</code>
        </p>
      </template>
    </main>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import CodeEditor from './components/CodeEditor.vue'

type Status = 'connecting' | 'ready' | 'error'

const status = ref<Status>('connecting')
const message = ref('Connecting to sandbox…')
const ideUrl = ref<string>()
const container = ref<string>()
const editor = ref<InstanceType<typeof CodeEditor>>()

async function connect(): Promise<void> {
  status.value = 'connecting'
  message.value = 'Connecting to sandbox…'
  ideUrl.value = undefined
  try {
    const { url, containerName } = await window.api.startIde()
    container.value = containerName
    ideUrl.value = url
    status.value = 'ready'
    message.value = `Sandbox ${containerName} · no network`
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

onMounted(connect)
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
      <button v-if="status === 'ready'" @click="editor?.reload()">Reload IDE</button>
      <button @click="reconnect">Reconnect</button>
    </header>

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

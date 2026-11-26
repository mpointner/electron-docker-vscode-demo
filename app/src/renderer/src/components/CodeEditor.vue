<script setup lang="ts">
/**
 * CodeEditor – embeds the VS Code workbench (code-server in the sandbox
 * container) via an Electron <webview>. The main process validates the src
 * and partition in `will-attach-webview` and locks navigation down.
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps<{
  src: string
  partition?: string
}>()

const emit = defineEmits<{
  loaded: []
  failed: [message: string]
}>()

const webview = ref<HTMLElement & { reload: () => void }>()
const loading = ref(true)

function onFinish(): void {
  loading.value = false
  emit('loaded')
}

function onFail(e: Event): void {
  const ev = e as Event & { errorCode: number; errorDescription: string; isMainFrame: boolean }
  if (!ev.isMainFrame || ev.errorCode === -3 /* ABORTED */) return
  loading.value = false
  emit('failed', `${ev.errorDescription} (${ev.errorCode})`)
}

onMounted(() => {
  webview.value?.addEventListener('did-finish-load', onFinish)
  webview.value?.addEventListener('did-fail-load', onFail)
})

onBeforeUnmount(() => {
  webview.value?.removeEventListener('did-finish-load', onFinish)
  webview.value?.removeEventListener('did-fail-load', onFail)
})

defineExpose({
  reload: () => {
    loading.value = true
    webview.value?.reload()
  }
})
</script>

<template>
  <div class="code-editor">
    <!-- partition must be set before src, so it is listed first -->
    <webview
      ref="webview"
      class="code-editor__view"
      :partition="props.partition ?? 'nextexam-ide'"
      :src="props.src"
    />
    <div v-if="loading" class="code-editor__overlay">Loading VS Code…</div>
  </div>
</template>

<style scoped>
.code-editor {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
}

.code-editor__view {
  flex: 1;
  width: 100%;
  height: 100%;
  border: 0;
}

.code-editor__overlay {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: #1e1e1e;
  color: #ccc;
  font-size: 15px;
}
</style>

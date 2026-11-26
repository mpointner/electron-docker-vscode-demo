import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src')
      }
    },
    plugins: [
      vue({
        template: {
          // Electron's <webview> is a native element, not a Vue component.
          compilerOptions: { isCustomElement: (tag) => tag === 'webview' }
        }
      })
    ]
  }
})

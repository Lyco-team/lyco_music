import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath, URL } from 'node:url'

export default defineConfig({
  base: './',
  plugins: [vue(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@lxmn/tokens': fileURLToPath(new URL('../../packages/tokens/src/index.ts', import.meta.url)),
      '@lxmn/core': fileURLToPath(new URL('../../packages/core/src/index.ts', import.meta.url)),
      '@lxmn/platform-desktop': fileURLToPath(new URL('../../packages/platform-desktop/src/index.ts', import.meta.url)),
      '@lxmn/platform-mobile': fileURLToPath(new URL('../../packages/platform-mobile/src/index.ts', import.meta.url)),
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome120',
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/')
          if (normalized.includes('/node_modules/')) {
            if (/\/node_modules\/(@vue|vue|vue-router)\//.test(normalized)) return 'vendor-vue'
            if (/\/node_modules\/(reka-ui|lucide-vue-next|class-variance-authority|clsx|tailwind-merge)\//.test(normalized)) {
              return 'vendor-ui'
            }
          }
          if (normalized.includes('/packages/core/')) return 'lxmn-core'
        },
      },
    },
  },
})

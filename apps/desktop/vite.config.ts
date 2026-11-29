import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath, URL } from 'node:url'

export default defineConfig({
  base: './',
  plugins: [vue(), tailwindcss()],
  server: {
    // 浏览器预览没有原生桥，网易云 eapi 直连会被 CORS 拦截。
    // 开发服务器代理转发到网易云（生产 Electron 用原生桥，不依赖此代理）。
    proxy: {
      '/wy-eapi': {
        target: 'http://interface.music.163.com',
        changeOrigin: true,
        rewrite: p => p.replace(/^\/wy-eapi/, '/eapi/batch'),
        headers: {
          Origin: 'https://music.163.com',
          Referer: 'https://music.163.com/',
        },
      },
    },
  },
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
  },
})

import SettingsView from './views/Settings.vue'
import { musicWeb } from './lib/web-account'
import { createRouter, createWebHashHistory } from 'vue-router'

const routes = [
  { path: '/', name: 'home', component: () => import('./views/Home.vue') },
  { path: '/search', name: 'search', component: () => import('./views/Search.vue') },
  { path: '/discover', name: 'discover', component: () => import('./views/Discover.vue') },
  { path: '/player', name: 'player', component: () => import('./views/Player.vue') },
  { path: '/account', name: 'account', component: musicWeb ? () => import('./views/WebAccount.vue') : () => import('./views/Account.vue') },
  { path: '/membership', name: 'membership', component: () => import('./views/Membership.vue') },
  { path: '/sync', name: 'sync', component: () => import('./views/Sync.vue') },
  { path: '/my', name: 'my', component: () => import('./views/MyMusic.vue') },
  { path: '/downloads', name: 'downloads', component: () => import('./views/Downloads.vue') },
  { path: '/import', name: 'import', component: () => import('./views/Import.vue') },
  { path: '/friends', name: 'friends', component: () => import('./views/Friends.vue') },
  { path: '/settings', name: 'settings', component: SettingsView },
  // 桌面歌词窗口（独立 BrowserWindow 加载这个路由）
  { path: '/lyric-window', name: 'lyric-window', component: () => import('./views/DesktopLyric.vue') },
]

export const router = createRouter({
  history: createWebHashHistory(),
  routes,
})

export default router

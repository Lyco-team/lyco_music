/**
 * 桌面端推荐：把同步曲库喂给共享推荐引擎，拉「每日推荐」。
 *
 * 数据流：
 *   会员令牌 + 同步服务器 → RecommendClient → 服务端全局 CF
 *                              ↓ 失败/未登录
 *                          本地引擎（同一套算法）
 *
 * UI 拿到的是真实推荐结果（带推荐理由），不再是写死的关键词。
 */
import { ref, watch } from 'vue'
import { RecommendClient, type RecommendResult, type MusicItem } from '@lxmn/core'
import { library, useSync } from './sync'

const { favorites, history, dislikes } = useSync()

const results = ref<RecommendResult[]>([])
const items = ref<MusicItem[]>([])
const loading = ref(false)
const error = ref('')
/** 推荐来源：server=服务端全局 CF / local=本地引擎 */
const source = ref<'server' | 'local'>('local')

let client: RecommendClient | null = null
let wired = false
let lastToken = ''
let lastBase = ''

function rebuildClient(token: string, base: string): void {
  client = new RecommendClient({ user: token || 'local', token, baseUrl: base })
  lastToken = token
  lastBase = base
  pushLibrary()
}

function pushLibrary(): void {
  if (!client) return
  client.setLibrary({
    favorites: favorites.value.map(f => ({ ...f, addedAt: (f as { addedAt?: number }).addedAt || 0 })),
    history: history.value.map(h => ({ ...h, playedAt: (h as { playedAt?: number }).playedAt || 0, playCount: (h as { playCount?: number }).playCount || 1 })),
    dislikes: dislikes.value,
  })
  client.setTrackIndex([...favorites.value, ...history.value] as MusicItem[])
}

async function refresh(limit = 20): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const token = await library.syncToken()
    const base = library.syncServer
    if (!client || token !== lastToken || base !== lastBase) rebuildClient(token, base)
    else pushLibrary()
    const list = await client!.daily(limit)
    results.value = list
    items.value = client!.toItems(list)
    source.value = token && base ? 'server' : 'local'
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
    results.value = []
    items.value = []
  } finally {
    loading.value = false
  }
}

export function useRecommend() {
  if (!wired) {
    wired = true
    // 收藏/历史/不喜欢变化时，重新拉推荐（真正「随口味变化」）
    watch([favorites, history, dislikes], () => { void refresh() }, { deep: false })
  }
  return { results, items, loading, error, source, refresh }
}

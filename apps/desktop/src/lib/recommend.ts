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
import {
  RecommendClient, recommendPlaylists, searchWyPlaylists,
  discoverTracks, toDiscoveryItems, WY_BOARDS, fetchWyPlaylist,
  type RecommendResult, type MusicItem, type RankedPlaylist, type DiscoveredTrack,
} from '@lxmn/core'
import { library, useSync } from './sync'
import { usePlayer } from './player'

const { favorites, history, dislikes } = useSync()
const player = usePlayer()

const results = ref<RecommendResult[]>([])
const items = ref<MusicItem[]>([])
const loading = ref(false)
const error = ref('')
/** 推荐来源：server=服务端全局 CF / local=本地引擎 */
const source = ref<'server' | 'local'>('local')
/** 个性化歌单推荐（口味驱动，替换写死列表） */
const playlists = ref<RankedPlaylist[]>([])
const playlistsLoading = ref(false)
/** 全网探索：榜单新歌/热歌（新歌冷启动 + 全网探索） */
const discovery = ref<DiscoveredTrack[]>([])
const discoveryItems = ref<MusicItem[]>([])
const discoveryLoading = ref(false)

/** 探索内容池用的官方榜（id 对应 WY_BOARDS） */
const DISCOVERY_BOARDS = [
  { id: '3779629', name: '新歌榜', kind: 'new' as const },
  { id: '19723756', name: '飙升榜', kind: 'rising' as const },
  { id: '3778678', name: '热歌榜', kind: 'hot' as const },
]

let client: RecommendClient | null = null
let wired = false
let lastToken = ''
let lastBase = ''
/** 探索内容池缓存（榜单曲目，注入引擎让 CF/内容兜底能推库外新歌） */
let contentPoolItems: MusicItem[] = []

function rebuildClient(token: string, base: string): void {
  client = new RecommendClient({ user: token || 'local', token, baseUrl: base })
  lastToken = token
  lastBase = base
  pushLibrary()
}

function pushLibrary(): void {
  if (!client) return
  // 以 library.snapshot() 为准：不依赖 Vue ref 的 pull 时机（冷启动时
  // library.load() 的 emit 可能早于 useRecommend 的 watch 注册）。
  const snap = library.snapshot()
  const favs = snap.favorites as MusicItem[]
  const hist = snap.history as MusicItem[]
  client.setLibrary({
    favorites: favs.map(f => ({ ...f, addedAt: (f as { addedAt?: number }).addedAt || 0 })),
    history: hist.map(h => ({ ...h, playedAt: (h as { playedAt?: number }).playedAt || 0, playCount: (h as { playCount?: number }).playCount || 1 })),
    dislikes: [...snap.dislikes],
    playlistItems: snap.playlists.flatMap(p => p.items ?? []) as MusicItem[],
  })
  client.setTrackIndex([...favs, ...hist] as MusicItem[])
  // 全网内容池也喂进引擎（缓存可能晚于首次 setLibrary 到达）
  if (contentPoolItems.length) client.setContentPool(contentPoolItems)
}

async function refresh(limit = 20): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    // 确保库已载入（fail-safe：冷启动时 load 可能仍在进行）
    await library.load()
    const token = await library.syncToken()
    const base = library.syncServer
    if (!client || token !== lastToken || base !== lastBase) rebuildClient(token, base)
    else pushLibrary()
    const list = await client!.daily(limit)
    results.value = list
    // 本地库未命中的推荐曲目：用「歌名 + 歌手」去音源搜索解析封面/播放信息
    items.value = await client!.toItems(list, async r => {
      if (!r.title) return undefined
      try {
        const q = r.artist ? `${r.title} ${r.artist}` : r.title
        const res = await player.search(q, 1, 5)
        return res.list.find(m => !r.source || m.source === r.source) ?? res.list[0]
      } catch {
        return undefined
      }
    })
    source.value = token && base ? 'server' : 'local'
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
    results.value = []
    items.value = []
  } finally {
    loading.value = false
  }
}

/** 个性化歌单推荐：口味关键词 → 搜歌单 → 口味+热度重排 */
async function refreshPlaylists(limit = 9): Promise<void> {
  playlistsLoading.value = true
  try {
    await library.load()
    const snap = library.snapshot()
    const pool = [...snap.favorites, ...snap.history] as MusicItem[]
    playlists.value = await recommendPlaylists(
      pool,
      async (keyword, n) => {
        const r = await searchWyPlaylists(keyword, 1, n)
        return r.list.map(p => ({
          id: p.id, name: p.name, cover: p.cover,
          trackCount: p.trackCount, playCount: p.playCount, creator: p.creator,
        }))
      },
      { limit },
    )
  } catch {
    playlists.value = []
  } finally {
    playlistsLoading.value = false
  }
}

/**
 * 全网探索：拉官方榜（新歌/飙升/热歌）→ 按口味排序 → 注入引擎内容池。
 * 失败降级：榜单全挂也只让探索区空，不影响每日推荐主流程。
 */
async function refreshDiscovery(limit = 12): Promise<void> {
  discoveryLoading.value = true
  try {
    await library.load()
    const snap = library.snapshot()
    const pool = [...snap.favorites, ...snap.history, ...snap.playlists.flatMap(p => p.items ?? [])] as MusicItem[]
    const ranked = await discoverTracks(
      DISCOVERY_BOARDS,
      async id => {
        const pl = await fetchWyPlaylist(id)
        return { name: pl.name, tracks: pl.tracks }
      },
      pool,
      { limit },
    )
    discovery.value = ranked
    contentPoolItems = toDiscoveryItems(ranked)
    discoveryItems.value = contentPoolItems
    // 内容池变化 → 重建本地引擎 → 重新拉一次每日推荐（让库外新歌进候选）
    if (client) client.setContentPool(contentPoolItems)
    if (contentPoolItems.length) void refresh()
  } catch {
    discovery.value = []
  } finally {
    discoveryLoading.value = false
  }
}

export function useRecommend() {
  if (!wired) {
    wired = true
    // 收藏/历史/不喜欢变化时，重新拉推荐（真正「随口味变化」）
    watch([favorites, history, dislikes], () => {
      void refresh()
      void refreshPlaylists()
      void refreshDiscovery()
    }, { deep: false })
  }
  return {
    results, items, loading, error, source, refresh,
    playlists, playlistsLoading, refreshPlaylists,
    discovery, discoveryItems, discoveryLoading, refreshDiscovery,
  }
}

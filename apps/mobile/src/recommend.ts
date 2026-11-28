/**
 * 移动端推荐钩子：和桌面端共享 @lxmn/core 的 RecommendClient。
 * 数据源是本地 Library 快照（收藏/历史/不喜欢）；会员登录后走服务端全局 CF。
 */
import { useEffect, useState } from 'react'
import {
  RecommendClient, recommendPlaylists, searchWyPlaylists,
  discoverTracks, toDiscoveryItems, WY_BOARDS, fetchWyPlaylist,
  getSource, hasSource, listSources,
  type RecommendResult, type RankedPlaylist, type MusicItem,
} from '@lxmn/core'
import { library } from './sync'

/** 探索内容池缓存（榜单曲目，跨 refresh 复用；client 每次新建，故缓存到模块级） */
let contentPoolItems: MusicItem[] = []

/** 探索用的官方榜（id 对应 WY_BOARDS） */
const DISCOVERY_BOARDS = [
  { id: '3779629', name: '新歌榜', kind: 'new' as const },
  { id: '19723756', name: '飙升榜', kind: 'rising' as const },
  { id: '3778678', name: '热歌榜', kind: 'hot' as const },
]

export function useRecommend() {
  const [items, setItems] = useState<MusicItem[]>([])
  const [loading, setLoading] = useState(true)
  const [source, setSource] = useState<'server' | 'local'>('local')
  /** 个性化歌单推荐（口味驱动） */
  const [playlists, setPlaylists] = useState<RankedPlaylist[]>([])
  const [playlistsLoading, setPlaylistsLoading] = useState(true)
  /** 全网探索：榜单新歌/热歌（新歌冷启动 + 全网探索） */
  const [discoveryItems, setDiscoveryItems] = useState<MusicItem[]>([])
  const [discoveryLoading, setDiscoveryLoading] = useState(true)

  async function refresh(limit = 20): Promise<void> {
    setLoading(true)
    try {
      await library.load()
      const snap = library.snapshot()
      const token = await library.syncToken().catch(() => '')
      const client = new RecommendClient({ user: token || 'local', token, baseUrl: library.syncServer })
      client.setLibrary({
        favorites: snap.favorites.map(f => ({ ...f, addedAt: (f as { addedAt?: number }).addedAt || 0 })),
        history: snap.history.map(h => ({ ...h, playedAt: (h as { playedAt?: number }).playedAt || 0, playCount: (h as { playCount?: number }).playCount || 1 })),
        dislikes: [...snap.dislikes],
        playlistItems: snap.playlists.flatMap(p => p.items ?? []) as MusicItem[],
      })
      client.setTrackIndex([...snap.favorites, ...snap.history] as MusicItem[])
      if (contentPoolItems.length) client.setContentPool(contentPoolItems)
      const results: RecommendResult[] = await client.daily(limit)
      // 本地库未命中的推荐曲目：多音源并发搜索解析（与搜索页同策略）
      const ids = listSources().filter(id => hasSource(id) && Boolean(getSource(id).musicSearch))
      const resolved = await client.toItems(results, async r => {
        if (!r.title) return undefined
        const q = r.artist ? `${r.title} ${r.artist}` : r.title
        const hits = await Promise.all(ids.map(id => getSource(id).musicSearch!(q, 1, 5).catch(() => null)))
        for (const hit of hits) {
          const m = hit?.list.find(x => !r.source || x.source === r.source) ?? hit?.list[0]
          if (m) return m
        }
        return undefined
      })
      setItems(resolved)
      setSource(token ? 'server' : 'local')
    } catch {
      setItems([])
    } finally {
      setLoading(false)
    }
  }

  /** 个性化歌单推荐：口味关键词 → 搜歌单 → 口味+热度重排 */
  async function refreshPlaylists(limit = 9): Promise<void> {
    setPlaylistsLoading(true)
    try {
      await library.load()
      const snap = library.snapshot()
      const pool = [...snap.favorites, ...snap.history] as MusicItem[]
      const list = await recommendPlaylists(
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
      setPlaylists(list)
    } catch {
      setPlaylists([])
    } finally {
      setPlaylistsLoading(false)
    }
  }

  /** 全网探索：拉官方榜 → 按口味排序 → 注入内容池缓存 → 重拉每日推荐 */
  async function refreshDiscovery(limit = 12): Promise<void> {
    setDiscoveryLoading(true)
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
      setDiscoveryItems(toDiscoveryItems(ranked))
      contentPoolItems = toDiscoveryItems(ranked)
      if (contentPoolItems.length) void refresh()
    } catch {
      setDiscoveryItems([])
    } finally {
      setDiscoveryLoading(false)
    }
  }

  useEffect(() => {
    void refresh()
    void refreshPlaylists()
    void refreshDiscovery()
  }, [])

  return {
    items, loading, source, refresh,
    playlists, playlistsLoading, refreshPlaylists,
    discoveryItems, discoveryLoading, refreshDiscovery,
  }
}

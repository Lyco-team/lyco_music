/**
 * 移动端推荐钩子：和桌面端共享 @lxmn/core 的 RecommendClient。
 * 数据源是本地 Library 快照（收藏/历史/不喜欢）；会员登录后走服务端全局 CF。
 */
import { useEffect, useState } from 'react'
import { RecommendClient, getSource, hasSource, listSources, type RecommendResult, type MusicItem } from '@lxmn/core'
import { library } from './sync'

export function useRecommend() {
  const [items, setItems] = useState<MusicItem[]>([])
  const [loading, setLoading] = useState(true)
  const [source, setSource] = useState<'server' | 'local'>('local')

  async function refresh(limit = 20): Promise<void> {
    setLoading(true)
    try {
      const snap = library.snapshot()
      const token = await library.syncToken().catch(() => '')
      const client = new RecommendClient({ user: token || 'local', token, baseUrl: library.syncServer })
      client.setLibrary({
        favorites: snap.favorites.map(f => ({ ...f, addedAt: (f as { addedAt?: number }).addedAt || 0 })),
        history: snap.history.map(h => ({ ...h, playedAt: (h as { playedAt?: number }).playedAt || 0, playCount: (h as { playCount?: number }).playCount || 1 })),
        dislikes: [...snap.dislikes],
      })
      client.setTrackIndex([...snap.favorites, ...snap.history] as MusicItem[])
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

  useEffect(() => { void refresh() }, [])

  return { items, loading, source, refresh }
}

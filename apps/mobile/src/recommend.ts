/**
 * 移动端推荐钩子：和桌面端共享 @lxmn/core 的 RecommendClient。
 * 数据源是本地 Library 快照（收藏/历史/不喜欢）；会员登录后走服务端全局 CF。
 */
import { useEffect, useState } from 'react'
import { RecommendClient, type RecommendResult } from '@lxmn/core'
import type { MusicItem } from '@lxmn/core'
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
      setItems(client.toItems(results))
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

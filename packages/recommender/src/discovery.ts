/**
 * 全网探索 / 新歌冷启动排序（纯函数，零依赖，双端共享）。
 *
 * 背景：item-based CF 的候选池只有「有人听过」的歌，全网新歌、冷门好歌
 * 没有行为信号 → 永远进不了推荐。这里把榜单曲目（新歌榜/热歌榜/飙升榜）
 * 作为外部内容池注入，按「与用户口味契合度 + 榜单新鲜度/热度」排序，
 * 让推荐既能探索全网，又不是随机塞歌。
 */
import type { EngineOptions } from './engine.js'
import { DEFAULT_ENGINE_OPTIONS } from './engine.js'

/** 内容池来源：一个榜单/歌单（曲目来自 fetchWyPlaylist） */
export interface DiscoverySource {
  id: string
  name: string
  /** 曲目 */
  tracks: { itemId: string; title: string; artist: string }[]
  /** 来源类型：new=新歌（冷启动加权），hot=热歌，rising=飙升 */
  kind: 'new' | 'hot' | 'rising'
}

/** 排序后的探索曲目 */
export interface DiscoveredTrack {
  itemId: string
  title: string
  artist: string
  sourceName: string
  kind: DiscoverySource['kind']
  score: number
  reason: string
}

/**
 * 对内容池曲目按用户口味排序。
 *
 * 打分 = 口味契合（同歌手/标签 2 分）+ 来源权重（新歌 1.5 / 飙升 1.2 / 热歌 1.0）
 * 无口味时纯按来源权重（冷启动也能拿到有质量的新歌榜）。
 */
export function rankDiscovery(
  sources: DiscoverySource[],
  likedArtists: string[],
  likedTags: string[],
  limit: number,
  _opts: Partial<EngineOptions> = DEFAULT_ENGINE_OPTIONS,
): DiscoveredTrack[] {
  const artists = new Set(likedArtists.map(a => a.toLowerCase()))
  const tags = new Set(likedTags.map(t => t.toLowerCase()))
  const kindWeight: Record<DiscoverySource['kind'], number> = { new: 1.5, rising: 1.2, hot: 1.0 }

  const seen = new Set<string>()
  const out: DiscoveredTrack[] = []
  for (const src of sources) {
    for (const t of src.tracks) {
      if (seen.has(t.itemId)) continue
      seen.add(t.itemId)
      const artistHit = artists.has(t.artist.toLowerCase())
      // 标签命中：曲目 artist 里包含口味标签（如「华语」「摇滚」出现在歌手字段的场景）
      const tagHit = tags.size > 0 && [...tags].some(tag => t.artist.toLowerCase().includes(tag))
      const taste = artistHit ? 2 : tagHit ? 1 : 0
      const score = taste + kindWeight[src.kind]
      const kindLabel = src.kind === 'new' ? '新歌' : src.kind === 'rising' ? '飙升' : '热歌'
      const reason = artistHit
        ? `${kindLabel} · 你喜欢的「${t.artist}」`
        : src.kind === 'new' ? '新歌上架' : src.kind === 'rising' ? '近期飙升' : '全网热歌'
      out.push({ ...t, sourceName: src.name, kind: src.kind, score: Number(score.toFixed(2)), reason })
    }
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit)
}

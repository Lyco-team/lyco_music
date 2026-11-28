/**
 * 推荐客户端（桌面 / 移动共享）
 *
 * 两条路径：
 * 1. 服务端：登录会员把本地曲库同步到服务器，服务端跑全局协同过滤
 *    （看得到「所有人的口味」）→ 真正的网易云式推荐。
 * 2. 本地兜底：没登录 / 没网时，用本地引擎跑同一套算法（CF + 内容 +
 *    时间衰减 + 多样性打散），推荐质量稍低但永不空白。
 *
 * 不依赖 DOM / Node 专有 API，走 PlatformAdapter.http。
 */
import { getPlatform } from '../registry'
import { RecommendationEngine, signalsFromLibrary, type RecommendResult, type TrackMeta } from '@lxmn/recommender'
import type { MusicItem } from '../types'

export interface RecommendSource {
  favorites: (MusicItem & { addedAt?: number })[]
  history: (MusicItem & { playedAt?: number; playCount?: number })[]
  dislikes?: string[]
}

export interface RecommendClientOptions {
  /** 推荐 API 基地址，默认跟同步服务器同源 */
  baseUrl?: string
  /** 会员令牌（有就走服务端全局 CF） */
  token?: string
  /** 用户标识（license_key 或 'local'） */
  user: string
}

function itemKey(item: MusicItem): string {
  return `${item.source}:${item.songmid ?? item.id}`
}

export class RecommendClient {
  private engine = new RecommendationEngine()
  private opts: RecommendClientOptions
  private source: RecommendSource = { favorites: [], history: [] }
  private serverItems: MusicItem[] = []
  private lastError = ''

  constructor(opts: RecommendClientOptions) {
    this.opts = opts
  }

  /** 更新本地曲库快照（收藏/历史/不喜欢变了就调） */
  setLibrary(source: RecommendSource): void {
    this.source = source
    const signals = signalsFromLibrary(
      this.opts.user,
      {
        favorites: source.favorites.map(f => ({ itemId: itemKey(f), addedAt: Number(f.addedAt) || Date.now() })),
        history: source.history.map(h => ({
          itemId: itemKey(h),
          playedAt: Number(h.playedAt) || Date.now(),
          playCount: Number(h.playCount) || 1,
        })),
        dislikes: source.dislikes,
      },
    )
    const meta: TrackMeta[] = [...source.favorites, ...source.history].map(m => ({
      itemId: itemKey(m),
      title: m.name,
      artist: m.singer || '',
      tags: [],
    }))
    this.engine.feedMeta(meta)
    this.engine.load(signals)
  }

  /** 缓存服务端返回的 MusicItem（来自搜索结果） */
  setTrackIndex(items: MusicItem[]): void {
    this.serverItems = items
  }

  /** 把推荐结果映射回 MusicItem，供播放器直接播放 */
  toItems(results: RecommendResult[]): MusicItem[] {
    const index = new Map(this.serverItems.map(m => [itemKey(m), m]))
    const out: MusicItem[] = []
    for (const r of results) {
      const hit = index.get(r.itemId)
      if (!hit) continue
      // 把推荐理由挂上去，UI 可以显示「因为你听过 XX」
      out.push({ ...hit, reason: r.reason, recommendScore: r.score, recommendStrategy: r.strategy } as MusicItem)
    }
    return out
  }

  /** 每日推荐：优先服务端全局 CF，失败回退本地引擎 */
  async daily(limit = 20): Promise<RecommendResult[]> {
    if (this.opts.token && this.opts.baseUrl) {
      try {
        const url = `${this.opts.baseUrl.replace(/\/+$/, '')}/api/recommend/daily?user=${encodeURIComponent(this.opts.user)}&limit=${limit}`
        const { http } = getPlatform()
        const res = await http.request({
          url,
          method: 'GET',
          headers: { Authorization: `Bearer ${this.opts.token}` },
        })
        const data = JSON.parse(res.body)
        if (Array.isArray(data.items) && data.items.length) {
          this.lastError = ''
          return data.items as RecommendResult[]
        }
      } catch (e) {
        this.lastError = e instanceof Error ? e.message : String(e)
      }
    }
    const seen = new Set([
      ...this.source.favorites.map(itemKey),
      ...this.source.history.map(itemKey),
      ...(this.source.dislikes ?? []),
    ])
    return this.engine.recommend(this.opts.user, seen, limit)
  }

  /** 相似歌曲：优先服务端，失败回退本地 */
  async similar(seed: MusicItem, limit = 12): Promise<RecommendResult[]> {
    const seedId = itemKey(seed)
    if (this.opts.token && this.opts.baseUrl) {
      try {
        const url = `${this.opts.baseUrl.replace(/\/+$/, '')}/api/recommend/similar?seed=${encodeURIComponent(seedId)}&user=${encodeURIComponent(this.opts.user)}&limit=${limit}`
        const { http } = getPlatform()
        const res = await http.request({
          url,
          method: 'GET',
          headers: { Authorization: `Bearer ${this.opts.token}` },
        })
        const data = JSON.parse(res.body)
        if (Array.isArray(data.items) && data.items.length) return data.items as RecommendResult[]
      } catch {
        // 回退本地
      }
    }
    const seen = new Set([...this.source.favorites.map(itemKey), ...this.source.history.map(itemKey)])
    return this.engine.similar(seedId, seen, limit)
  }

  get error(): string { return this.lastError }
}

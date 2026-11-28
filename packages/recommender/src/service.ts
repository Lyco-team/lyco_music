/**
 * 推荐服务 —— 聚合所有用户的同步文档，构建全局协同过滤模型。
 *
 * 数据来源：sync_documents（每个会员整包同步的 favorites/history/playlists）。
 * 只有服务端看得到「所有人的口味」，才能给出「和你相似的人也喜欢」。
 *
 * 设计要点：
 * 1. 不新增账号体系：身份就是 license_key，鉴权在 HTTP 边界完成。
 * 2. 不侵入原数据库：只读 payload，同步协议不用改。
 * 3. 冷启动：新用户回退到全局热门（most-rated）。
 * 4. 模型按需重建：TTL 内复用内存模型，过期重建（TTL 由 TOML 配置）。
 * 5. 依赖注入：配置由构造器传入（Rule of 4：≤4 参数 → 单个 options 对象）。
 */
import { RecommendationEngine, DEFAULT_ENGINE_OPTIONS, type EngineOptions } from './engine.js'

/** 服务端聚合用的同步文档结构（与 core DTO 结构兼容，避免 lib→server 反向依赖） */
export interface SyncDocument {
  license_key: string
  payload?: {
    favorites?: { source?: string; songmid?: string | number; id?: string | number; name?: string; singer?: string; artist?: string; addedAt?: number; playedAt?: number; playCount?: number; [k: string]: unknown }[]
    history?: { source?: string; songmid?: string | number; id?: string | number; name?: string; singer?: string; artist?: string; addedAt?: number; playedAt?: number; playCount?: number; [k: string]: unknown }[]
    playlists?: { items?: { source?: string; songmid?: string | number; id?: string | number; name?: string; singer?: string; artist?: string; [k: string]: unknown }[]; [k: string]: unknown }[]
    dislikes?: string[]
    [k: string]: unknown
  }
  [k: string]: unknown
}

export interface ServiceOptions {
  /** 模型缓存 TTL（毫秒） */
  cacheTtlMs: number
  /** 算法参数（时间衰减/权重/召回倍率/打散窗口） */
  engine: EngineOptions
}

const DEFAULT_SERVICE_OPTIONS: ServiceOptions = {
  cacheTtlMs: 60_000,
  engine: DEFAULT_ENGINE_OPTIONS,
}

interface Interaction {
  userId: string
  itemId: string
  weight: number
  type: string
  timestamp: number
  artist?: string
  tags?: string[]
}

interface TrackMeta {
  itemId: string
  title: string
  artist: string
  tags: string[]
}

function itemIdOf(s: { source?: string; songmid?: string | number; id?: string | number }): string {
  const mid = s.songmid ?? s.id
  if (mid == null) return ''
  return `${s.source ?? 'wy'}:${mid}`
}

export class RecommendService {
  private engine: RecommendationEngine
  private builtAt = 0
  private docs: SyncDocument[] = []
  private userSeen = new Map<string, Set<string>>()
  private readonly opts: ServiceOptions

  constructor(now = Date.now(), opts: ServiceOptions = DEFAULT_SERVICE_OPTIONS) {
    this.opts = opts
    this.engine = new RecommendationEngine(now, opts.engine)
  }

  /** 注入同步文档（DTO 已在 HTTP 边界校验；也可由客户端直连传本地快照） */
  setDocuments(docs: SyncDocument[]): void {
    this.docs = docs
    this.builtAt = 0
  }

  private ensureBuilt(): void {
    if (Date.now() - this.builtAt < this.opts.cacheTtlMs) return
    const interactions: Interaction[] = []
    const meta = new Map<string, TrackMeta>()
    const now = Date.now()
    const weights = this.opts.engine.signals
    this.userSeen.clear()

    for (const doc of this.docs) {
      this.collectUser(doc, interactions, meta, weights, now)
    }

    this.engine = new RecommendationEngine(now, this.opts.engine)
    this.engine.feedMeta([...meta.values()])
    this.engine.load(interactions)
    this.builtAt = Date.now()
  }

  /** 收集单个用户的全部信号（≤4 层嵌套，卫语句展平） */
  private collectUser(
    doc: SyncDocument,
    interactions: Interaction[],
    meta: Map<string, TrackMeta>,
    weights: EngineOptions['signals'],
    now: number,
  ): void {
    const user = doc.license_key
    const p = doc.payload ?? {}
    const seen = new Set<string>()

    for (const f of p.favorites ?? []) {
      const id = itemIdOf(f)
      if (!id) continue
      seen.add(id)
      const artist = f.singer || f.artist || ''
      interactions.push({ userId: user, itemId: id, weight: weights.favorite, type: 'favorite', timestamp: Number(f.addedAt) || now, artist })
      meta.set(id, { itemId: id, title: f.name || '', artist, tags: [] })
    }

    for (const h of p.history ?? []) {
      const id = itemIdOf(h)
      if (!id) continue
      seen.add(id)
      const artist = h.singer || h.artist || ''
      const playCount = Math.min(Number(h.playCount) || 1, 10)
      interactions.push({ userId: user, itemId: id, weight: weights.play * playCount, type: 'play', timestamp: Number(h.playedAt) || now, artist })
      if (!meta.has(id)) meta.set(id, { itemId: id, title: h.name || '', artist, tags: [] })
    }

    for (const pl of p.playlists ?? []) {
      for (const s of pl.items ?? []) {
        const id = itemIdOf(s)
        if (!id) continue
        seen.add(id)
        interactions.push({ userId: user, itemId: id, weight: weights.play, type: 'play', timestamp: now, artist: s.singer || s.artist || '' })
      }
    }

    for (const id of p.dislikes ?? []) {
      interactions.push({ userId: user, itemId: id, weight: weights.dislike, type: 'dislike', timestamp: now })
    }

    this.userSeen.set(user, seen)
  }

  /** 给用户生成每日推荐 */
  recommend(userId: string, limit = 20) {
    this.ensureBuilt()
    const seen = this.userSeen.get(userId) ?? new Set<string>()
    return this.engine.recommend(userId, seen, limit)
  }

  /** 相似歌曲 */
  similar(seedItemId: string, userId: string, limit = 12) {
    this.ensureBuilt()
    const seen = this.userSeen.get(userId) ?? new Set<string>()
    return this.engine.similar(seedItemId, seen, limit)
  }

  stats() {
    this.ensureBuilt()
    return { documents: this.docs.length, users: this.userSeen.size }
  }
}

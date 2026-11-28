/**
 * 推荐引擎核心算法 —— 平台无关，服务端 / 桌面 / 移动端都能跑。
 *
 * 设计（类似网易云「每日推荐」+ 抖音「越刷越懂你」）：
 *
 * 1. 信号采集：播放(含次数/时长)、收藏、歌单、跳过、不喜欢，按行为加权，
 *    并对时间做半衰期衰减 —— 最近听的权重远高于三个月前听的（抖音式）。
 * 2. 协同过滤：item-based CF 发现「听过这首歌的人也听…」，
 *    user-based CF 发现「和你口味相似的人喜欢…」（网易云式）。
 * 3. 内容兜底：冷启动时用歌手/标签的内容相似度补位，保证永远不空白。
 * 4. 多样性打散：同歌手/同标签不连续刷屏，避免信息茧房（抖音式探索）。
 * 5. 可解释：每条推荐给出 reason（来自 CF 触发曲 / 内容相似 / 热门兜底）。
 *
 * 算法内核来自 @fizm/nano-recommender (MIT, Fizm00/Lightweight-Recommendation-Engine)，
 * 源码内联于 nano-recommender.js 以保持本项目「零运行时依赖」；
 * 版权与许可证见 LICENSE-nano-recommender。
 */
import { NanoRecommender } from './nano-recommender.js'

/** 一条音乐-用户交互信号 */
export interface RecommendInteraction {
  /** 用户标识（服务端是 license_key / uid，本地是 'local'） */
  userId: string
  /** 曲目唯一 ID：source + ':' + songmid */
  itemId: string
  /** 行为权重：收藏 > 完整播放 > 切歌 */
  weight: number
  /** 行为类型：favorite / play / skip / dislike */
  type: string
  /** 发生时间（毫秒） */
  timestamp: number
  /** 歌手（内容兜底 + 打散用） */
  artist?: string
  /** 标签（内容兜底 + 打散用） */
  tags?: string[]
}

/** 曲目元数据，用于内容兜底与多样性打散 */
export interface TrackMeta {
  itemId: string
  title: string
  artist: string
  tags: string[]
}

/** 一条推荐结果（rule-of-4 例外：API 契约 DTO，字段由推荐解释需求决定） */
export interface RecommendResult {
  itemId: string
  score: number
  reason: string
  strategy: string
  /** 曲目名，供客户端解析成可播放 MusicItem（本地库未命中时用） */
  title?: string
  /** 歌手，同上 */
  artist?: string
  /** 来源音源 id，供客户端选音源解析 */
  source?: string
  /** 音源内的曲目 id（不含 source 前缀） */
  songId?: string | number
}

/** 算法可调参数：全部由 TOML 配置注入，代码零硬编码（lyco_dev 配置零硬编码铁律） */
export interface EngineOptions {
  /** 时间衰减半衰期（天） */
  halfLifeDays: number
  /** 行为基础权重 */
  signals: { favorite: number; play: number; skip: number; dislike: number }
  /** 召回池倍率（候选池 = limit × 该值） */
  recallMultiplier: number
  /** 多样性打散窗口（同歌手/标签在该窗口内不重复出现） */
  diversityWindow: number
}

export const DEFAULT_ENGINE_OPTIONS: EngineOptions = {
  halfLifeDays: 45,
  signals: { favorite: 5, play: 2, skip: -2, dislike: -8 },
  recallMultiplier: 4,
  diversityWindow: 3,
}

const DAY_MS = 24 * 60 * 60 * 1000

/** 行为基础权重，决定「收藏」比「随便听过」影响大多少（兼容导出，默认值来自 DEFAULT_ENGINE_OPTIONS） */
export const SIGNAL_WEIGHTS: Record<string, number> = {
  favorite: DEFAULT_ENGINE_OPTIONS.signals.favorite,
  play: DEFAULT_ENGINE_OPTIONS.signals.play,
  skip: DEFAULT_ENGINE_OPTIONS.signals.skip,
  dislike: DEFAULT_ENGINE_OPTIONS.signals.dislike,
}

/**
 * 时间衰减：半衰期默认 45 天。今天的信号权重 1，45 天前 0.5，90 天前 0.25。
 * 这是「越近越懂你」的关键 —— 网易云/抖音的日推都会让旧口味褪色。
 */
export function timeDecay(timestamp: number, now: number, halfLifeDays: number = DEFAULT_ENGINE_OPTIONS.halfLifeDays): number {
  const ageDays = Math.max(0, (now - timestamp) / DAY_MS)
  return Math.pow(0.5, ageDays / halfLifeDays)
}

export class RecommendationEngine {
  private engine: NanoRecommender
  private meta = new Map<string, TrackMeta>()
  private now: number
  private opts: EngineOptions
  /** 每个用户正向互动过的 itemId（用于内容兜底：按口味召回未听过的同类曲目） */
  private likedByUser = new Map<string, Set<string>>()

  constructor(now = Date.now(), opts: EngineOptions = DEFAULT_ENGINE_OPTIONS) {
    this.now = now
    this.opts = opts
    // 注意：不能用 fromPreset('media') —— 那个预设默认关掉了冷启动兜底，
    // 新用户会拿到空列表。显式开启 most-rated 热门兜底。
    this.engine = new NanoRecommender({
      defaultStrategy: 'item-based',
      defaultFallbackStrategy: 'most-rated',
    })
  }

  /** 送入曲目元数据（用于内容兜底 + 多样性打散） */
  feedMeta(tracks: TrackMeta[]): void {
    for (const t of tracks) this.meta.set(t.itemId, t)
  }

  /** 加载全部历史交互（服务端从所有用户的同步文档聚合而来） */
  load(interactions: RecommendInteraction[]): void {
    const rows = interactions
      .filter(i => i.weight !== 0)
      .map(i => {
        const artist = (i.artist || '').trim()
        return {
          userId: i.userId,
          itemId: i.itemId,
          rating: i.weight * timeDecay(i.timestamp, this.now, this.opts.halfLifeDays),
          type: i.type,
          timestamp: i.timestamp,
          ...(artist ? { itemCategory: artist } : {}),
          ...(i.tags?.length ? { itemTags: i.tags } : {}),
        }
      })
    this.engine.load(rows)
    for (const i of interactions) {
      if (i.weight > 0) {
        const set = this.likedByUser.get(i.userId) ?? new Set<string>()
        set.add(i.itemId)
        this.likedByUser.set(i.userId, set)
      }
      if (i.artist || i.tags) {
        this.meta.set(i.itemId, {
          itemId: i.itemId,
          title: '',
          artist: i.artist || '',
          tags: i.tags || [],
        })
      }
    }
  }

  /**
   * 生成「每日推荐」：CF + 内容兜底 + 多样性打散。
   *
   * @param userId 目标用户（服务端为 license_key）
   * @param seenItemIds 该用户已听过的 ID，结果里要排除
   * @param limit 返回条数
   */
  recommend(userId: string, seenItemIds: Set<string>, limit = 20): RecommendResult[] {
    const exclude = (id: string) => seenItemIds.has(id)
    const raw = this.engine.recommend(userId, {
      limit: Math.max(limit * this.opts.recallMultiplier, 40),
      strategy: 'item-based',
      explain: true,
      excludeItemIds: [...seenItemIds],
    })
    // 冷启动：item-based 没东西时切 hybrid 拿热门兜底
    const pool = raw.length >= limit
      ? raw
      : [
          ...raw,
          ...this.engine.recommend(userId, {
            limit: limit * 3,
            strategy: 'hybrid',
            explain: true,
            excludeItemIds: [...seenItemIds, ...raw.map(r => r.itemId)],
          }),
        ]
    // 内容兜底：单用户本地库没有跨用户共现，CF/hybrid 都会是空。
    // 用用户喜欢的歌手/标签，从本地曲目元数据里召回未听过的同类曲目。
    const filled = pool.length >= limit ? pool : [...pool, ...this.contentFallback(userId, seenItemIds, limit - pool.length)]
    return this.diversify(filled, exclude, limit)
  }

  /**
   * 内容兜底：按用户已喜欢曲目的歌手/标签，召回本地曲库中未听过的同类曲目。
   * 解决「单用户本地库 CF 无共现信号 → 每日推荐永远空」的冷启动缺口。
   */
  private contentFallback(userId: string, seen: Set<string>, limit: number): { itemId: string; score: number; reasons?: { strategy?: string; explanation?: string }[] }[] {
    if (limit <= 0) return []
    const liked = this.likedByUser.get(userId) ?? new Set<string>()
    // 用户喜欢的歌手/标签集合
    const artists = new Set<string>()
    const tags = new Set<string>()
    for (const id of liked) {
      const m = this.meta.get(id)
      if (!m) continue
      if (m.artist) artists.add(m.artist)
      for (const t of m.tags) tags.add(t)
    }
    if (!artists.size && !tags.size) return []
    const out: { itemId: string; score: number; reasons?: { strategy?: string; explanation?: string }[] }[] = []
    for (const [id, m] of this.meta) {
      if (seen.has(id) || liked.has(id)) continue
      const artistHit = m.artist && artists.has(m.artist)
      const tagHit = m.tags.some(t => tags.has(t))
      if (!artistHit && !tagHit) continue
      const score = (artistHit ? 2 : 0) + (tagHit ? 1 : 0)
      out.push({
        itemId: id,
        score,
        reasons: [{ strategy: 'content-based', explanation: artistHit ? `和你喜欢的「${m.artist}」同类` : '符合你喜欢的风格' }],
      })
    }
    return out.sort((a, b) => b.score - a.score).slice(0, limit)
  }

  /**
   * 「相似歌曲」：刷到一首歌 → 类似的歌（抖音式连播）。
   * 用 session 推荐 + 内容相似度，保证每首触发曲都能出结果。
   */
  similar(seedItemId: string, seenItemIds: Set<string>, limit = 12): RecommendResult[] {
    const session = this.engine.recommendSession([seedItemId], {
      limit: limit * 3,
      sessionStrategy: 'similarity',
      similarityStrategy: 'content-based',
    })
    const exclude = (id: string) => id === seedItemId || seenItemIds.has(id)
    const pool = session.length
      ? session
      : this.engine.recommendSession([seedItemId], { limit: limit * 3 })
    // 内容兜底：以种子曲的歌手/标签召回同类（单用户本地库同样缺共现信号）
    const seedMeta = this.meta.get(seedItemId)
    const filled = pool.length >= limit ? pool : [...pool, ...this.similarByMeta(seedItemId, seedMeta, exclude, limit - pool.length)]
    return this.diversify(filled, exclude, limit)
  }

  /** 内容相似兜底：按种子曲的歌手/标签召回本地同类曲目 */
  private similarByMeta(
    seedId: string,
    seed: TrackMeta | undefined,
    exclude: (id: string) => boolean,
    limit: number,
  ): { itemId: string; score: number; reasons?: { strategy?: string; explanation?: string }[] }[] {
    if (limit <= 0 || !seed) return []
    const out: { itemId: string; score: number; reasons?: { strategy?: string; explanation?: string }[] }[] = []
    for (const [id, m] of this.meta) {
      if (id === seedId || exclude(id)) continue
      const artistHit = seed.artist && m.artist === seed.artist
      const tagHit = m.tags.some(t => seed.tags.includes(t))
      if (!artistHit && !tagHit) continue
      const score = (artistHit ? 2 : 0) + (tagHit ? 1 : 0)
      out.push({
        itemId: id,
        score,
        reasons: [{ strategy: 'content-based', explanation: artistHit ? `同歌手「${m.artist}」` : '风格相近' }],
      })
    }
    return out.sort((a, b) => b.score - a.score).slice(0, limit)
  }

  /** 多样性打散：同歌手/同标签间隔出现，避免连续刷屏 */
  private diversify(
    pool: { itemId: string; score: number; reasons?: { strategy?: string; explanation?: string; similarity?: number }[] }[],
    exclude: (id: string) => boolean,
    limit: number,
  ): RecommendResult[] {
    const out: RecommendResult[] = []
    const usedArtist = new Map<string, number>()
    const usedTag = new Map<string, number>()
    const sorted = [...pool].sort((a, b) => b.score - a.score)
    const toResult = (r: typeof sorted[number], fallbackReason: string): RecommendResult => {
      const m = this.meta.get(r.itemId)
      const reason = r.reasons?.[0]
      const sep = r.itemId.indexOf(':')
      const source = sep > 0 ? r.itemId.slice(0, sep) : undefined
      const songId = sep > 0 ? r.itemId.slice(sep + 1) : undefined
      return {
        itemId: r.itemId,
        score: Number(r.score.toFixed(3)),
        reason: reason?.explanation || fallbackReason,
        strategy: reason?.strategy || 'item-based',
        title: m?.title || undefined,
        artist: m?.artist || undefined,
        source,
        songId,
      }
    }
    for (const r of sorted) {
      if (out.length >= limit) break
      if (exclude(r.itemId)) continue
      const m = this.meta.get(r.itemId)
      // 同一歌手/标签最近 3 条里出现过就降权（不是直接丢弃，保证有得选）
      const window = this.opts.diversityWindow
      const tooHot = m && (
        (usedArtist.get(m.artist) ?? 0) > out.length - window ||
        m.tags.some(t => (usedTag.get(t) ?? 0) > out.length - window)
      )
      if (tooHot && sorted.length > limit) continue
      out.push(toResult(r, '基于你的收听口味'))
      if (m) {
        usedArtist.set(m.artist, out.length)
        for (const t of m.tags) usedTag.set(t, out.length)
      }
    }
    // 打散后不够数：把前面跳过的补回来（宁可重复标签，也不给空列表）
    if (out.length < limit) {
      for (const r of sorted) {
        if (out.length >= limit) break
        if (exclude(r.itemId) || out.some(x => x.itemId === r.itemId)) continue
        out.push(toResult(r, '为你精选'))
      }
    }
    return out
  }
}

/** 把「用户本地曲库快照」转成推荐交互信号（客户端直连模式用） */
export function signalsFromLibrary(
  userId: string,
  input: {
    favorites?: { itemId: string; addedAt: number }[]
    history?: { itemId: string; playedAt: number; playCount: number }[]
    dislikes?: string[]
  },
  now = Date.now(),
): RecommendInteraction[] {
  const out: RecommendInteraction[] = []
  for (const f of input.favorites ?? []) {
    out.push({ userId, itemId: f.itemId, weight: SIGNAL_WEIGHTS.favorite!, type: 'favorite', timestamp: f.addedAt })
  }
  for (const h of input.history ?? []) {
    const weight = SIGNAL_WEIGHTS.play! * Math.min(h.playCount || 1, 10)
    out.push({ userId, itemId: h.itemId, weight, type: 'play', timestamp: h.playedAt })
  }
  for (const id of input.dislikes ?? []) {
    out.push({ userId, itemId: id, weight: SIGNAL_WEIGHTS.dislike!, type: 'dislike', timestamp: now })
  }
  return out
}

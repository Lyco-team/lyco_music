/**
 * 歌单推荐排序（纯函数，零依赖，双端共享）。
 *
 * 输入：用户口味（从收藏/历史的歌手频次提取的 top 关键词）+ 搜索来的候选歌单。
 * 输出：按「口味匹配度 × 热度 × 新鲜度」重排后的歌单。
 *
 * 与单曲 CF 的区别：歌单是「内容对象」，没有协同过滤矩阵，但可以用用户口味
 * 关键词去匹配歌单名/创建者，再叠加热度与随机打散，做到「随口味变化」。
 */
import { type EngineOptions, DEFAULT_ENGINE_OPTIONS } from './engine.js'

/** 一个候选歌单（结构兼容 core 的 WyPlaylistBrief，避免反向依赖） */
export interface PlaylistCandidate {
  id: string
  name: string
  cover: string
  trackCount: number
  playCount: number
  creator?: string
  /** 搜索命中的关键词（用于归因） */
  keyword?: string
}

/** 口味关键词及其权重（来自用户收藏/历史的歌手频次） */
export interface TasteKeyword {
  keyword: string
  weight: number
}

/** 排序后的歌单（带可解释理由） */
export interface RankedPlaylist extends PlaylistCandidate {
  score: number
  reason: string
}

/** 归一化到 [0,1]：用该批候选的最大 playCount 做基准（相对热度，不依赖全局数据） */
function hotness(p: PlaylistCandidate, maxPlay: number): number {
  if (maxPlay <= 0) return 0
  return Math.min(1, Math.log1p(Math.max(0, p.playCount)) / Math.log1p(maxPlay))
}

/**
 * 关键词与歌单的文本匹配度。
 * 命中歌单名权重更高（1.0），命中创建者 0.5；多个关键词命中累加。
 */
function matchScore(p: PlaylistCandidate, tastes: TasteKeyword[]): { score: number; hits: string[] } {
  const name = String(p.name ?? '').toLowerCase()
  const creator = String(p.creator ?? '').toLowerCase()
  let score = 0
  const hits: string[] = []
  for (const { keyword, weight } of tastes) {
    const k = keyword.toLowerCase().trim()
    if (!k) continue
    if (name.includes(k)) {
      score += weight
      hits.push(keyword)
    } else if (creator && creator.includes(k)) {
      score += weight * 0.5
      hits.push(keyword)
    }
  }
  // 歌单名命中的关键词若来自搜索词兜底（keyword 字段），给基础分避免全 0
  if (score === 0 && p.keyword && name.includes(p.keyword.toLowerCase())) {
    score += 0.3
    hits.push(p.keyword)
  }
  return { score, hits }
}

/**
 * 对候选歌单重排。
 * @param candidates 搜索来的候选（可能多关键词去重后合并）
 * @param tastes 用户口味关键词
 * @param limit 返回条数
 * @param opts 算法参数（时间衰减等；歌单暂无时间戳，热度和匹配为主）
 */
export function rankPlaylists(
  candidates: PlaylistCandidate[],
  tastes: TasteKeyword[],
  limit: number,
  opts: Partial<EngineOptions> = DEFAULT_ENGINE_OPTIONS,
): RankedPlaylist[] {
  if (!candidates.length) return []
  const maxPlay = Math.max(...candidates.map(p => p.playCount ?? 0))
  const maxTaste = Math.max(1, ...tastes.map(t => t.weight))

  const scored = candidates.map(p => {
    const { score: match, hits } = matchScore(p, tastes)
    const normalizedMatch = maxTaste > 0 ? match / maxTaste : 0
    const hot = hotness(p, maxPlay)
    // 口味匹配 0.7 + 热度 0.3；全无口味时纯按热度（冷启动兜底）
    const score = tastes.length ? normalizedMatch * 0.7 + hot * 0.3 : hot
    const reason = hits.length
      ? `匹配你喜欢的「${hits.slice(0, 2).join('、')}」`
      : hot > 0.6 ? '热门歌单' : '为你推荐'
    return { ...p, score: Number(score.toFixed(3)), reason }
  })

  // 按分数降序，同分按热度降序（稳定且可预期）
  scored.sort((a, b) => b.score - a.score || (b.playCount ?? 0) - (a.playCount ?? 0))

  // 多样性打散：同一创建者窗口内不重复（窗口 = 配置的 diversityWindow）
  const window = opts.diversityWindow ?? DEFAULT_ENGINE_OPTIONS.diversityWindow
  const seenCreator = new Map<string, number>()
  const out: RankedPlaylist[] = []
  for (const p of scored) {
    if (out.length >= limit) break
    const creator = (p.creator ?? '').toLowerCase()
    // 上次出现的下标；-1 表示从未出现。最近 window 条内出现过就跳过
    const last = seenCreator.get(creator) ?? -1
    if (creator && last >= 0 && out.length - last <= window) continue
    out.push(p)
    if (creator) seenCreator.set(creator, out.length)
  }
  // 打散后不够数：按分数补齐（宁可重复创建者也不给空列表）
  if (out.length < limit) {
    for (const p of scored) {
      if (out.length >= limit) break
      if (out.some(x => x.id === p.id)) continue
      out.push(p)
    }
  }
  return out
}

/**
 * 从用户曲库（收藏 + 历史）提取口味关键词（歌手频次 → 权重）。
 * 纯函数，桌面/移动共享，避免两端各写一份频次统计。
 */
export function extractTastes(
  songs: { singer?: string; artist?: string; playCount?: number }[],
  limit = 6,
): TasteKeyword[] {
  const freq = new Map<string, number>()
  for (const s of songs) {
    const name = String(s.singer || s.artist || '').trim()
    if (!name) continue
    freq.set(name, (freq.get(name) ?? 0) + 1 + Math.min(10, Math.max(0, (s.playCount ?? 1) - 1)) * 0.1)
  }
  return [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([keyword, weight]) => ({ keyword, weight }))
}

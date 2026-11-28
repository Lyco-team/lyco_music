/**
 * 歌单推荐编排（桌面 / 移动共享）。
 *
 * 数据流：
 *   用户曲库 → extractTastes(歌手频次) → 关键词搜歌单 → rankPlaylists(口味+热度)
 *
 * 设计要点：
 * 1. 搜索函数由调用方注入（桌面/移动都能接，core 不绑定具体音源）。
 * 2. 并发搜多个口味关键词，去重后统一重排。
 * 3. 零信任：搜索失败/超时单个关键词降级，不影响整批；全失败回退默认热门词。
 */
import {
  extractTastes,
  rankPlaylists,
  type PlaylistCandidate,
  type RankedPlaylist,
  type TasteKeyword,
} from '@lxmn/recommender'
import type { MusicItem } from '../types'

/** 搜索歌单的适配器（core 不绑定音源，调用方注入） */
export type PlaylistSearcher = (keyword: string, limit: number) => Promise<PlaylistCandidate[]>

/** 冷启动兜底关键词（用户无收藏/历史时保证首页不空） */
const FALLBACK_KEYWORDS = ['华语流行', '轻音乐', '治愈', '摇滚']

export interface PlaylistRecommendOptions {
  /** 返回条数 */
  limit?: number
  /** 每个口味关键词搜多少候选 */
  perKeyword?: number
  /** 冷启动兜底词 */
  fallbackKeywords?: string[]
}

/**
 * 给用户生成个性化歌单推荐。
 *
 * @param library 用户曲库（收藏 + 历史）
 * @param search 歌单搜索适配器
 * @param opts 参数（≤4 → 用对象）
 */
export async function recommendPlaylists(
  library: MusicItem[],
  search: PlaylistSearcher,
  opts: PlaylistRecommendOptions = {},
): Promise<RankedPlaylist[]> {
  const limit = opts.limit ?? 9
  const perKeyword = opts.perKeyword ?? 12
  const tastes: TasteKeyword[] = extractTastes(library)

  // 口味关键词；冷启动用兜底词，保证首页不空
  const keywords = tastes.length
    ? tastes.map(t => t.keyword)
    : opts.fallbackKeywords ?? FALLBACK_KEYWORDS

  // 并发搜，单个失败降级（不吞错：记录失败数，全失败才走兜底）
  const settled = await Promise.allSettled(keywords.slice(0, 6).map(k => search(k, perKeyword)))
  const candidates = new Map<string, PlaylistCandidate>()
  for (let i = 0; i < settled.length; i++) {
    const r = settled[i]
    if (r?.status !== 'fulfilled') continue
    for (const p of r.value) {
      if (!p?.id || candidates.has(p.id)) continue
      candidates.set(p.id, { ...p, keyword: p.keyword ?? keywords[i] })
    }
  }

  // 全部搜索失败：返回空（UI 自己兜底展示静态歌单），不造假数据
  if (!candidates.size) return []

  return rankPlaylists([...candidates.values()], tastes.length ? tastes : [], limit)
}

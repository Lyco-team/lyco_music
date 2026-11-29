/**
 * 全网探索编排（桌面 / 移动共享）。
 *
 * 数据源：网易云官方榜（新歌榜/热歌榜/飙升榜等，见 WY_BOARDS）。
 * 榜单抓取函数由调用方注入（core 不绑定音源），抓到的曲目作为「内容池」：
 *   1. 单独展示「新歌速递 · 全网探索」区块
 *   2. 注入推荐引擎的 meta（让 CF/内容兜底能推荐库外新歌）
 */
import {
  rankDiscovery,
  extractTastes,
  type DiscoverySource,
  type DiscoveredTrack,
} from '@lxmn/recommender'
import type { MusicItem } from '../types'

/** 榜单来源定义（id 对应 WY_BOARDS，core 不硬编码具体 id → 调用方注入） */
export interface BoardSource {
  id: string
  name: string
  kind: DiscoverySource['kind']
}

/** 榜单抓取适配器（调用方注入 fetchWyPlaylist） */
export type BoardFetcher = (id: string) => Promise<{ name: string; tracks: MusicItem[] }>

/**
 * 探索内容池默认榜单：**全部 18 个**网易云官方榜。
 *
 * id 与内核 WY_BOARDS 一一对应（单一事实来源，桌面/移动共用，不各写一份）。
 * kind：new=新歌/原创（冷启动加权）/ rising=飙升 / hot=热歌及各曲风。
 * 完整性由测试保证（DISCOVERY_BOARDS 必须覆盖 WY_BOARDS 全部 id）。
 */
export const DISCOVERY_BOARDS: readonly BoardSource[] = [
  { id: '3778678', name: '热歌榜', kind: 'hot' },
  { id: '19723756', name: '飙升榜', kind: 'rising' },
  { id: '3779629', name: '新歌榜', kind: 'new' },
  { id: '2884035', name: '原创榜', kind: 'new' },
  { id: '991319590', name: '说唱榜', kind: 'hot' },
  { id: '5059642708', name: '国风榜', kind: 'hot' },
  { id: '71385702', name: 'ACG 榜', kind: 'hot' },
  { id: '1978921795', name: '电音榜', kind: 'hot' },
  { id: '71384707', name: '古典榜', kind: 'hot' },
  { id: '745956260', name: '韩语榜', kind: 'hot' },
  { id: '5059644681', name: '日语榜', kind: 'hot' },
  { id: '2809513713', name: '欧美热歌榜', kind: 'hot' },
  { id: '60198', name: '美国 Billboard 榜', kind: 'hot' },
  { id: '180106', name: 'UK 排行榜周榜', kind: 'hot' },
  { id: '60131', name: '日本 Oricon 榜', kind: 'hot' },
  { id: '5059633707', name: '摇滚榜', kind: 'hot' },
  { id: '5059661515', name: '民谣榜', kind: 'hot' },
  { id: '6723173524', name: '网络热歌榜', kind: 'hot' },
]

export interface DiscoveryOptions {
  limit?: number
  /** 并发抓取超时保护（毫秒） */
  timeoutMs?: number
}

/**
 * 并发受限的 map：同时最多 limit 个任务在跑，失败不中断其它任务。
 * 18 个榜一次性并发请求容易触发限流，分批更稳。
 */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (t: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length)
  let cursor = 0
  async function worker(): Promise<void> {
    while (cursor < items.length) {
      const idx = cursor++
      const item = items[idx] as T
      try {
        results[idx] = { status: 'fulfilled', value: await fn(item) }
      } catch (e) {
        results[idx] = { status: 'rejected', reason: e }
      }
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker())
  await Promise.all(workers)
  return results
}

/**
 * 拉取榜单曲目并按口味排序，返回可播放的探索曲目。
 * 单个榜单失败降级（不吞错：其它榜单仍可用），全失败返回空。
 */
export async function discoverTracks(
  boards: readonly BoardSource[],
  fetchBoard: BoardFetcher,
  library: MusicItem[],
  opts: DiscoveryOptions = {},
): Promise<DiscoveredTrack[]> {
  const limit = opts.limit ?? 36
  // 并发上限：18 个榜分批抓，避免一次性打爆接口触发限流
  const settled = await mapLimit(boards, 6, async b => {
    const r = await fetchBoard(b.id)
    return { id: b.id, name: r.name || b.name, kind: b.kind,
      tracks: r.tracks.map(t => ({
        itemId: `${t.source}:${t.songmid ?? t.id}`,
        title: t.name,
        artist: t.singer || t.artist || '',
      })) } as DiscoverySource
  })
  const sources = settled.filter((r): r is PromiseFulfilledResult<DiscoverySource> => r.status === 'fulfilled').map(r => r.value)
  if (!sources.length) return []

  const tastes = extractTastes(library)
  return rankDiscovery(
    sources,
    tastes.map(t => t.keyword),
    [],
    limit,
  )
}

/**
 * 从探索结果构造可播放的 MusicItem（榜单曲目自带完整元数据，直接可用）。
 */
export function toDiscoveryItems(tracks: DiscoveredTrack[]): MusicItem[] {
  return tracks.map(t => {
    const sep = t.itemId.indexOf(':')
    const source = (sep > 0 ? t.itemId.slice(0, sep) : 'wy') as MusicItem['source']
    const songId = sep > 0 ? t.itemId.slice(sep + 1) : t.itemId
    return {
      source,
      id: songId,
      songmid: songId,
      name: t.title,
      singer: t.artist,
      reason: t.reason,
      recommendStrategy: 'discovery',
    } as MusicItem
  })
}

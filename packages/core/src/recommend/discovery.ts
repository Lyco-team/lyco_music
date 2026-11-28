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

export interface DiscoveryOptions {
  limit?: number
  /** 并发抓取超时保护（毫秒） */
  timeoutMs?: number
}

/**
 * 拉取榜单曲目并按口味排序，返回可播放的探索曲目。
 * 单个榜单失败降级（不吞错：其它榜单仍可用），全失败返回空。
 */
export async function discoverTracks(
  boards: BoardSource[],
  fetchBoard: BoardFetcher,
  library: MusicItem[],
  opts: DiscoveryOptions = {},
): Promise<DiscoveredTrack[]> {
  const limit = opts.limit ?? 12
  const settled = await Promise.allSettled(boards.map(async b => {
    const r = await fetchBoard(b.id)
    return { id: b.id, name: r.name || b.name, kind: b.kind,
      tracks: r.tracks.map(t => ({
        itemId: `${t.source}:${t.songmid ?? t.id}`,
        title: t.name,
        artist: t.singer || t.artist || '',
      })) } as DiscoverySource
  }))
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

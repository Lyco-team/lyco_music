import { audiusComments } from '../comments'
/**
 * Audius（au）公开授权音源。
 *
 * Audius 官方开放 REST API（无需密钥/登录、HTTPS 直连、支持 CORS）：
 *   搜索  https://discoveryprovider.audius.co/v1/tracks/search?query=...&app_name=lyco_music
 *   取流  https://discoveryprovider.audius.co/v1/tracks/<id>/stream?app_name=lyco_music
 *
 * 仅用于独立音乐人公开授权的完整正版曲目，严禁任何会员/DRM 绕过。
 */
import type { LyricInfo, MusicItem, MusicSource, MusicUrlInfo, PicInfo, Quality, SearchResult } from '../../types'
import { getPlatform } from '../../registry'
import { registerSource, setSupportQuality } from '../registry'

const API_BASE = 'https://discoveryprovider.audius.co/v1'
const APP_NAME = 'lyco_music'

interface AudiusArtwork {
  '150x150'?: string
  '480x480'?: string
  '1000x1000'?: string
}

interface AudiusTrack {
  id?: string
  title?: string
  duration?: number
  is_streamable?: boolean
  is_stream_gated?: boolean
  artwork?: AudiusArtwork | null
  user?: { name?: string; handle?: string }
  permalink?: string
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '00:00'
  const total = Math.floor(seconds)
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

/** Audius 原始条目 -> 内核 MusicItem（跳过受门控或不可流式播放的曲目） */
export function handleAuSearchItem(raw: unknown): MusicItem | null {
  const t = raw as AudiusTrack | undefined
  if (!t?.id || !t.title) return null
  if (t.is_streamable === false || t.is_stream_gated === true) return null
  const pic = t.artwork?.['480x480'] ?? t.artwork?.['1000x1000'] ?? t.artwork?.['150x150'] ?? ''
  return {
    id: String(t.id),
    songmid: String(t.id),
    name: String(t.title),
    singer: String(t.user?.name || t.user?.handle || 'Unknown'),
    albumName: '',
    source: 'au',
    interval: formatDuration(Number(t.duration ?? 0)),
    picUrl: pic,
    qualitys: { '320k': {}, '128k': {} },
    permalink: typeof t.permalink === 'string' ? t.permalink : '',
  }
}

async function getMusicUrl(songInfo: MusicItem, quality: Quality): Promise<MusicUrlInfo> {
  const id = String(songInfo.songmid ?? songInfo.id ?? '').trim()
  if (!id) throw new Error('[lxmn/au] 缺少 Audius 曲目 ID')
  const url = `${API_BASE}/tracks/${encodeURIComponent(id)}/stream?app_name=${APP_NAME}`
  return {
    url,
    quality: quality === '128k' ? '128k' : '320k',
    type: 'mp3',
  }
}

async function getLyric(): Promise<LyricInfo> {
  throw new Error('[lxmn/au] Audius 暂不提供歌词')
}

async function getPic(songInfo: MusicItem): Promise<PicInfo> {
  return { url: typeof songInfo.picUrl === 'string' ? songInfo.picUrl : '' }
}

export const auSource: MusicSource = {
  getComments: audiusComments,
  id: 'au',
  name: 'Audius 公开库',
  getMusicUrl,
  getLyric,
  getPic,

  async musicSearch(keyword: string, page: number, limit: number): Promise<SearchResult> {
    const { http } = getPlatform()
    const query = new URLSearchParams({
      query: keyword,
      app_name: APP_NAME,
      limit: String(Math.min(Math.max(limit, 1), 25)),
    })
    const res = await http.request({
      url: `${API_BASE}/tracks/search?${query.toString()}`,
      method: 'GET',
      timeout: 10000,
    })
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error(`[lxmn/au] search HTTP ${res.statusCode}`)
    }
    const parsed = JSON.parse(res.body) as { data?: unknown[] }
    const list: MusicItem[] = []
    for (const raw of parsed.data ?? []) {
      const item = handleAuSearchItem(raw)
      if (item) list.push(item)
    }
    return {
      list,
      total: list.length,
      limit,
      page,
      source: 'au',
      allPage: 1,
    }
  },

  getMusicDetailPageUrl(songInfo: MusicItem): string {
    const permalink = typeof songInfo.permalink === 'string' ? songInfo.permalink : ''
    return permalink ? `https://audius.co${permalink}` : 'https://audius.co'
  },
}

export function installAuSource(): void {
  registerSource('au', auSource)
  setSupportQuality('au', ['320k', '128k'])
}

export { API_BASE as AU_API_BASE }

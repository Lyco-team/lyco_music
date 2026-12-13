/**
 * Apple iTunes / Music 官方公开试听源（it）。
 *
 * 使用 Apple 官方公开的 iTunes Search API（无需登录或凭据，支持 HTTPS 与 CORS）：
 *   https://itunes.apple.com/search?term=...&entity=song&limit=...
 *
 * 合规铁律：
 * - iTunes 公开接口只提供 30 秒官方正版试听片段（audio-ssl.itunes.apple.com）；
 * - getMusicUrl 必须始终返回 `isPreview: true` 与明确的 `previewReason`，
 *   绝不把 30 秒试听伪装成完整版；
 * - 在自动回退中只作为最后兜底：当且仅当所有完整音源（网易云/酷我/酷狗/咪咕/Audius）
 *   均无法提供完整正版流时才回落到本源，并保持严格艺人/标题/版本/时长防串歌校验。
 */
import type { LyricInfo, MusicItem, MusicSource, MusicUrlInfo, PicInfo, Quality, SearchResult } from '../../types'
import { getPlatform } from '../../registry'
import { registerSource, setSupportQuality } from '../registry'

const SEARCH_API = 'https://itunes.apple.com/search'
const PREVIEW_REASON = 'Apple Music / iTunes 官方 30 秒试听片段，完整版需对应平台会员或授权'

interface ItunesTrack {
  trackId?: number
  trackName?: string
  artistName?: string
  collectionName?: string
  collectionId?: number
  trackTimeMillis?: number
  previewUrl?: string
  artworkUrl100?: string
  trackViewUrl?: string
}

function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '00:00'
  const total = Math.round(ms / 1000)
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

function upgradeArtwork(url?: string): string {
  if (!url) return ''
  return url.replace(/\/100x100bb\.(jpe?g|png|webp)$/i, '/600x600bb.$1').replace(/^http:\/\//i, 'https://')
}

/** iTunes 搜索结果条目 -> MusicItem（无官方试听直链的条目直接跳过） */
export function handleItSearchItem(raw: unknown): MusicItem | null {
  const t = raw as ItunesTrack | undefined
  if (!t?.trackId || !t.trackName || !t.previewUrl) return null
  return {
    id: String(t.trackId),
    songmid: String(t.trackId),
    name: String(t.trackName),
    singer: String(t.artistName ?? ''),
    albumName: String(t.collectionName ?? ''),
    albumId: t.collectionId ? String(t.collectionId) : '',
    source: 'it',
    interval: formatMs(Number(t.trackTimeMillis ?? 0)),
    picUrl: upgradeArtwork(t.artworkUrl100),
    previewUrl: String(t.previewUrl).replace(/^http:\/\//i, 'https://'),
    detailUrl: typeof t.trackViewUrl === 'string' ? t.trackViewUrl : '',
    qualitys: { '128k': {} },
  }
}

async function getMusicUrl(songInfo: MusicItem, _quality: Quality): Promise<MusicUrlInfo> {
  const preview = typeof songInfo.previewUrl === 'string' ? songInfo.previewUrl.trim() : ''
  if (!preview || !/^https?:\/\//i.test(preview)) {
    throw new Error('[lxmn/it] Apple 试听缺少有效官方试听地址')
  }
  return {
    url: preview.replace(/^http:\/\//i, 'https://'),
    quality: '128k',
    type: 'm4a',
    isPreview: true,
    previewDuration: 30,
    previewReason: PREVIEW_REASON,
  }
}

async function getLyric(): Promise<LyricInfo> {
  throw new Error('[lxmn/it] Apple 试听暂不提供歌词')
}

async function getPic(songInfo: MusicItem): Promise<PicInfo> {
  return { url: typeof songInfo.picUrl === 'string' ? songInfo.picUrl : '' }
}

export const itSource: MusicSource = {
  id: 'it',
  name: 'Apple 试听',
  getMusicUrl,
  getLyric,
  getPic,

  async musicSearch(keyword: string, page: number, limit: number): Promise<SearchResult> {
    const { http } = getPlatform()
    const query = new URLSearchParams({
      term: keyword,
      entity: 'song',
      media: 'music',
      limit: String(Math.min(Math.max(limit, 1), 25)),
    })
    const res = await http.request({
      url: `${SEARCH_API}?${query.toString()}`,
      method: 'GET',
      timeout: 10000,
    })
    if (res.statusCode !== 200) throw new Error(`[lxmn/it] search HTTP ${res.statusCode}`)
    const parsed = JSON.parse(res.body) as { results?: unknown[] }
    const list: MusicItem[] = []
    for (const raw of parsed.results ?? []) {
      const item = handleItSearchItem(raw)
      if (item) list.push(item)
    }
    return {
      list,
      total: list.length,
      limit,
      page,
      source: 'it',
      allPage: 1,
    }
  },

  getMusicDetailPageUrl(songInfo: MusicItem): string {
    return typeof songInfo.detailUrl === 'string' && songInfo.detailUrl
      ? songInfo.detailUrl
      : 'https://music.apple.com/'
  },
}

export function installItSource(): void {
  registerSource('it', itSource)
  setSupportQuality('it', ['128k'])
}

export { SEARCH_API as IT_SEARCH_API, PREVIEW_REASON as IT_PREVIEW_REASON }

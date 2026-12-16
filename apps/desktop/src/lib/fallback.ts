/**
 * 桌面/网页端多源取流兜底
 *
 * 优先级（严格遵守授权、防串歌、透明展示实际来源）：
 *   1. 原音源内置官方实现（含降档）；
 *   2. 用户显式导入或校验过的 LX 音源脚本池（若已启用）；
 *   3. 跨源搜索同录音完整版（网易云 / 酷我 / 咪咕 / 酷狗 / Audius）；
 *   4. 若全部完整音源均无正版可播流，才回落到合法试听片段（先用平台官方试听，最后试 Apple 官方 30s 试听），
 *      并始终标记 `isPreview: true`，绝不拿试听或混音冒充完整原版。
 */
import {
  FallbackError,
  PREVIEW_ONLY_SOURCES,
  fallbackKeyword,
  getSource,
  hasSource,
  isUnplayableMessage,
  pickBestMatch,
  qualityOrder,
  sourceDisplayName,
  summarizeSourceError,
  toMusicInfo,
  type MusicItem,
  type MusicUrlInfo,
  type Quality,
  type SourceAttempt,
  type SourceId,
} from '@lxmn/core'
import { subscription } from './subscription'
import { sourcePool } from './source-pool'

export { normTitle, normSinger, pickBestMatch, fallbackKeyword, FallbackError } from '@lxmn/core'

const DEFAULT_FULL_SOURCES: SourceId[] = ['wy', 'kw', 'mg', 'kg', 'au']
const DEFAULT_PREVIEW_SOURCES: SourceId[] = ['it']

async function candidateSources(
  exclude: SourceId | undefined,
  avoid: ReadonlySet<SourceId>,
): Promise<{ fullSources: SourceId[]; previewSources: SourceId[] }> {
  const usable = (id: SourceId): boolean => id !== exclude && !avoid.has(id) && hasSource(id)
  const previewSources = DEFAULT_PREVIEW_SOURCES.filter(usable)
  try {
    const status = await subscription.status()
    if (status.state !== 'active') {
      return { fullSources: DEFAULT_FULL_SOURCES.filter(usable), previewSources }
    }
    const ranked = status.sources
      .filter(s => s.enabled !== false && !PREVIEW_ONLY_SOURCES.has(s.id as SourceId))
      .map((s, i) => ({ id: s.id as SourceId, order: s.order ?? 100 + i }))
      .filter(s => usable(s.id))
      .sort((a, b) => a.order - b.order)
      .map(s => s.id)
    const merged = [...ranked, ...DEFAULT_FULL_SOURCES.filter(id => !ranked.includes(id) && usable(id))]
    return { fullSources: merged.length ? merged : DEFAULT_FULL_SOURCES.filter(usable), previewSources }
  } catch {
    return { fullSources: DEFAULT_FULL_SOURCES.filter(usable), previewSources }
  }
}

export interface FallbackOutcome {
  info: MusicUrlInfo
  /** 实际播放的曲目（串源后与请求的不同） */
  item: MusicItem
  /** 是否发生了串源 */
  switched: boolean
  /** 逐源尝试与失败原因记录 */
  attempts: SourceAttempt[]
}

export async function resolveWithFallback(
  item: MusicItem,
  quality: Quality,
  opts: {
    fullOnly?: boolean
    allowCrossSource?: boolean
    exclude?: SourceId
    excludeReason?: 'trial' | 'failed'
    avoid?: SourceId[]
  } = {},
): Promise<FallbackOutcome> {
  const skip = opts.exclude
  const avoid = new Set<SourceId>(opts.avoid ?? [])
  const excludeReason = opts.excludeReason ?? 'trial'
  const attempts: SourceAttempt[] = []

  if (opts.fullOnly && PREVIEW_ONLY_SOURCES.has(item.source)) {
    throw new FallbackError('该来源无完整版本，请切换其他来源。', [], null)
  }
  if (item.source === 'local') {
    const info = await getSource('local').getMusicUrl(item, quality)
    attempts.push({
      source: 'local',
      label: sourceDisplayName('local'),
      status: 'full',
      matchedTitle: item.name,
      matchedArtist: item.singer,
    })
    return { info, item, switched: false, attempts }
  }

  let lastErr: unknown =
    excludeReason === 'failed'
      ? new Error('[lxmn/fallback] 该歌曲在当前音源不可播放，其他音源也未找到可播版本')
      : new Error('[lxmn/fallback] 跳过仅提供试听片段的音源')
  let previewCandidate: FallbackOutcome | null = null

  if (skip !== item.source) {
    let directFailure: FallbackError | undefined
    try {
      const info = await getSource(item.source).getMusicUrl(item, quality)
      if (!info.isPreview) {
        attempts.push({
          source: item.source,
          label: sourceDisplayName(item.source),
          status: 'full',
          matchedTitle: item.name,
          matchedArtist: item.singer,
          matchedDuration: String(item.interval ?? ''),
        })
        return { info, item, switched: false, attempts }
      }
      attempts.push({
        source: item.source,
        label: sourceDisplayName(item.source),
        status: 'preview',
        reason: info.previewReason || '仅提供试听片段',
        matchedTitle: item.name,
        matchedArtist: item.singer,
        matchedDuration: String(item.interval ?? ''),
      })
      previewCandidate = { info, item, switched: false, attempts: [...attempts] }
      lastErr = new Error('[lxmn/fallback] 当前音源仅提供试听片段')
      if (!opts.fullOnly && opts.allowCrossSource === false) return { ...previewCandidate, attempts }
    } catch (e) {
      lastErr = e
      const message = e instanceof Error ? e.message : String(e)
      attempts.push({
        source: item.source,
        label: sourceDisplayName(item.source),
        status: 'failed',
        reason: summarizeSourceError(e),
      })
      const transient = /timeout|timed out|failed to fetch|network|超时|频控|限流|HTTP (429|5\d\d)/i.test(message)
      if (!opts.fullOnly && (opts.allowCrossSource === false || (!transient && !isUnplayableMessage(message)))) {
        directFailure = new FallbackError(message, attempts, e)
      }
    }

    // 第二层：用户已授权导入的 LX 脚本池（仅当池内存在脚本时才尝试，不自动下载未审核远程脚本）
    if (sourcePool.list().some(s => s.enabled)) {
      try {
        const pooled = await sourcePool.getMusicUrl(item.source, toMusicInfo(item), quality)
        attempts.push({
          source: item.source,
          label: `${sourceDisplayName(item.source)} (自定义脚本)`,
          status: 'full',
          matchedTitle: item.name,
          matchedArtist: item.singer,
        })
        return {
          info: { url: pooled.url, quality, type: 'mp3' },
          item,
          switched: false,
          attempts,
        }
      } catch {
        // 脚本池不可用，继续走跨源正版查找
      }
    }
    if (directFailure) throw directFailure
  } else {
    attempts.push({
      source: item.source,
      label: sourceDisplayName(item.source),
      status: 'skipped',
      reason: excludeReason === 'failed' ? '已跳过失败源' : '已跳过试听源',
    })
  }

  if (opts.allowCrossSource === false) {
    if (opts.fullOnly && previewCandidate) throw new FallbackError('当前来源暂无完整版本，请换源。', attempts, lastErr)
    if (!opts.fullOnly && previewCandidate) return { ...previewCandidate, attempts }
    const msg = lastErr instanceof Error ? lastErr.message : String(lastErr)
    throw new FallbackError(msg, attempts, lastErr)
  }

  const keyword = fallbackKeyword(item)
  // An album and its separately released single can have different availability.
  // Keep the original queue item and comments. Never substitute a clip or a cover.
  if (item.source === 'wy' && skip !== 'wy' && !avoid.has('wy') && item.singer && typeof item.interval === 'string' &&
      /^\d+:\d{2}$/.test(item.interval || '') && !/^0+:00$/.test(item.interval)) {
    const wy = getSource('wy')
    const fold = (text: string) => text.normalize('NFKC').trim().toLowerCase()
    const seen = new Set([String(item.songmid ?? item.id)])
    try {
      const found = await wy.musicSearch?.(keyword, 1, 20)
      const otherEditions = (found?.list ?? []).filter(track => {
        const id = String(track.songmid ?? track.id)
        if (track.source !== 'wy' || !/^\d+$/.test(id) || seen.has(id) ||
            track.interval !== item.interval || fold(track.name) !== fold(item.name) ||
            fold(track.singer) !== fold(item.singer)) return false
        seen.add(id)
        return true
      }).slice(0, 2)
      if (otherEditions.length) {
        const probes = otherEditions.map(async track => {
          const info = await wy.getMusicUrl(track, quality)
          if (info.isPreview || !/^https?:\/\//i.test(info.url)) throw new Error('Incomplete stream')
          return { info, item: track }
        })
        let result = await Promise.any(probes)
        // Give a slower, higher-quality edition a short chance to finish.
        if (probes.length > 1 && qualityOrder.indexOf(result.info.quality) > qualityOrder.indexOf(quality)) {
          const settled = await Promise.race([
            Promise.allSettled(probes),
            new Promise<null>(resolve => setTimeout(() => resolve(null), 600)),
          ])
          for (const response of settled ?? []) {
            if (response.status === 'fulfilled' &&
                qualityOrder.indexOf(response.value.info.quality) < qualityOrder.indexOf(result.info.quality)) {
              result = response.value
            }
          }
        }
        attempts.push({source:'wy', label:sourceDisplayName('wy'), status:'full',
          matchedTitle:result.item.name, matchedArtist:result.item.singer})
        return { ...result, switched:true, attempts }
      }
    } catch { /* Continue with the other providers. */ }
  }
  const { fullSources, previewSources } = await candidateSources(item.source, avoid)

  // 并行查找候选歌曲，按原优先级逐个取流，避免并行触发播放计费。
  const findRecording = async (id: SourceId) => {
    const source = getSource(id)
    if (!source.musicSearch) return null
    const found = await source.musicSearch(keyword, 1, 15)
    const match = pickBestMatch(item, found.list, avoid)
    if (match || id !== 'mg') return match
    const feat = item.name.match(/^(.+?)\s*[(（](?:feat\.?|featuring|ft\.?)\s+([^）)]+)[）)]$/i)
    if (!feat) return null
    const artist = item.singer.split(/[（(]/)[0]?.trim()
    if (!artist) return null
    const alternate = await source.musicSearch([artist, feat[2], feat[1]].join(' '), 1, 15)
    return pickBestMatch(item, alternate.list, avoid)
  }
  const searches = new Map(fullSources.map(id => [id, findRecording(id).then(
    match => ({ match }), (error: unknown) => ({ error }),
  )] as const))
  const probeSource = async (
    id: SourceId,
  ): Promise<{ kind: 'full' | 'preview'; outcome: FallbackOutcome } | null> => {
    const source = getSource(id)
    if (!source.musicSearch) return null
    try {
      const result = await searches.get(id)
      if (result && 'error' in result) throw result.error
      const match = result ? result.match : await findRecording(id)
      if (!match) {
        attempts.push({
          source: id,
          label: sourceDisplayName(id),
          status: 'failed',
          reason: '未找到同录音正版匹配',
        })
        return null
      }
      let info: MusicUrlInfo | undefined
      let originalError: unknown
      try { info = await getSource(match.source).getMusicUrl(match, quality) }
      catch (e) { originalError = e }
      let viaScript = false
      if ((!info || info.isPreview) && !PREVIEW_ONLY_SOURCES.has(id) && sourcePool.list().some(s => s.enabled)) {
        try {
          const resolved = await sourcePool.getMusicUrl(match.source, toMusicInfo(match), quality, { timeoutMs: 3500 })
          if (/^https:\/\//i.test(resolved.url)) {
            info = { url: resolved.url, quality }
            viaScript = true
          }
        } catch { /* Keep looking for a complete recording. */ }
      }
      if (!info) throw originalError || new Error('暂无可播放版本')
      if (!info.isPreview) {
        attempts.push({
          source: id,
          label: sourceDisplayName(id) + (viaScript ? ' · LX' : ''),
          status: 'full',
          matchedTitle: match.name,
          matchedArtist: match.singer,
          matchedDuration: String(match.interval ?? ''),
        })
        return { kind: 'full', outcome: { info, item: match, switched: true, attempts } }
      }
      attempts.push({
        source: id,
        label: sourceDisplayName(id),
        status: 'preview',
        reason: info.previewReason || '仅提供试听片段',
        matchedTitle: match.name,
        matchedArtist: match.singer,
        matchedDuration: String(match.interval ?? ''),
      })
      return { kind: 'preview', outcome: { info, item: match, switched: true, attempts: [...attempts] } }
    } catch (e) {
      attempts.push({
        source: id,
        label: sourceDisplayName(id),
        status: 'failed',
        reason: summarizeSourceError(e),
      })
      return null
    }
  }

  for (const id of fullSources) {
    const res = await probeSource(id)
    if (res?.kind === 'full') return res.outcome
    if (res?.kind === 'preview' && !previewCandidate) previewCandidate = res.outcome
  }

  if (!opts.fullOnly && previewCandidate) return { ...previewCandidate, attempts }

  if (opts.fullOnly) throw new FallbackError('暂无可播放的完整版本，请尝试其他曲目。', attempts, lastErr)
  for (const id of previewSources) {
    const res = await probeSource(id)
    if (res?.kind === 'preview') return { ...res.outcome, attempts }
  }

  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr)
  throw new FallbackError(msg, attempts, lastErr)
}

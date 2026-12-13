/**
 * 静默取流兜底与跨源匹配（内核版）
 *
 * 原则：
 * 1. 先试原音源（内部自动降档），再跨源找同录音完整版，最后才考虑平台合法试听片段；
 * 2. 匹配规则必须严：艺人别名 + 标题归一化（NFKC/简繁/日文汉字/featuring）+ 版本修饰词 + 时长校验，
 *    宁可报错或标注试听，也绝不拿混音/DJ/变速/翻唱/试听冒充原版；
 * 3. 记录每一个音源的尝试与失败原因（SourceAttempt[]），便于界面透明展示实际来源与排障。
 */
import { getSource, hasSource } from './sources/registry'
import { intervalSeconds } from './util/duration'
import { toSimplified } from './text/s2t'
import type { MusicItem, MusicUrlInfo, Quality, SourceAttempt, SourceId } from './types'

/** 音源中文展示名 */
export const SOURCE_DISPLAY_NAMES: Record<SourceId, string> = {
  wy: '网易云',
  kw: '酷我',
  kg: '酷狗',
  mg: '咪咕',
  tx: 'QQ音乐',
  bd: '百度',
  xm: '虾米',
  au: 'Audius',
  it: 'Apple 试听',
  local: '本地',
}

export function sourceDisplayName(id: SourceId | string | null | undefined): string {
  if (!id) return ''
  return SOURCE_DISPLAY_NAMES[id as SourceId] ?? String(id).toUpperCase()
}

/** 仅提供试听片段的公开官方源：自动回退时永远排在全部完整源之后 */
export const PREVIEW_ONLY_SOURCES: ReadonlySet<SourceId> = new Set<SourceId>(['it'])

/** 日文新字体/异体汉字 -> 简体中文（修复 久石譲 vs 久石让、米津玄師 vs 米津玄师 等跨区同艺人失配） */
const KANJI_TO_SIMPLIFIED: Record<string, string> = {
  譲: '让',
  師: '师',
  櫻: '樱',
  桜: '樱',
  夢: '梦',
  聲: '声',
  廣: '广',
  國: '国',
  體: '体',
  學: '学',
  戀: '恋',
  愛: '爱',
  點: '点',
  聽: '听',
  説: '说',
  樂: '乐',
  歌: '歌',
  實: '实',
  驛: '驿',
  邊: '边',
  澤: '泽',
  沢: '泽',
  濱: '滨',
  浜: '滨',
  島: '岛',
  嶋: '岛',
  繪: '绘',
  絵: '绘',
  龍: '龙',
  竜: '龙',
  氣: '气',
  気: '气',
  關: '关',
  関: '关',
  來: '来',
  黒: '黑',
  眞: '真',
}

/** 文本字形统一：NFKC 合并假名浊点 + 繁转简 + 日文异体汉字统一 */
export function foldCjk(raw: string): string {
  const nfkc = String(raw ?? '').normalize('NFKC')
  let out = ''
  for (const ch of toSimplified(nfkc)) {
    out += KANJI_TO_SIMPLIFIED[ch] ?? ch
  }
  return out
}

/** 归一化标题：统一字形、去括号补充、去 featuring/feat./ft. 后缀、去标点空格、小写 */
export function normTitle(s: string): string {
  return foldCjk(s)
    .toLowerCase()
    .replace(/[（(【\[].*?[）)】\]]/g, ' ')
    .replace(/(?:^|\s)(?:feat\.?|featuring|ft\.?)\s+.*$/i, '')
    .replace(/[\s\-_·,，.。!！?？'"“”‘’~～:：;；/\\|]/g, '')
    .replace(/(live|remix|伴奏|翻自|cover)$/i, '')
}

/** 归一化歌手：多人合作只看第一位 */
export function normSinger(s: string): string {
  return normTitle(String(s ?? '').split(/[/、&,，]|feat\.?|featuring|ft\.?/i)[0] ?? '')
}

/**
 * 提取歌手的所有有效别名（如 `Michita (ミチタ)` -> `['michita', 'ミチタ']`、
 * `久石譲` -> `['久石让']`）。
 */
export function artistAliases(raw: string): string[] {
  const parts = foldCjk(raw).split(/[/、&,，]|feat\.?|featuring|ft\.?/i)
  const first = parts[0] ?? ''
  const out = new Set<string>()
  const addToken = (val: string) => {
    const cleaned = normTitle(val)
    if (cleaned) out.add(cleaned)
    for (const m of val.matchAll(/[（(【\[]([^）)】\]]+)[）)】\]]/g)) {
      const alias = String(m[1] ?? '')
        .toLowerCase()
        .replace(/[\s\-_·,，.。!！?？'"“”‘’]/g, '')
      if (alias) out.add(alias)
    }
  }
  addToken(first)
  // 合作曲目（如 `周杰伦 / 温岚` vs `温岚 & 周杰伦`）：收录主合作艺人以便互认
  if (parts.length > 1 && parts[1]) addToken(parts[1])
  return [...out]
}

/**
 * 提取版本/二创修饰词，防止把 DJ 极速版 / 变速版 / 伴奏 / Live / 翻唱 / Radio Edit 错配成原曲（串歌）。
 */
const VARIANT_RULES: Array<[string, RegExp]> = [
  ['dj', /(?:^|[^a-z])dj(?:[^a-z]|$)|慢摇|电音版|热播版|蹦迪|高燃鼓点/i],
  ['remix', /\bremix\b|混音|mashup|bootleg|\bedit\b|radio\s*edit|dub\s*mix/i],
  ['speed', /极速|变速|加速|降调|升调|慢放|nightcore|sped\s*up|slowed|reverb|0\.[5-9]\d*x|1\.[1-9]\d*x/i],
  ['live', /\blive\b|现场|演唱会|unplugged/i],
  ['instrumental', /伴奏|无伴奏|清唱|a\s*cappella|纯音乐|instrumental|\binst\.?\b|karaoke|ktv|消音|钢琴版|piano\s*ver|吉他版|acoustic/i],
  ['cover', /\bcover\b|翻唱|翻自|原唱/i],
  ['clip', /片段|铃声|高潮版|剪辑版|short\s*ver/i],
]

export function extractVariantTags(name: string): Set<string> {
  const s = foldCjk(name)
  const tags = new Set<string>()
  for (const [tag, re] of VARIANT_RULES) {
    if (re.test(s)) tags.add(tag)
  }
  return tags
}

function variantCompatible(wantName: string, candName: string, allowCoverToOriginal = false): boolean {
  const a = extractVariantTags(wantName)
  const b = extractVariantTags(candName)
  if (allowCoverToOriginal) a.delete('cover')
  if (a.size !== b.size) return false
  for (const t of a) if (!b.has(t)) return false
  return true
}

/**
 * 时长校验：两边都有明确时长（>=30s）时，差距超过 max(30s, 原曲 20%) 即视为不同版本/串歌。
 */
function durationCompatible(wantInterval: unknown, candInterval: unknown): boolean {
  const want = intervalSeconds(wantInterval)
  const cand = intervalSeconds(candInterval)
  if (want < 30 || cand < 30) return true
  const limit = Math.max(30, want * 0.2)
  return Math.abs(cand - want) <= limit
}

/** 提取翻唱标题里的原唱名（如「晴天 (原唱 周杰伦)」），普通曲目返回 null */
export function originalSinger(item: MusicItem): string | null {
  const name = String(item.name ?? '')
  let start = -1
  for (const marker of ['原唱', '翻自']) {
    const i = name.indexOf(marker)
    if (i >= 0) { start = i + marker.length; break }
  }
  if (start < 0) {
    const i = name.toLowerCase().indexOf('cover')
    if (i >= 0) start = i + 5
  }
  if (start < 0) return null
  let rest = name.slice(start).trim()
  while (rest && (rest[0] === ' ' || rest[0] === ':' || rest[0] === '：' || rest[0] === '-')) rest = rest.slice(1)
  if (rest.slice(0, 2).toLowerCase() === 'by') rest = rest.slice(2).trim()
  const closers = [')', '）', ']', '】', ',', '，', '/', '、']
  let end = rest.length
  for (const c of closers) { const i = rest.indexOf(c); if (i >= 0 && i < end) end = i }
  const s = rest.slice(0, end).trim()
  return s ? normSinger(s) : null
}

/** 串源搜索词：去掉 (feat. ...) / featuring ... 与歌手括号别名噪点 */
export function fallbackKeyword(item: MusicItem): string {
  const raw = foldCjk(String(item.name ?? '')).trim()
  const original = originalSinger(item)
  const cleaned = raw
    .replace(/\s*[（(](?:feat\.?|featuring|ft\.?)[^）)]*[）)]/gi, '')
    .replace(/\s+(?:feat\.?|featuring|ft\.?)\s+.*$/gi, '')
    .trim()
  const title = original ? normTitle(raw) : (cleaned || raw)
  const singer = original || normSinger(item.singer)
  return (title + ' ' + singer).trim()
}

/** 标题相似度 0~1 */
function titleScore(a: string, b: string): number {
  if (!a || !b) return 0
  if (a === b) return 1
  if (a.includes(b) || b.includes(a)) return 0.7
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return (i / Math.max(a.length, b.length)) * 0.5
}

/**
 * 在候选里挑最像原曲的一条。
 * 门槛：标题几乎一致 + 艺人别名匹配 + 版本标签一致 + 时长兼容；同专辑加分。
 */
export function pickBestMatch(
  item: MusicItem,
  candidates: MusicItem[],
  avoid?: ReadonlySet<SourceId>,
): MusicItem | null {
  const wantTitle = normTitle(item.name)
  const orig = originalSinger(item)
  const wantAliases = orig ? [orig] : artistAliases(item.singer)
  const wantDur = intervalSeconds(item.interval)
  const wantAlbum = normTitle(item.albumName ?? '')
  let best: { item: MusicItem; score: number } | null = null

  for (const c of candidates) {
    if (c.source === item.source) continue
    if (avoid?.has(c.source)) continue
    if (!variantCompatible(item.name, c.name, orig !== null)) continue
    if (!durationCompatible(item.interval, c.interval)) continue
    const t = titleScore(wantTitle, normTitle(c.name))
    if (t < 0.9) continue
    const candAliases = artistAliases(c.singer)
    const singerOk = wantAliases.some(w =>
      candAliases.some(s => Boolean(w && s && (s.includes(w) || w.includes(s)))),
    )
    if (!(singerOk && t >= 0.7)) continue
    const candDur = intervalSeconds(c.interval)
    const durBonus = wantDur >= 30 && candDur >= 30
      ? Math.max(0, 0.2 - Math.abs(candDur - wantDur) / Math.max(wantDur, 60) * 0.5)
      : 0
    const candAlbum = normTitle(c.albumName ?? '')
    const albumBonus = wantAlbum && candAlbum && (wantAlbum === candAlbum || wantAlbum.includes(candAlbum) || candAlbum.includes(wantAlbum))
      ? 0.15
      : 0
    const score = t + 1 + durBonus + albumBonus
    if (!best || score > best.score) best = { item: c, score }
  }
  return best?.item ?? null
}

/**
 * 串源默认顺序：完整正版源优先（网易云/酷我/咪咕/酷狗/Audius），
 * 公开官方试听源（Apple 试听 `it`）永远排在最后，仅当全部完整源均无可用流时才回落。
 */
const DEFAULT_FULL_ORDER: SourceId[] = ['wy', 'kw', 'mg', 'kg', 'au']
const DEFAULT_PREVIEW_ORDER: SourceId[] = ['it']

function candidateSources(
  exclude: SourceId | undefined,
  avoid: ReadonlySet<SourceId>,
  order?: SourceId[],
): { fullSources: SourceId[]; previewSources: SourceId[] } {
  const usable = (id: SourceId): boolean => id !== exclude && !avoid.has(id) && hasSource(id)
  const base = order?.length ? order : DEFAULT_FULL_ORDER
  const mergedFull = [...base.filter(id => !PREVIEW_ONLY_SOURCES.has(id)), ...DEFAULT_FULL_ORDER.filter(id => !base.includes(id))]
  const fullSources = mergedFull.filter(usable)
  const previewSources = DEFAULT_PREVIEW_ORDER.filter(usable)
  return { fullSources, previewSources }
}

export interface FallbackOutcome {
  info: MusicUrlInfo
  /** 实际播放的曲目（串源后与请求的不同） */
  item: MusicItem
  /** 是否发生了串源 */
  switched: boolean
  /** 本次取流所有音源的尝试与失败原因记录 */
  attempts: SourceAttempt[]
}

/** 携带逐源诊断信息的结构化错误 */
export class FallbackError extends Error {
  readonly attempts: SourceAttempt[]
  readonly causeError?: unknown

  constructor(message: string, attempts: SourceAttempt[], causeError?: unknown) {
    super(message)
    this.name = 'FallbackError'
    this.attempts = attempts
    this.causeError = causeError
  }
}

/** 把错误提炼为简短可读的单源失败原因 */
export function summarizeSourceError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e ?? '')
  const cleaned = raw.replace(/^\[lxmn\/[a-z]+\]\s*/i, '').trim()
  return cleaned || '无法取流'
}

/** 这些错误说明「这个音源放不了」，值得换源；其他错误原样抛出 */
export function isUnplayableMessage(message: string): boolean {
  if (/HTTP \d|没有 fetch|Network|Failed to fetch|timeout|ECONN|abort/i.test(message)) return false
  return /VIP 专享|试听|无可播放|暂无|版权|下架|缺少|not found|no.*url|占位|频控|付费/i.test(message)
}

export interface ResolveOptions {
  /** false 时只试原音源 */
  allowCrossSource?: boolean
  /** 跳过这个音源（原源也不行时用） */
  exclude?: SourceId
  /**
   * 跳过原源的原因：
   * - 'trial'（默认，保持兼容）：原源仅返回试听片段；
   * - 'failed'：原源返回占位音频/版权受限/加载失败，不伪造成「试听片段」。
   */
  excludeReason?: 'trial' | 'failed'
  /** 这些音源本轮不要再选 */
  avoid?: SourceId[]
  /** 串源优先级，由宿主按订阅下发；不传用内置顺序 */
  order?: SourceId[]
}

/**
 * 取流：原音源 -> 其他完整音源 -> 官方公开试听源（仅全部完整源无结果时）。
 */
export async function resolveWithFallback(
  item: MusicItem,
  quality: Quality,
  opts: ResolveOptions = {},
): Promise<FallbackOutcome> {
  const skip = opts.exclude
  const avoid = new Set<SourceId>(opts.avoid ?? [])
  const excludeReason = opts.excludeReason ?? 'trial'
  const attempts: SourceAttempt[] = []

  let lastErr: unknown =
    excludeReason === 'failed'
      ? new Error('[lxmn/fallback] 该歌曲在当前音源不可播放，其他音源也未找到可播版本')
      : new Error('[lxmn/fallback] 跳过仅提供试听片段的音源')
  let previewCandidate: FallbackOutcome | null = null

  if (skip !== item.source) {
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
      if (opts.allowCrossSource === false) return { ...previewCandidate, attempts }
    } catch (e) {
      lastErr = e
      const message = e instanceof Error ? e.message : String(e)
      attempts.push({
        source: item.source,
        label: sourceDisplayName(item.source),
        status: 'failed',
        reason: summarizeSourceError(e),
      })
      if (opts.allowCrossSource === false || !isUnplayableMessage(message)) {
        throw new FallbackError(message, attempts, e)
      }
    }
  } else {
    attempts.push({
      source: item.source,
      label: sourceDisplayName(item.source),
      status: 'skipped',
      reason: excludeReason === 'failed' ? '已跳过失败源' : '已跳过试听源',
    })
  }

  const keyword = fallbackKeyword(item)
  const { fullSources, previewSources } = candidateSources(item.source, avoid, opts.order)

  const probeSource = async (
    id: SourceId,
  ): Promise<{ kind: 'full' | 'preview'; outcome: FallbackOutcome } | null> => {
    const source = getSource(id)
    if (!source.musicSearch) return null
    try {
      const found = await source.musicSearch(keyword, 1, 15)
      const match = pickBestMatch(item, found.list, avoid)
      if (!match) {
        attempts.push({
          source: id,
          label: sourceDisplayName(id),
          status: 'failed',
          reason: '未找到同录音正版匹配',
        })
        return null
      }
      const info = await getSource(match.source).getMusicUrl(match, quality)
      if (!info.isPreview) {
        attempts.push({
          source: id,
          label: sourceDisplayName(id),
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

  // 若已有国内平台试听片段，直接返回；否则才探测 Apple 官方试听源
  if (previewCandidate) return { ...previewCandidate, attempts }

  for (const id of previewSources) {
    const res = await probeSource(id)
    if (res?.kind === 'preview') return { ...res.outcome, attempts }
  }

  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr)
  throw new FallbackError(msg, attempts, lastErr)
}

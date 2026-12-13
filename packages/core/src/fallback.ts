/**
 * 静默取流兜底（内核版）
 *
 * 目标只有一个：**让用户听到歌**，并且全程不打扰他。
 *
 * 桌面端还有一层「第三方脚本池」，那是宿主能力（要读写用户配置的脚本文件），
 * 不属于内核。这里只做两端都能做的事：
 *   1. 原音源按请求音质取流（内核内部已逐档降音质）；
 *   2. 不行就跨音源搜同一首歌 —— 网易 VIP / 没版权的曲目去酷狗酷我咪咕找正主；
 *   3. 都不行才把原始错误抛出去。
 *
 * 匹配规则必须严：宁可报错，也不要串到翻唱或同名歌。
 * 用户点的是周杰伦，播出来一个翻唱比放不出来更让人恼火。
 */
import { getSource, hasSource } from './sources/registry'
import { intervalSeconds } from './util/duration'
import type { MusicItem, MusicUrlInfo, Quality, SourceId } from './types'

/** 归一化标题：去括号补充、去标点空格、小写 */
export function normTitle(s: string): string {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[（(【[].*?[）)】\]]/g, '')
    .replace(/[\s\-_·,，.。!！?？'"“”‘’]/g, '')
    .replace(/feat\..*$/, '')
    .replace(/(live|remix|伴奏|翻自|cover)$/i, '')
}

/** 归一化歌手：多人合作只看第一位 */
export function normSinger(s: string): string {
  return normTitle(String(s ?? '').split(/[/、&,，]|feat\./i)[0] ?? '')
}

/**
 * 提取歌手的所有有效别名（如 `Michita (ミチタ)` -> `['michita', 'ミチタ']`）。
 * 既能让带日文/英文括号别名的原唱稳定匹配，又不放宽到无关翻唱歌手。
 */
function artistAliases(raw: string): string[] {
  const first = String(raw ?? '').split(/[/、&,，]|feat\./i)[0] ?? ''
  const out = new Set<string>()
  const primary = normTitle(first)
  if (primary) out.add(primary)
  for (const m of first.matchAll(/[（(【\[]([^）)】\]]+)[）)】\]]/g)) {
    const alias = String(m[1] ?? '').toLowerCase().replace(/[\s\-_·,，.。!！?？'"“”‘’]/g, '')
    if (alias) out.add(alias)
  }
  return [...out]
}

/**
 * 提取版本/二创修饰词，防止把 DJ 极速版 / 变速版 / 伴奏 / Live / 翻唱错配成原曲（串歌）。
 * 规则：候选曲与目标曲必须具有相同的修饰词集合（例如原曲没有 dj/speed/instrumental，
 * 则带 `DJ极速版`、`Wwk变速版`、`无伴奏版`、`降调`、`Live` 的候选直接淘汰）。
 */
const VARIANT_RULES: Array<[string, RegExp]> = [
  ['dj', /(?:^|[^a-z])dj(?:[^a-z]|$)|慢摇|电音版|热播版|蹦迪/i],
  ['remix', /\bremix\b|混音|mashup|bootleg|edit/i],
  ['speed', /极速|变速|加速|降调|升调|慢放|nightcore|sped\s*up|slowed|0\.[5-9]x|1\.[1-9]x/i],
  ['live', /\blive\b|现场|演唱会|unplugged/i],
  ['instrumental', /伴奏|无伴奏|纯音乐|instrumental|inst\.|karaoke|ktv|消音|钢琴版|吉他版/i],
  ['cover', /\bcover\b|翻唱|翻自|原唱/i],
  ['clip', /片段|铃声|高潮版|剪辑版|short\s*ver/i],
]

export function extractVariantTags(name: string): Set<string> {
  const s = String(name ?? '')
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
 * 既放行平台元数据 ±20~42s 的轻微差异（如淡出/专辑版），又挡住 194s DJ 极速版或 93s 变速版匹配 302s 原曲。
 */
function durationCompatible(wantInterval: unknown, candInterval: unknown): boolean {
  const want = intervalSeconds(wantInterval)
  const cand = intervalSeconds(candInterval)
  if (want < 30 || cand < 30) return true
  const limit = Math.max(30, want * 0.2)
  return Math.abs(cand - want) <= limit
}

/**
 * 「晴天 (原唱 周杰伦)」这类翻唱条目里，singer 是上传者而不是原唱。
 * 用上传者去别的平台搜，往往一个结果都没有；把标题里标出的原唱取出来，
 * 既让搜索词命中正主，也让 pickBestMatch 的歌手校验对得上。
 * 没标原唱 / 翻自 / cover 的普通曲目返回 null，行为完全不变。
 */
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

/** 串源搜索词：普通曲目去掉 (feat. ...) 噪点；翻唱条目用归一化标题 + 原唱 */
export function fallbackKeyword(item: MusicItem): string {
  const raw = String(item.name ?? '').trim()
  const original = originalSinger(item)
  const cleaned = raw.replace(/\s*[（(]feat\.?[^）)]*[）)]/gi, '').trim()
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
 *
 * 门槛故意高：标题要几乎一致、歌手要能对上、版本修饰词与时长必须兼容。
 * avoid：这些音源刚被证明「给的地址放不出来」，本轮不要再选。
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
    // 标题几乎一致且歌手对得上 -> 才认为是同一首
    if (!(singerOk && t >= 0.7)) continue
    // 时长越接近优先度越高
    const candDur = intervalSeconds(c.interval)
    const durBonus = wantDur >= 30 && candDur >= 30
      ? Math.max(0, 0.2 - Math.abs(candDur - wantDur) / Math.max(wantDur, 60) * 0.5)
      : 0
    const score = t + 1 + durBonus
    if (!best || score > best.score) best = { item: c, score }
  }
  return best?.item ?? null
}

/**
 * 串源顺序：曲库全的排前面，用户更快听到歌。
 *
 * 订阅文档里可以下发自定义顺序（服务端可远程调整，不用发版），
 * 但内核不持有订阅客户端 —— 由宿主通过 `order` 传进来；
 * 不传就用内置顺序。
 */
const DEFAULT_ORDER: SourceId[] = ['kg', 'kw', 'mg', 'wy']

function candidateSources(
  exclude: SourceId | undefined,
  avoid: ReadonlySet<SourceId>,
  order?: SourceId[],
): SourceId[] {
  const usable = (id: SourceId): boolean => id !== exclude && !avoid.has(id) && hasSource(id)
  const base = order?.length ? order : DEFAULT_ORDER
  // 补上自定义顺序里没提到、但确实注册了的音源
  const all: SourceId[] = ['wy', 'kw', 'mg', 'kg']
  const merged = [...base, ...all.filter(id => !base.includes(id))]
  return merged.filter(usable)
}

export interface FallbackOutcome {
  info: MusicUrlInfo
  /** 实际播放的曲目（串源后与请求的不同） */
  item: MusicItem
  /** 是否发生了串源 —— 仅供内部埋点，不展示给用户 */
  switched: boolean
}

/** 这些错误说明「这个音源放不了」，值得换源；其他错误原样抛出 */
export function isUnplayableMessage(message: string): boolean {
  // 网络/签名问题换源也没用，别把真实故障藏起来
  if (/HTTP \d|没有 fetch|Network|Failed to fetch|timeout|ECONN|abort/i.test(message)) return false
  return /VIP 专享|试听|无可播放|暂无|版权|下架|缺少|not found|no.*url/i.test(message)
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
 * 取流：原音源 -> 跨音源搜同曲。全程静默。
 *
 * 若某音源仅返回平台合法试听片段（info.isPreview === true），会先继续尝试
 * 其他音源寻找完整版；若所有授权音源均无完整版，则回落返回合法试听片段供点播并标注。
 */
export async function resolveWithFallback(
  item: MusicItem,
  quality: Quality,
  opts: ResolveOptions = {},
): Promise<FallbackOutcome> {
  const skip = opts.exclude
  const avoid = new Set<SourceId>(opts.avoid ?? [])
  const excludeReason = opts.excludeReason ?? 'trial'

  let lastErr: unknown =
    excludeReason === 'failed'
      ? new Error('[lxmn/fallback] 该歌曲在当前音源不可播放，其他音源也未找到可播版本')
      : new Error('[lxmn/fallback] 跳过仅提供试听片段的音源')
  let previewCandidate: FallbackOutcome | null = null

  if (skip !== item.source) {
    try {
      const info = await getSource(item.source).getMusicUrl(item, quality)
      if (!info.isPreview) return { info, item, switched: false }
      previewCandidate = { info, item, switched: false }
      lastErr = new Error('[lxmn/fallback] 当前音源仅提供试听片段')
      if (opts.allowCrossSource === false) return previewCandidate
    } catch (e) {
      lastErr = e
      const message = e instanceof Error ? e.message : String(e)
      if (opts.allowCrossSource === false || !isUnplayableMessage(message)) throw e
    }
  }

  const keyword = fallbackKeyword(item)
  const others = candidateSources(item.source, avoid, opts.order)
  for (const id of others) {
    const source = getSource(id)
    if (!source.musicSearch) continue
    try {
      const found = await source.musicSearch(keyword, 1, 15)
      const match = pickBestMatch(item, found.list, avoid)
      if (!match) continue
      const info = await getSource(match.source).getMusicUrl(match, quality)
      if (!info.isPreview) return { info, item: match, switched: true }
      if (!previewCandidate) previewCandidate = { info, item: match, switched: true }
    } catch {
      // 这个音源也不行，继续下一个
    }
  }
  if (previewCandidate) return previewCandidate
  // 全都失败：抛原始错误，保留最准确的原因
  throw lastErr
}

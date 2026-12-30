/**
 * 播放器状态（桌面端）
 *
 * 把 @lxmn/core 的音源能力接到 Vue 的响应式系统上：
 *   search() -> getMusicUrl() -> <audio> 播放 -> getLyric() 取词
 *
 * 设计上刻意**不把 <audio> 放进这个模块**：内核要保持零 DOM 依赖
 * （移动端 tsconfig 里 types: []，连 DOM lib 都没有），
 * 所以这里只维护数据，真正的播放元素由组件持有并回灌进度。
 */
import { localMatchingEnabled, localPriorityEnabled, matchRecording } from './local-match'
import { computed, reactive, readonly, watch } from 'vue'
import {
  FallbackError,
  PREVIEW_ONLY_SOURCES,
  getSource,
  hasSource,
  listSources,
  qualityOrder,
  intervalSeconds,
  isTrialClip,
  sourceDisplayName,
  summarizeSourceError,
  TRIAL_EXHAUSTED_MESSAGE,
  trackKey,
  type MusicItem,
  type Quality,
  type SourceAttempt,
  type SourceId,
} from '@lxmn/core'
import { access, membersOnlyFull, usage } from './music-access'
import { filterWebTracks, isLocalTrack, isWebBlockedTrack, musicWeb, safeImageUrl } from './web-local'
import { toast } from './toast'
import { library } from './sync'
import { resolveWithFallback } from './fallback'
import { findSameSong } from './same-song'
import { describePlayError, isRetriablePlayError } from './play-error'
import { prefs } from './prefs'
import { WEB_ACCOUNT_OWNER_KEY } from './web-account-isolation'

/** 播放模式：顺序 / 列表循环 / 单曲循环 / 随机 */
export type PlayMode = 'order' | 'loop' | 'single' | 'shuffle'

export interface PlayerState {
  /** 当前播放列表 */
  queue: MusicItem[]
  /** 当前索引 */
  index: number
  playing: boolean
  /** 秒 */
  currentTime: number
  duration: number
  volume: number
  quality: Quality
  preferredQuality: Quality
  streamFormat: string
  loading: boolean
  error: string
  /** 当前曲目的歌词行（原始 LRC） */
  lyric: string
  /** 歌词是否正在取：空歌词 + loading 时界面显示「正在加载」而不是「暂无歌词」 */
  lyricLoading: boolean
  tlyric: string
  /** 罗马音歌词（日文歌用；只有网易云提供） */
  romalrc: string
  /** 逐字歌词（只有网易云提供），用于逐字染色 */
  ylyric: string
  picUrl: string
  url: string
  /** 实际在播的曲目：串源后可能与队列里的那条不同 */
  playingItem: MusicItem | null
  /** 实际播放音源 ID（如自动回退或手动选源后的真实来源） */
  actualSource: SourceId | null
  /** 实际播放音源中文展示名 */
  actualSourceLabel: string
  /** 是否发生了跨源切换（自动回退或手动换源） */
  sourceSwitched: boolean
  /** 用户手动指定的音源（null 表示自动回退模式） */
  manualSource: SourceId | null
  /** 本曲最近一次取流的逐源尝试与失败原因记录 */
  sourceAttempts: SourceAttempt[]
  /** 播放模式（点底栏那个循环图标切换，以前它点了没反应就是缺这个） */
  mode: PlayMode
  /** 桌面歌词浮层是否展开（底栏「词」按钮和 L 快捷键共用） */
  lyricOpen: boolean
  /** 静音前的音量，取消静音时还原 */
  volumeBeforeMute: number
  /** 本曲是否已经因为「只给试听」重取过，避免来回换源 */
  trialRetried: boolean
  /** 当前播放的是否为平台合法试听片段（可点播，需在界面明确标注） */
  isPreview: boolean
  /** 试听片段说明（非阻断提示） */
  previewNote: string
  /** 播放速度（0.5–2.0）。播客/有声书用，音乐一般 1.0 */
  rate: number
}

const RATE_KEY = 'lxmn.playback.rate'
const hasNativeLyricShell = (): boolean =>
  typeof window !== 'undefined' &&
  Boolean(
    (window as unknown as {
      lxmnNative?: { lyric?: unknown }
      LilycoNative?: { toggleLyricsOverlay?: unknown; toggleFloatingLyrics?: unknown }
    }).lxmnNative?.lyric ||
      (window as unknown as {
        LilycoNative?: { toggleLyricsOverlay?: unknown; toggleFloatingLyrics?: unknown }
      }).LilycoNative?.toggleLyricsOverlay ||
      (window as unknown as {
        LilycoNative?: { toggleFloatingLyrics?: unknown }
      }).LilycoNative?.toggleFloatingLyrics,
  )
const RATE_MIN = 0.5
const RATE_MAX = 2

/** 读上次设的速度。越界值（旧版本写坏过存储）一律回落到 1.0 */
function readRate(): number {
  try {
    const raw = Number(localStorage.getItem(RATE_KEY))
    if (!Number.isFinite(raw) || raw < RATE_MIN || raw > RATE_MAX) return 1
    return raw
  } catch {
    return 1
  }
}

const QUALITY_KEY = 'lxmn.playback.preferredQuality'
function readQuality(): Quality {
  try {
    const saved = localStorage.getItem(QUALITY_KEY) as Quality
    if (qualityOrder.includes(saved)) return saved
  } catch { /* Storage may be disabled. */ }
  return typeof location !== 'undefined' && location.protocol === 'file:' ? 'flac' : '320k'
}

function formatStream(info: { type?: string; bitrate?: number }): string {
  if (!info.type || !info.bitrate || info.bitrate <= 0) return ''
  return info.type.toUpperCase() + ' · ' + Math.round(info.bitrate / 1000) + ' kbps'
}

const state = reactive<PlayerState>({
  queue: [],
  index: -1,
  playing: false,
  currentTime: 0,
  duration: 0,
  volume: 0.7,
  quality: readQuality(),
  preferredQuality: readQuality(),
  streamFormat: '',
  loading: false,
  error: '',
  lyric: '',
  lyricLoading: false,
  tlyric: '',
  romalrc: '',
  ylyric: '',
  picUrl: '',
  url: '',
  playingItem: null,
  actualSource: null,
  actualSourceLabel: '',
  sourceSwitched: false,
  manualSource: null,
  sourceAttempts: [],
  mode: 'loop',
  lyricOpen: false,
  volumeBeforeMute: 0.7,
  trialRetried: false,
  isPreview: false,
  previewNote: '',
  rate: readRate(),
})

/* ---------------- 队列与播放进度持久化（2.8 / 2.12） ---------------- */

const QUEUE_KEY = 'lxmn.playback.queue'
const TAB_KEY = 'lxmn.playback.tab.v1'
const POS_KEY = 'lxmn.playback.positions'
/** 进度最多记这么多首，超出按「最早写入」淘汰 —— 不设上限会一直涨 */
const POS_MAX = 500

// Before SSO refresh can switch the library to a different account.
const previousOwner = (() => {
  try { return musicWeb ? localStorage.getItem(WEB_ACCOUNT_OWNER_KEY) : null }
  catch { return null }
})()

interface SavedQueue {
  owner?: string
  items: MusicItem[]
  index: number
}

function readPositions(): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(POS_KEY) || '{}') as Record<string, unknown>
    if (!raw || typeof raw !== 'object') return {}
    const out: Record<string, number> = {}
    for (const [k, v] of Object.entries(raw)) {
      const n = Number(v)
      if (Number.isFinite(n) && n > 0) out[k] = n
    }
    return out
  } catch {
    return {}
  }
}

const positions = readPositions()
let posTimer: ReturnType<typeof setTimeout> | null = null

function flushPositions(): void {
  if (posTimer) { clearTimeout(posTimer); posTimer = null }
  try { localStorage.setItem(POS_KEY, JSON.stringify(positions)) } catch { /* 配额满 */ }
}

function rememberPosition(item: MusicItem | null, t: number): void {
  if (!item || !prefs.rememberProgress) return
  const key = trackKey(item)
  const sec = Math.floor(t)
  // 开头几秒和结尾几秒没有记忆价值：一个等于没听，一个是「听完了」
  if (sec < 5) {
    if (key in positions) { delete positions[key]; if (!posTimer) posTimer = setTimeout(flushPositions, 3000) }
    return
  }
  positions[key] = sec
  const keys = Object.keys(positions)
  if (keys.length > POS_MAX) for (const k of keys.slice(0, keys.length - POS_MAX)) delete positions[k]
  if (!posTimer) posTimer = setTimeout(flushPositions, 3000)
}

/** 这首该从第几秒接着播（0 = 从头） */
function resumeAt(item: MusicItem): number {
  if (!prefs.rememberProgress) return 0
  const t = positions[trackKey(item)] ?? 0
  if (t < 5) return 0
  // 快到结尾就从头播：一进来就跳下一首的体验比「没记住」更糟
  const total = intervalSeconds(item.interval)
  if (total > 0 && t > total - 5) return 0
  return t
}

/**
 * 等 <audio> 拿到元数据后再 seek。
 *
 * readyState 还是 HAVE_NOTHING 时设 currentTime，各版本 Chromium 的处理
 * 不完全一致；交给 AudioHost 在 loadedmetadata 里执行一次是确定的。
 */
let pendingResume: number | null = null

export function takePendingResume(): number | null {
  const t = pendingResume
  pendingResume = null
  return t
}

/** 上次的播放队列（2.12 启动自动播放靠它） */
function readQueue(): SavedQueue | null {
  try {
    const raw = JSON.parse(localStorage.getItem(QUEUE_KEY) || 'null') as SavedQueue | null
    if (!raw || !Array.isArray(raw.items) || !raw.items.length) return null
    if (musicWeb && tabOwner && (raw.owner ?? previousOwner) !== tabOwner) return null
    const rawItems = raw.items.filter(it => it && typeof it === 'object' && it.songmid && it.source)
    if (!rawItems.length) return null
    const rawIndex = Math.min(Math.max(0, Number(raw.index) || 0), rawItems.length - 1)
    if (!musicWeb) return { items: rawItems, index: rawIndex }
    const rawCurrent = rawItems[rawIndex]
    const items = rawItems.filter(it => !isLocalTrack(it))
    if (!items.length) return null
    const index = rawCurrent && !isLocalTrack(rawCurrent)
      ? Math.max(0, items.indexOf(rawCurrent))
      : Math.min(rawIndex, items.length - 1)
    return { items, index }
  } catch {
    return null
  }
}

let queueTimer: ReturnType<typeof setTimeout> | null = null

function flushQueue(): void {
  if (queueTimer) clearTimeout(queueTimer)
  queueTimer = null
  try {
    if (!state.queue.length) { localStorage.removeItem(QUEUE_KEY); return }
    localStorage.setItem(QUEUE_KEY, JSON.stringify({ items: state.queue, index: state.index, owner: tabOwner || undefined }))
  } catch { /* 配额满了不影响播放 */ }
}

function persistQueue(): void {
  if (queueTimer) clearTimeout(queueTimer)
  queueTimer = setTimeout(flushQueue, 600)
}

watch(() => [state.queue, state.queue.length, state.index], persistQueue)

export function restoreQueue(): boolean {
  const saved = readQueue()
  if (!saved) return false
  state.queue = saved.items
  state.index = saved.index
  return true
}

// A reload belongs to this tab and account, unlike the global startup preference.
let tabOwner = ''
let restoredPosition: { key: string; time: number } | null = null

function clearTabPlayback(): void {
  restoredPosition = null
  try { sessionStorage.removeItem(TAB_KEY) } catch { /* storage disabled */ }
}

export function saveTabPlayback(audio: HTMLAudioElement | null): void {
  if (!musicWeb || !tabOwner) return
  const item = state.queue[state.index]
  if (!item) { clearTabPlayback(); return }
  flushQueue()
  flushPositions()
  const ready = audio && audio.readyState >= 1 && !!audio.src
  const position = ready ? audio.currentTime : pendingResume ?? state.currentTime
  const snapshot = {
    owner: tabOwner, items: state.queue, index: state.index,
    playing: state.playing && !audio?.ended,
    time: prefs.rememberProgress && !audio?.ended ? position : 0,
    duration: state.duration,
  }
  try { sessionStorage.setItem(TAB_KEY, JSON.stringify(snapshot)) }
  catch {
    try { sessionStorage.setItem(TAB_KEY, JSON.stringify({ ...snapshot, items: [item], index: 0 })) }
    catch { clearTabPlayback() }
  }
}

export function restoreTabPlayback(subject: string): boolean {
  tabOwner = subject
  if (!subject || state.queue.length) return false
  try {
    const saved = JSON.parse(sessionStorage.getItem(TAB_KEY) || 'null')
    clearTabPlayback()
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    if (nav?.type !== 'reload') return false
    // Older releases stored a queue, but never recorded whether playback was paused.
    if (!saved && !prefs.autoPlayOnStart && restoreQueue()) {
      const item = state.queue[state.index]!
      state.duration = intervalSeconds(item.interval)
      state.currentTime = resumeAt(item)
      return true
    }
    if (saved?.owner !== subject || !Array.isArray(saved.items) || !Number.isInteger(saved.index)) return false
    const item = saved.items[saved.index]
    if (!item?.source || !item.songmid || isLocalTrack(item)) return false
    const items = saved.items.filter((x: MusicItem) => x?.songmid && x.source && !isLocalTrack(x))
    state.queue = items
    state.index = items.indexOf(item)
    state.duration = Number.isFinite(saved.duration) && saved.duration > 0 ? saved.duration : intervalSeconds(item.interval)
    state.currentTime = prefs.rememberProgress && Number.isFinite(saved.time) && saved.time > 0 &&
      (!state.duration || saved.time < state.duration - 1) ? saved.time : 0
    restoredPosition = { key: trackKey(item), time: state.currentTime }
    if (saved.playing === true) void usePlayer().play(item)
    return true
  } catch { return false }
}

/** 清掉所有「接着听」的进度（4.9 列表数据清理时一起清） */
export function clearResumePositions(): void {
  clearTabPlayback()
  for (const k of Object.keys(positions)) delete positions[k]
  flushPositions()
  try { localStorage.removeItem(QUEUE_KEY) } catch { /* ignore */ }
}

/**
 * 列表内随机乱序（4.6）。
 *
 * 和「随机播放」模式不是一回事：那个是每次下一首时抽一首，队列本身不变；
 * 这个是**真的把队列顺序打乱**，之后按打乱后的顺序播 —— 用户想
 * 「把这张歌单听一遍、但别按原顺序」时用这个。
 * 当前这首保持在它打乱后的位置上，画面不会跳。
 */
export function shuffleQueue(): number {
  const n = state.queue.length
  if (n < 2) return 0
  const cur = state.queue[state.index]
  const arr = [...state.queue]
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const tmp = arr[i]!
    arr[i] = arr[j]!
    arr[j] = tmp
  }
  state.queue = arr
  if (cur) {
    const at = arr.findIndex(x => trackKey(x) === trackKey(cur))
    state.index = at >= 0 ? at : 0
  }
  return arr.length
}

/** 播放地址的获取方式由组件注入（内核不认识 <audio>） */
let playUrl: ((url: string) => Promise<void>) | null = null

export function setPlaybackHandler(fn: ((url: string) => Promise<void>) | null): void {
  playUrl = fn
}

/**
 * 「立刻停声」的方式，同样由组件注入。
 *
 * 必须和 playUrl 分开：playUrl 只负责「播这一条」，管不了「现在把声音停掉」。
 * 没有这个通道时，切歌失败只能把 state.playing 置 false，
 * 而 <audio> 压根不知道，于是上一首继续唱 —— 用户看到的是
 * 「点了《不将就》，界面在转圈，耳朵里还是《罗生门》」。
 */
let stopAudio: (() => void) | null = null

export function setStopHandler(fn: (() => void) | null): void {
  stopAudio = fn
}

/**
 * 立即停止出声并卸载当前音源。
 *
 * 切歌开始时、以及取流彻底失败时都要调 —— 这是「宁可静音，也不要放错的歌」
 * 的落地：旧歌继续唱比报错更让人困惑，因为它伪装成「新歌加载中」。
 */
function stopPlayback(): void {
  clearMatch()
  state.playing = false
  state.url = ''
  stopAudio?.()
}

/** 跳转播放位置的方式同样由组件注入（内核不认识 <audio>） */
let seekHandler: ((time: number) => void) | null = null
export function setSeekHandler(fn: ((time: number) => void) | null): void {
  seekHandler = fn
}

const current = computed<MusicItem | null>(() => state.queue[state.index] ?? null)

/** 已安装的音源里，哪个能搜（用于提示用户当前可用范围） */
export const availableSources = computed(() => listSources().filter(id => hasSource(id)))

/**
 * 一次播放最多重试几次。
 *
 * 这个数字是「其他源」可用性的核心：酷狗/酷我给的地址带时效签名
 * （sharefs.kugou.com 的路径里就有时间戳），CDN 还会按 IP 限流，
 * 同一首歌上一分钟能播、下一分钟就 403 —— 实测复现过。
 * 拿到地址 ≠ 能播，而 <audio> 只会在真正加载时才发现，所以必须留重试。
 */
const MAX_STREAM_RETRY = 2

/** 这次播放已经重试到第几级（0=首次，1=原源重取，2=跨源） */
let streamAttempt = 0

/**
 * 切歌/选源/重试的世代号：
 * 异步取流可能持续数秒，若期间用户切歌，旧取流回调必须立即丢弃，
 * 绝不能覆盖当前曲目的音频地址或状态（修复旧歌串播与 stale playingItem 复用 bug）。
 */
let playToken = 0
let localJob: AbortController | undefined
let matchedUrl = ''
function clearMatch(): void {
  localJob?.abort()
  localJob = undefined
  if (matchedUrl) URL.revokeObjectURL(matchedUrl)
  matchedUrl = ''
}
let selection = 0
if (typeof window !== 'undefined') window.addEventListener('music-session-ended', () => {
  tabOwner = ''
  clearTabPlayback()
  selection++; playToken++; lyricToken++; lyricRequest++
  stopPlayback()
  state.lyric = state.tlyric = state.romalrc = state.ylyric = ''
  state.queue = []; state.index = -1; state.playingItem = null
  usage.value = null
})

/**
 * 本轮播放里「地址取到了但放不出来」的音源。
 */
const badSources = new Set<SourceId>()

/** 合并逐源诊断记录（同 source 保留最新结果） */
function mergeAttempts(base: SourceAttempt[], incoming: SourceAttempt[]): SourceAttempt[] {
  const bySource = new Map<SourceId, SourceAttempt>()
  for (const a of base) bySource.set(a.source, a)
  for (const a of incoming) bySource.set(a.source, a)
  return [...bySource.values()]
}

/**
 * 取流并交给宿主播放。
 */
async function resolveAndPlay(
  item: MusicItem,
  from = 0,
  opts: { allowCrossSource?: boolean; token?: number; queueItem?: MusicItem } = {},
): Promise<void> {
  const token = opts.token ?? playToken
  const allowCrossSource = opts.allowCrossSource !== false
  const queueItem = opts.queueItem ?? current.value ?? item
  if (isWebBlockedTrack(item) || isWebBlockedTrack(queueItem)) {
    stopPlayback()
    state.loading = false
    state.playingItem = null
    state.error = '本地歌曲仅支持在桌面端播放'
    return
  }
  state.loading = true
  state.error = ''
  state.url = ''
  state.isPreview = false
  state.previewNote = ''
  let lastErr: unknown = null
  let collectedAttempts: SourceAttempt[] = []

  const canMatch = musicWeb && allowCrossSource && item.source !== 'local' && localMatchingEnabled()
  const priority = canMatch && from === 0 && localPriorityEnabled()
  async function tryLocal(): Promise<boolean> {
    stopPlayback()
    const job = new AbortController()
    localJob = job
    const timeout = setTimeout(() => job.abort(), 15000)
    try {
      const match = await matchRecording(queueItem, job.signal)
      if (token !== playToken || localJob !== job) return true
      if (match && !job.signal.aborted && playUrl) {
        clearTimeout(timeout)
        try { await access('play', queueItem, true) }
        catch (error) {
          if (token === playToken) { stopPlayback(); state.loading = false; state.error = String(error); toast(state.error) }
          return true
        }
        if (token !== playToken || localJob !== job) return true
        matchedUrl = URL.createObjectURL(match.blob)
        state.url = matchedUrl
        state.streamFormat = 'MP3 · 192 kbps'
        state.playingItem = queueItem
        state.actualSource = null
        state.sourceSwitched = false
        state.actualSourceLabel = '匹配版本'
        state.isPreview = false
        state.trialRetried = false
        await playUrl(matchedUrl)
        if (token !== playToken || localJob !== job) return true
        streamAttempt = 0
        state.playing = true
        state.loading = false
        void library.recordPlay(queueItem).catch(() => undefined)
        return true
      }
    } catch (e) {
      if (token !== playToken || localJob !== job) return true
      if (e instanceof Error && e.name === 'NotAllowedError' && matchedUrl) {
        state.playing = false
        state.error = describePlayError(e)
        state.loading = false
        return true
      }
      stopPlayback()
      state.playingItem = null
      state.actualSourceLabel = ''
      if (!(e instanceof TypeError)) lastErr = e
    } finally {
      clearTimeout(timeout)
      if (localJob === job && !matchedUrl) { job.abort(); localJob = undefined }
    }
    return false
  }
  if (priority && await tryLocal()) return

  for (let attempt = from; attempt <= MAX_STREAM_RETRY; attempt++) {
    if (token !== playToken) return
    streamAttempt = attempt
    let deliveredToAudio = false
    let attemptedPlayItem: MusicItem | null = null
    try {
      const exclude = allowCrossSource && attempt >= MAX_STREAM_RETRY ? item.source : undefined
      const outcome = await resolveWithFallback(item, state.preferredQuality, {
        fullOnly: membersOnlyFull(),
        allowCrossSource,
        exclude,
        excludeReason: exclude ? 'failed' : undefined,
        avoid: [...badSources],
      })
      if (token !== playToken) return
      collectedAttempts = mergeAttempts(collectedAttempts, outcome.attempts)
      state.sourceAttempts = collectedAttempts

      const info = outcome.info
      try { await access('play', queueItem, true) }
      catch (error) {
        if (token === playToken) { stopPlayback(); state.loading = false; state.error = String(error); toast(state.error) }
        return
      }
      if (token !== playToken) return
      const played = outcome.switched ? outcome.item : item
      attemptedPlayItem = played
      state.url = info.url
      state.quality = info.quality
      state.streamFormat = formatStream(info)
      state.playingItem = played
      state.actualSource = played.source
      state.actualSourceLabel = sourceDisplayName(played.source)
      state.sourceSwitched = played.source !== queueItem.source
      if (!state.picUrl && played.picUrl) state.picUrl = safeImageUrl(played.picUrl, '')
      deliveredToAudio = true
      if (info.isPreview) state.trialRetried = true
      if (playUrl) await playUrl(info.url)
      if (token !== playToken) return
      state.playing = true
      if (info.isPreview) {
        state.isPreview = true
        state.previewNote = info.previewReason || '当前仅播放平台试听片段，完整版需对应平台会员或授权'
        state.trialRetried = true
      } else {
        state.isPreview = false
        state.previewNote = ''
      }
      streamAttempt = 0
      void library.recordPlay(played).catch(() => undefined)
      state.loading = false
      return
    } catch (e) {
      if (token !== playToken) return
      if (deliveredToAudio && e instanceof Error && e.name === 'NotAllowedError') {
        state.playing = false
        state.loading = false
        state.error = describePlayError(e)
        toast(state.error)
        return
      }
      lastErr = e
      if (e instanceof FallbackError) {
        collectedAttempts = mergeAttempts(collectedAttempts, e.attempts)
        state.sourceAttempts = collectedAttempts
      }
      state.url = ''
      state.isPreview = false
      state.previewNote = ''
      if (deliveredToAudio && attemptedPlayItem) {
        badSources.add(attemptedPlayItem.source)
        collectedAttempts = mergeAttempts(collectedAttempts, [{
          source: attemptedPlayItem.source,
          label: sourceDisplayName(attemptedPlayItem.source),
          status: 'failed',
          reason: `音频流加载失败（${summarizeSourceError(e)}）`,
        }])
        state.sourceAttempts = collectedAttempts
      }
      if (!deliveredToAudio || !isRetriablePlayError(e)) break
      if (attempt < MAX_STREAM_RETRY) await new Promise(r => setTimeout(r, 260))
    }
  }

  if (token !== playToken) return
  state.playingItem = null
  state.actualSource = null
  state.actualSourceLabel = ''
  state.sourceSwitched = false
  stopPlayback()
  if (canMatch && !priority && collectedAttempts.length && await tryLocal()) return
  state.error = describePlayError(lastErr)
  state.loading = false
}

/**
 * 拿一条「现在就能用」的流地址，用于下载这类不进播放器的场景。
 */
async function ensureStreamUrl(): Promise<string> {
  const item = state.playingItem ?? current.value
  if (!item) throw new Error('没有正在播放的歌曲')
  await access('download', current.value ?? item)
  if (state.isPreview || item.source === 'it') throw new Error('试听片段不提供歌曲下载')
  if (state.loading) throw new Error("正在切换音源，请稍候")
  if (state.url) return state.url
  const outcome = await resolveWithFallback(item, state.preferredQuality, { fullOnly: true })
  if (outcome.info.isPreview || outcome.item?.source === 'it') throw new Error('试听片段不提供歌曲下载')
  return outcome.info.url
}

/**
 * 播放中途失败时的自愈入口（AudioHost 的 @error 和加载看门狗都调它）。
 * 必须以 current.value 为目标，绝不复用上一首残留的 playingItem。
 */
async function recoverStreamError(): Promise<void> {
  const item = current.value
  if (!item) return
  if (state.loading) return
  if (state.playingItem) badSources.add(state.playingItem.source)
  const from = state.url ? Math.max(1, streamAttempt) : 0
  await resolveAndPlay(item, from, {
    allowCrossSource: state.manualSource === null,
    token: playToken,
    queueItem: item,
  })
}

/** 时长工具与试听判定都放在内核（纯函数，可被单测覆盖） */
function looksLikeTrialClip(duration: number): boolean {
  const expected = Math.max(
    intervalSeconds(state.playingItem?.interval),
    intervalSeconds(current.value?.interval),
  )
  if (!expected || expected < 60) return false
  if (!Number.isFinite(duration) || duration <= 0) return false
  return isTrialClip(duration, expected)
}

/**
 * 发现试听片段后，先排除当前源尝试换取同曲完整版；
 * 若其他授权源均无完整版，**不中断合法试听播放**，而是保留试听并明确标注「试听」。
 */
async function retryAfterTrialClip(): Promise<void> {
  if (state.trialRetried) return
  const item = state.playingItem ?? current.value
  const queueItem = current.value ?? item
  if (!item || !queueItem) return
  if (membersOnlyFull()) stopPlayback()
  if (!membersOnlyFull() && state.manualSource !== null) {
    state.trialRetried = true
    state.isPreview = true
    state.previewNote = state.previewNote || '当前仅播放平台试听片段，完整版需对应平台会员或授权'
    return
  }
  const token = playToken
  state.trialRetried = true
  const previewSnapshot = {
    url: state.url,
    quality: state.quality,
    streamFormat: state.streamFormat,
    playingItem: item,
    actualSource: state.actualSource,
    actualSourceLabel: state.actualSourceLabel,
    sourceSwitched: state.sourceSwitched,
    picUrl: state.picUrl,
  }
  try {
    const outcome = await resolveWithFallback(queueItem, state.preferredQuality, {
      fullOnly: membersOnlyFull(),
      exclude: item.source,
      excludeReason: 'trial',
      avoid: [...badSources, item.source],
    })
    if (token !== playToken) return
    state.sourceAttempts = mergeAttempts(state.sourceAttempts, outcome.attempts)
    if (outcome.info.isPreview && membersOnlyFull()) throw new Error('暂无完整版')
    if (outcome.info.isPreview) {
      state.isPreview = true
      state.previewNote = '当前仅播放平台试听片段，完整版需对应平台会员或授权'
      state.error = ''
      return
    }
    const played = outcome.switched ? outcome.item : queueItem
    state.url = outcome.info.url
    state.quality = outcome.info.quality
    state.streamFormat = formatStream(outcome.info)
    state.playingItem = played
    state.actualSource = played.source
    state.actualSourceLabel = sourceDisplayName(played.source)
    state.sourceSwitched = played.source !== queueItem.source
    if (played.picUrl) state.picUrl = safeImageUrl(played.picUrl, '')
    if (playUrl) await playUrl(outcome.info.url)
    if (token !== playToken) return
    state.playing = true
    state.isPreview = false
    state.previewNote = ''
    state.error = ''
  } catch (e) {
    if (token !== playToken) return
    if (e instanceof FallbackError) {
      state.sourceAttempts = mergeAttempts(state.sourceAttempts, e.attempts)
    }
    if (membersOnlyFull()) {
      stopPlayback()
      state.isPreview = false
      state.error = '暂时没有可播放的完整版本'
      return
    }
    if (previewSnapshot.url) {
      state.url = previewSnapshot.url
      state.quality = previewSnapshot.quality
      state.streamFormat = previewSnapshot.streamFormat
      state.playingItem = previewSnapshot.playingItem
      state.actualSource = previewSnapshot.actualSource
      state.actualSourceLabel = previewSnapshot.actualSourceLabel
      state.sourceSwitched = previewSnapshot.sourceSwitched
      state.picUrl = previewSnapshot.picUrl
      state.isPreview = true
      state.previewNote = '当前仅播放平台试听片段，完整版需对应平台会员或授权'
      state.error = ''
      state.playing = true
    } else {
      state.error = TRIAL_EXHAUSTED_MESSAGE
      state.playing = false
    }
  }
}

/**
 * 歌词加载的世代号。
 *
 * 跨源补词要发好几次请求，用户很可能中途就切歌了；
 * 没有这个令牌的话，上一首的歌词会在几秒后盖掉当前这首的。
 */
let lyricToken = 0

/**
 * 取歌词。失败不阻断播放 —— 没有歌词也应该能听。
 *
 * 但「当前音源没词」是常态而不是异常：实测酷我同一首歌的多个版本里，
 * 大部分版本的歌词接口返回 0 行（DJ 版、纯音乐、翻唱尤其明显），
 * 而同一首歌在别的平台上往往有完整词。所以这里做两次补全：
 *   1. 没词 -> 按「歌名 + 歌手」去别的音源找同一首，取它的词；
 *   2. 有词但没有翻译/罗马音 -> 去网易云找同一首，借它的 tlyric / romalrc。
 *      酷狗、酷我、咪咕都没有翻译和罗马音接口，网易云是唯一来源。
 */
let lyricRequest = 0
async function requestLyrics(item: MusicItem): Promise<void> {
  const n = ++lyricRequest
  try {
    await access('lyrics', item)
    if (n === lyricRequest && current.value && trackKey(item) === trackKey(current.value)) await loadLyric(item)
  } catch(e) {
    if (n === lyricRequest) { state.lyricLoading=false; toast(e instanceof Error ? e.message : '无法加载歌词') }
  }
}

async function loadLyric(item: MusicItem): Promise<void> {
  const token = ++lyricToken
  state.lyricLoading = true
  state.lyric = ''
  state.tlyric = ''
  state.romalrc = ''
  state.ylyric = ''
  const target = state.playingItem && state.playingItem.id === item.id ? state.playingItem : item

  /** 只有还是同一世代才写回，避免串歌 */
  const commit = (lyric: string, tlyric: string, romalrc: string, ylyric: string): boolean => {
    if (token !== lyricToken) return false
    state.lyric = lyric
    state.tlyric = tlyric
    state.romalrc = romalrc
    state.ylyric = ylyric
    return true
  }

  let lyric = ''
  let tlyric = ''
  let romalrc = ''
  let ylyric = ''

  const ownSource = getSource(target.source)
  try {
    // 酷我/酷狗/咪咕没有歌词接口：直接调会抛 TypeError，先判断再调
    if (ownSource.getLyric) {
      const info = await ownSource.getLyric(target)
      lyric = info.lyric ?? ''
      tlyric = info.tlyric ?? ''
      romalrc = info.romalrc ?? ''
      ylyric = info.ylyric ?? ''
    }
  } catch {
    // 原音源没词或接口失败，都继续往下找
  }

  /**
   * 第一层补全：整首词都没有，去**网易云**借。
   *
   * 之前这里调的是 findSameSong(target)（不限音源），于是从酷我播的歌
   * 很有可能"匹配到"酷狗/咪咕的同名曲 —— 而这两家根本没有歌词接口，
   * 拿回来还是空的。表现就是「部分歌源永远没有歌词」。只有 wy 有公开歌词，
   * 所以先点名找 wy，再退回其他实现了 getLyric 的源。
   */
  if (!lyric.trim()) {
    const wyItem = target.source === 'wy' ? null : await findSameSong(target, 'wy')
    const alt = wyItem ?? await findSameSong(target)
    const altSource = alt ? getSource(alt.source) : null
    if (alt && altSource?.getLyric) {
      try {
        const info = await altSource.getLyric(alt)
        lyric = info.lyric ?? ''
        tlyric = tlyric || (info.tlyric ?? '')
        romalrc = romalrc || (info.romalrc ?? '')
        ylyric = ylyric || (info.ylyric ?? '')
      } catch {
        // 这家也没词
      }
    }
  }

  if (token !== lyricToken) return
  if (lyric.trim()) {
      await access('lyrics', item, true)
      if (!commit(lyric, tlyric, romalrc, ylyric)) return
    }

  // 第二层补全：有词但缺翻译/罗马音/逐字，去网易云借
  if (lyric.trim() && (!tlyric || !romalrc || !ylyric) && target.source !== 'local' && target.source !== 'wy') {
    const wyItem = await findSameSong(target, 'wy')
    if (wyItem) {
      try {
        const info = await getSource('wy').getLyric(wyItem)
        tlyric = tlyric || (info.tlyric ?? '')
        romalrc = romalrc || (info.romalrc ?? '')
        ylyric = ylyric || (info.ylyric ?? '')
      } catch {
        // 网易云也没这首的翻译
      }
    }
  }

  commit(lyric, tlyric, romalrc, ylyric)
  if (token === lyricToken) state.lyricLoading = false
}

/** 取封面（同样不阻断） */
/**
 * 取封面，本音源没有就跨源借一张。
 *
 * 各音源给封面的完整度差别很大：网易云几乎每条都有 al.picUrl，
 * 酷狗的 Image 有时是空模板，咪咕部分条目 imgItems 为空。
 * 以前只问本音源，拿不到就一直显示占位图 —— 用户看到的就是「这首歌没封面」。
 *
 * 兜底策略和歌词一致：先用自己这条记录的 picUrl（最准），
 * 再让本音源 getPic 补一次，最后按同一首歌去别的源借。
 */
async function loadPic(item: MusicItem): Promise<void> {
  const target = state.playingItem && state.playingItem.id === item.id ? state.playingItem : item
  if (isWebBlockedTrack(target)) {
    state.picUrl = ''
    return
  }
  state.picUrl = safeImageUrl(target.picUrl, '')
  if (state.picUrl) return
  try {
    const info = await getSource(target.source).getPic(target)
    state.picUrl = safeImageUrl(info.url, '')
  } catch {
    // 本音源取不到，继续跨源
  }
  if (state.picUrl) return
  // 跨源借封面：同一首歌在别家通常带图
  try {
    const alt = await findSameSong(target)
    if (alt && alt.picUrl) {
      state.picUrl = safeImageUrl(alt.picUrl, '')
      return
    }
    if (alt) {
      const info = await getSource(alt.source).getPic(alt)
      if (info.url) state.picUrl = safeImageUrl(info.url, '')
    }
  } catch {
    // 借不到就保持占位图，不影响播放
  }
}

export function usePlayer() {
  /**
   * 搜索。
   *
   * 原来只查 wy 一家。内核现在有 wy/kw/mg/kg 四个能真取到音频的音源，
   * 只查一家等于把另外三家的曲库白白丢掉 —— 尤其 wy 大量 VIP 曲目
   * 拿不到地址，而同一首歌在 kw/mg 上往往是免费的。
   *
   * 并发查所有已注册的音源，按 (source, songmid) 去重后合并。
   * 单个音源失败不影响其它（搜「自由听歌」时最怕一个源超时就整页报错）。
   */
  async function search(keyword: string, page = 1, limit = 30) {
    const kw = keyword.trim()
    if (!kw) return { list: [], total: 0, page, limit, source: 'wy' as const }

    // 仅搜索完整曲库音源（排除仅提供 30s 试听的公开兜底源，避免把试听混入搜索主列表）
    const ids = listSources().filter(
      id => hasSource(id) && Boolean(getSource(id).musicSearch) && !PREVIEW_ONLY_SOURCES.has(id),
    )
    if (!ids.length) throw new Error('当前没有可用的音源')

    const results = await Promise.all(
      ids.map(id =>
        getSource(id).musicSearch!(kw, page, limit).catch(() => null),
      ),
    )

    const seen = new Set<string>()
    const list: MusicItem[] = []
    let total = 0
    for (const r of results) {
      if (!r) continue
      total += r.total
      for (const it of r.list) {
        const key = it.source + '-' + String(it.songmid)
        if (seen.has(key)) continue
        seen.add(key)
        list.push(it)
      }
    }
    if (!list.length && results.every(r => r === null)) {
      throw new Error('所有音源都没有响应，请检查网络')
    }
    return { list, total, limit, page, source: 'wy' as const }
  }

  /** 播放指定曲目：把它插入队列并立即播放 */
  async function play(item: MusicItem, queue?: MusicItem[]): Promise<void> {
    if (isWebBlockedTrack(item)) {
      toast('本地歌曲仅支持在桌面端播放')
      return
    }
    const seq = ++selection
    try { await access('play', item) }
    catch (e) { if(seq===selection) toast(e instanceof Error ? e.message : '请先登录'); return }
    if (seq !== selection) return
    lyricRequest++
    lyricToken++
    state.lyric = state.tlyric = state.romalrc = state.ylyric = ''
    const nextQueue = queue?.length ? filterWebTracks(queue) : undefined
    if (nextQueue?.length) {
      state.queue = nextQueue
      state.index = nextQueue.findIndex(x => x.songmid === item.songmid && x.source === item.source)
      if (state.index < 0) {
        state.queue = [item, ...nextQueue]
        state.index = 0
      }
    } else if (nextQueue) {
      state.queue = [item]
      state.index = 0
    } else {
      const at = state.queue.findIndex(x => x.songmid === item.songmid && x.source === item.source)
      if (at >= 0) state.index = at
      else {
        state.queue = [...state.queue, item]
        state.index = state.queue.length - 1
      }
    }
    const token = ++playToken
    state.currentTime = 0
    state.duration = 0
    state.trialRetried = false
    state.isPreview = false
    state.previewNote = ''
    state.playingItem = null
    state.actualSource = null
    state.actualSourceLabel = ''
    state.sourceSwitched = false
    state.manualSource = null
    state.sourceAttempts = []
    streamAttempt = 0
    badSources.clear()
    stopPlayback()
    pendingResume = restoredPosition?.key === trackKey(item) ? restoredPosition.time : resumeAt(item)
    restoredPosition = null
    // Lyrics and subtitles can be available even when stream resolution fails.
    if (!musicWeb || state.lyricOpen || hasNativeLyricShell()) void requestLyrics(item)
    else if (!location.hash.startsWith('#/player')) state.lyricLoading = false
    await resolveAndPlay(item, 0, { token, allowCrossSource: true, queueItem: item })
    if (token === playToken && !state.error) void loadPic(item)
  }

  /**
   * 单曲点播：先加入试听列表，再以**试听列表**作为播放队列。
   *
   * 这是 lx-music 的心智模型，也是它和「播放历史」最容易混淆的地方：
   * 在搜索页点一首歌，队列不是搜索结果，而是你的试听列表 ——
   * 所以点完之后「下一首」是你之前点过的歌，不是搜索结果的下一行。
   *
   * 带队列的 play()（专辑、歌单、每日推荐）不走这里：
   * 那些场景下队列就是用户点进来的那个列表，塞进试听列表反而会污染它。
   */
  async function playSong(item: MusicItem): Promise<void> {
    if (isWebBlockedTrack(item)) {
      await play(item)
      return
    }
    await library.addToTrial(item)
    const list = filterWebTracks(library.trial)
    if (!list.length) {
      await play(item)
      return
    }
    await play(item, list)
  }

  /**
   * 从 start 出发按 step 找下一首「没被标记不喜欢」的歌。
   *
   * 整队列都被屏蔽时返回 -1 —— 调用方必须停下，不能退回去放第一首：
   * 继续放就是放用户明确说过不想听的东西。宁可静音也不要自作聪明。
   */
  function findPlayable(start: number, step: 1 | -1): number {
    const total = state.queue.length
    for (let k = 1; k <= total; k++) {
      const i = (((start + step * k) % total) + total) % total
      const item = state.queue[i]
      if (item && !library.isDisliked(item)) return i
    }
    return -1
  }

  /**
   * 播下一首。
   *
   * auto=true 表示是「一首放完了自动进下一首」，这时要遵守播放模式：
   * 单曲循环重放当前、随机抽一首、顺序播到末尾就停。
   *
   * 无论自动还是手动，都会跳过「不喜欢」的歌 —— 与 lx-music 一致。
   * 从列表里直接点某首歌不受限制：那是用户的明确选择，不该拦。
   */
  async function next(auto = false): Promise<void> {
    if (!state.queue.length) return

    if (auto && state.mode === 'single') {
      const item = state.queue[state.index]
      // 当前这首刚被标记不喜欢：不再重播，按列表往下走
      if (item && !library.isDisliked(item)) {
        // 重取一次流再播：某些 CDN 地址带时效，直接 seek(0) 可能已经过期
        seek(0)
        if (state.url) { state.playing = true; return }
        await play(item)
        return
      }
    }

    if (state.mode === 'shuffle' && state.queue.length > 1) {
      // 先把可播的候选挑出来再随机，而不是「抽到屏蔽的再重抽」——
      // 后者在屏蔽比例高时会连着抽很多次，切歌手感变卡。
      const candidates: number[] = []
      for (let i = 0; i < state.queue.length; i++) {
        if (i === state.index) continue
        const item = state.queue[i]
        if (item && !library.isDisliked(item)) candidates.push(i)
      }
      if (!candidates.length) {
        state.playing = false
        return
      }
      state.index = candidates[Math.floor(Math.random() * candidates.length)]!
      const picked = state.queue[state.index]
      if (picked) await play(picked)
      return
    }

    const atEnd = state.index >= state.queue.length - 1
    if (auto && state.mode === 'order' && atEnd) {
      // 顺序播放：播完最后一首就停，不要偷偷回到第一首
      state.playing = false
      return
    }

    const target = findPlayable(state.index, 1)
    if (target < 0) {
      state.playing = false
      return
    }
    state.index = target
    const item = state.queue[state.index]
    if (item) await play(item)
  }

  async function prev(): Promise<void> {
    if (!state.queue.length) return
    const target = findPlayable(state.index, -1)
    if (target < 0) return
    state.index = target
    const item = state.queue[state.index]
    if (item) await play(item)
  }

  /** 播放模式循环切换：顺序 -> 列表循环 -> 单曲循环 -> 随机 */
  const MODE_ORDER: PlayMode[] = ['order', 'loop', 'single', 'shuffle']
  const MODE_LABEL: Record<PlayMode, string> = {
    order: '顺序播放',
    loop: '列表循环',
    single: '单曲循环',
    shuffle: '随机播放',
  }

  function cycleMode(): PlayMode {
    const at = MODE_ORDER.indexOf(state.mode)
    state.mode = MODE_ORDER[(at + 1) % MODE_ORDER.length] ?? 'loop'
    return state.mode
  }

  function modeLabel(): string {
    return MODE_LABEL[state.mode]
  }

  /** 桌面歌词浮层开关（底栏「词」+ L 快捷键） */
  function toggleLyric(): void {
    state.lyricOpen = !state.lyricOpen
    if (state.lyricOpen && current.value) void requestLyrics(current.value)
  }

  /** 静音：记住原音量，再按还原 */
  function toggleMute(): void {
    if (state.volume > 0) {
      state.volumeBeforeMute = state.volume
      state.volume = 0
    } else {
      state.volume = state.volumeBeforeMute || 0.7
    }
  }

  /**
   * 播放 / 暂停。
   *
   * 关键点：**不要在这里直接翻转 state.playing**，而是只在"当前没有曲目"时
   * 才需要真正去取流播放。有曲目时交给 <audio> 的 play/pause 事件回灌，
   * 否则会和 AudioHost 的 watch 形成互相打架的两个真相来源 ——
   * 点了暂停、watch 又看到 playing=true 把音频播回去。
   */
  function toggle(): void {
    const item = current.value
    if (!item) {
      toast('播放列表为空，请先搜索并选择一首歌')
      return
    }
    if (state.loading) {
      toast('正在加载音频，请稍候')
      return
    }
    if (!state.url) {
      // 还没取到地址（比如首次点播放），走完整的取流流程
      void play(item)
      return
    }
    if (!state.playing && musicWeb) {
      const token = playToken
      void access('play', item, true).then(() => { if (token === playToken) state.playing = true })
        .catch(e => toast(String(e)))
      return
    }
    state.playing = !state.playing
  }

  /** 跳转到指定秒数；由 <audio> 宿主真正执行 */
  function seek(time: number): void {
    const t = Math.max(0, Number(time) || 0)
    state.currentTime = t
    if (restoredPosition) restoredPosition.time = t
    if (seekHandler) seekHandler(t)
  }

  /**
   * 手动选源 / 恢复自动回退。
   */
  async function selectSource(target: SourceId | 'auto'): Promise<{ ok: boolean; message: string; isPreview?: boolean }> {
    const queueItem = current.value
    if (!queueItem) return { ok: false, message: '当前没有播放歌曲' }
    if (queueItem.source === 'local') return { ok: false, message: '本地歌曲不支持切换在线音源' }

    if (target === 'auto') {
      const token = ++playToken
      state.manualSource = null
      state.trialRetried = false
      streamAttempt = 0
      badSources.clear()
      stopPlayback()
      await resolveAndPlay(queueItem, 0, { token, allowCrossSource: true, queueItem })
      if (token !== playToken) return { ok: false, message: '已切换曲目' }
      if (!state.error) {
        if (!musicWeb || state.lyricOpen || hasNativeLyricShell() || location.hash.startsWith('#/player')) void requestLyrics(queueItem)
        void loadPic(queueItem)
        const label = state.actualSourceLabel || sourceDisplayName(queueItem.source)
        return {
          ok: true,
          isPreview: state.isPreview,
          message: state.isPreview ? `自动回退：已切换至 ${label}（试听）` : `自动回退：正在使用 ${label}`,
        }
      }
      return { ok: false, message: state.error }
    }

    if (!hasSource(target)) {
      return { ok: false, message: `${sourceDisplayName(target)} 暂不可用` }
    }

    const originalToken = playToken
    const label = sourceDisplayName(target)
    const candidate = queueItem.source === target ? queueItem : await findSameSong(queueItem, target)
    if (originalToken !== playToken) return { ok: false, message: '已切换曲目' }
    if (!candidate) {
      state.sourceAttempts = mergeAttempts(state.sourceAttempts, [{
        source: target,
        label,
        status: 'failed',
        reason: '未找到同录音正版匹配',
      }])
      return { ok: false, message: `${label} 未找到同录音正版匹配` }
    }

    let outcome
    try {
      await access('play', queueItem)
      // 仅手动点选 Apple 官方试听时允许片段，会员自动播放仍只匹配完整版。
      outcome = await resolveWithFallback(candidate, state.preferredQuality, {
        allowCrossSource: false, fullOnly: target !== 'it' && membersOnlyFull(),
      })
      if (originalToken !== playToken) return { ok: false, message: '已切换曲目' }
      await access('play', queueItem, true)
    } catch (e) {
      if (e instanceof FallbackError) {
        state.sourceAttempts = mergeAttempts(state.sourceAttempts, e.attempts)
      } else {
        state.sourceAttempts = mergeAttempts(state.sourceAttempts, [{
          source: target,
          label,
          status: 'failed',
          reason: summarizeSourceError(e),
        }])
      }
      return { ok: false, message: `${label} 不可播放：${summarizeSourceError(e)}` }
    }

    if (originalToken !== playToken) return { ok: false, message: '已切换曲目' }
    const token = ++playToken
    clearMatch()
    state.manualSource = target
    state.trialRetried = !!outcome.info.isPreview
    state.isPreview = !!outcome.info.isPreview
    state.loading = false
    pendingResume = null
    state.error = ''
    state.sourceAttempts = mergeAttempts(state.sourceAttempts, outcome.attempts)
    state.url = outcome.info.url
    state.quality = outcome.info.quality
    state.streamFormat = formatStream(outcome.info)
    state.playingItem = candidate
    state.actualSource = candidate.source
    state.actualSourceLabel = label
    state.sourceSwitched = candidate.source !== queueItem.source
    if (candidate.picUrl) state.picUrl = safeImageUrl(candidate.picUrl, '')

    try {
      if (playUrl) await playUrl(outcome.info.url)
      if (token !== playToken) return { ok: false, message: '已切换曲目' }
      state.playing = true
      if (outcome.info.isPreview) {
        state.isPreview = true
        state.previewNote = outcome.info.previewReason || '当前仅播放平台试听片段，完整版需对应平台会员或授权'
        state.trialRetried = true
      } else {
        state.isPreview = false
        state.previewNote = ''
      }
      if (!musicWeb || state.lyricOpen || location.hash.startsWith('#/player')) void requestLyrics(queueItem)
      void loadPic(queueItem)
      return {
        ok: true,
        isPreview: state.isPreview,
        message: target === 'it' ? '正在播放 Apple 官方试听片段' : state.isPreview ? `已切换到 ${label}（试听）` : `已切换到 ${label}`,
      }
    } catch (e) {
      if (token !== playToken) return { ok: false, message: '已切换曲目' }
      state.sourceAttempts = mergeAttempts(state.sourceAttempts, [{
        source: target,
        label,
        status: 'failed',
        reason: `音频加载失败（${summarizeSourceError(e)}）`,
      }])
      const errMsg = describePlayError(e)
      state.error = errMsg
      stopPlayback()
      return { ok: false, message: `${label} 加载失败：${errMsg}` }
    }
  }

  /** 切换音质后立刻用新音质重取当前曲目 */
  async function setQuality(q: Quality): Promise<void> {
    if (!qualityOrder.includes(q)) return
    state.preferredQuality = q
    try { localStorage.setItem(QUALITY_KEY, q) } catch { /* Session only. */ }
    const item = current.value
    if (!item) state.quality = q
    if (item) {
      pendingResume = state.currentTime
      const token = ++playToken
      streamAttempt = 0
      state.trialRetried = false
      const target = state.manualSource && state.playingItem?.source === state.manualSource ? state.playingItem : item
      await resolveAndPlay(target, 0, {
        token,
        allowCrossSource: state.manualSource === null,
        queueItem: item,
      })
    }
  }

  // 挂只读诊断视图到 __lxmn，供测试与排障核对实际音源与每源失败原因（不含任何私密凭据）
  const diag = (globalThis as unknown as { __lxmn?: Record<string, unknown> }).__lxmn
  if (diag) {
    diag.playerState = () => ({
      requestedKey: current.value ? `${current.value.source}:${current.value.songmid}` : null,
      requestedSource: current.value?.source ?? null,
      actualSource: state.actualSource,
      actualSourceLabel: state.actualSourceLabel,
      sourceSwitched: state.sourceSwitched,
      manualSource: state.manualSource,
      isPreview: state.isPreview,
      previewNote: state.previewNote,
      error: state.error,
      attempts: state.sourceAttempts.map(a => ({ ...a })),
    })
  }

  return {
    requestLyrics,
    state: readonly(state) as Readonly<PlayerState>,
    current,
    availableSources,
    qualityOrder,
    search, play, playSong, selectSource, next, prev, toggle, seek, setQuality,
    cycleMode, modeLabel, MODE_LABEL,
    shuffleQueue, clearResumePositions,
    toggleLyric, toggleMute,
    /** 流地址失效/加载超时后的自愈（AudioHost 调用，用户无感） */
    recoverStreamError,
    /** 取一条当前可用的流地址（下载用，不触发播放） */
    ensureStreamUrl,
    /** 用户手动「重试」：始终重试当前队列曲目，绝不复用上一首残留的 playingItem */
    retry: async () => {
      const queueItem = current.value
      if (!queueItem) return
      const token = ++playToken
      streamAttempt = 0
      state.trialRetried = false
      badSources.clear()
      const target = state.manualSource && state.playingItem?.source === state.manualSource ? state.playingItem : queueItem
      await resolveAndPlay(target, 0, {
        token,
        allowCrossSource: state.manualSource === null,
        queueItem,
      })
    },
    /** 组件回灌：<audio> 的进度/时长 */
    reportTime: (t: number) => {
      state.currentTime = t
      rememberPosition(state.queue[state.index] ?? null, t)
    },
    reportDuration: (d: number) => {
      state.duration = d
      // 拿到真实时长后才可能发现「只给了试听片段」
      if (looksLikeTrialClip(d)) void retryAfterTrialClip()
    },
    setVolume: (v: number) => { state.volume = v },
    /**
     * 改播放速度。
     *
     * 手机上「变速不变调」是系统播放器的能力；桌面 <audio> 默认也会做
     * 时间伸缩（Chromium 的 preservePitch 默认开启），所以这里不用额外处理。
     */
    setRate: (r: number) => {
      const v = Math.min(RATE_MAX, Math.max(RATE_MIN, Number(r) || 1))
      state.rate = v
      try { localStorage.setItem(RATE_KEY, String(v)) } catch { /* 隐私模式写不进去 */ }
    },
    RATE_OPTIONS: [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const,
    setPlaying: (p: boolean) => { state.playing = p; if (p) state.error = '' },
    setError: (msg: string) => { state.error = msg },
    clearError: () => { state.error = '' },
  }
}

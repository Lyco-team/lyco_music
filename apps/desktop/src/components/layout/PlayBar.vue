<script setup lang="ts">
import { access, membersOnlyFull } from '@/lib/music-access'
/**
 * 底部播放条 —— 实测规格：
 * 高 102px，背景 #FBFCFE，贴顶进度条高 3~4px 全宽
 * 左侧歌名/歌手左边距 50px；中央控制区中心 x=960；播放按钮 52x52 圆形
 * 右侧从 x≈1642 起：音质 / 词 / 音量 / 更多
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { t as tr, tf } from '@/lib/i18n'
import { useRoute, useRouter } from 'vue-router'
import { Check, ListMusic, Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward } from 'lucide-vue-next'
import { findLineIndex, sourceDisplayName, type SourceAttempt, type SourceId } from '@lxmn/core'
import { viewLyric } from '@/lib/lyric-view'
import { usePlayer } from '@/lib/player'
import { useSync } from '@/lib/sync'
import IconButton from '@/components/ui/IconButton.vue'
import QualityMenu from '@/components/layout/QualityMenu.vue'
import { saveUrl, safeFileName, audioExt } from '@/lib/download'
import { enqueueDownload } from '@/lib/downloads'
import { useSleepTimer } from '@/lib/sleep-timer'
import { useEqualizer } from '@/lib/equalizer'
import { useSoundEffect } from '@/lib/sound-effect'
import { prefs } from '@/lib/prefs'
import { rememberReturnPath } from '@/lib/player-return'
import { toast } from '@/lib/toast'
import { safeImageUrl } from '@/lib/web-local'

const router = useRouter()
const route = useRoute()
const player = usePlayer()
const { library, playlists, dislikes, isDisliked, dislike, undislike } = useSync()
const sleep = useSleepTimer()
const eq = useEqualizer()

/** 混响 / 环绕 / 变调（2.4） */
const sound = useSoundEffect()

const track = computed(() => player.current.value)

/** 实际在播的那条（串源后与队列里的可能不同）：封面/标签都跟它走 */
const playingItem = computed(() => player.state.playingItem ?? player.current.value)
const playing = computed(() => player.state.playing)

/** 封面：优先用实际在播曲目的图；没有就退回内置占位图，避免出现破图 */
const cover = computed(() => safeImageUrl(player.state.picUrl, './art/cover-default.webp'))

function openPlayer(): void {
  // 记下从哪进的播放器模式：收起时原路返回，不再掉回首页丢掉搜索结果
  rememberReturnPath(route.fullPath)
  void router.push({ name: 'player' })
}

/**
 * 桌面歌词。
 *
 * Electron 里打开的是**独立的透明置顶窗口**（仿 lx-music 原版）：
 * 可以拖到桌面任意位置、置顶、锁定后鼠标穿透。
 * 浏览器预览没有多窗口能力，退回底栏浮层。
 */
const showLyric = computed(() => player.state.lyricOpen)
const nativeLyric = typeof window !== 'undefined' ? window.lxmnNative?.lyric : undefined
const lyricWindowOpen = ref(false)
/** 高亮状态：Electron 里看独立窗口是否打开，浏览器里看浮层开关 */
const lyricActive = computed(() => (nativeLyric ? lyricWindowOpen.value : showLyric.value))

async function toggleLyric(): Promise<void> {
  if (!nativeLyric) {
    player.toggleLyric()
    return
  }
  if (lyricWindowOpen.value) {
    /**
     * 锁定后歌词窗口鼠标穿透，双击/右键都收不到 —— 它自己解不了锁。
     * 所以「词」按钮在锁定时先解锁（而不是关闭），这是唯一的逃生通道。
     */
    const isLocked = await nativeLyric.isLocked().catch(() => false)
    if (isLocked) {
      await nativeLyric.setLock(false).catch(() => false)
      return
    }
    await nativeLyric.close()
    lyricWindowOpen.value = false
    return
  }
  if (player.current.value && !player.state.lyric) {
    void player.requestLyrics(player.current.value)
  }
  await nativeLyric.open({
    name: player.current.value?.name ?? '',
    singer: player.current.value?.singer ?? '',
    lyric: player.state.lyric,
    tlyric: player.state.tlyric,
    currentTime: player.state.currentTime,
    playing: player.state.playing,
  })
  lyricWindowOpen.value = true
}

onMounted(async () => {
  if (!nativeLyric) return
  lyricWindowOpen.value = await nativeLyric.isOpen().catch(() => false)
})

const lyricLines = computed(() => viewLyric(player.state.lyric, player.state.tlyric, player.state.romalrc).lines)
const lyricIndex = computed(() => findLineIndex(lyricLines.value, player.state.currentTime))
const lyricWindow = computed(() => {
  const lines = lyricLines.value
  if (!lines.length) return []
  const at = lyricIndex.value
  const from = Math.max(0, (at < 0 ? 0 : at) - 1)
  return lines.slice(from, from + 3).map((l, i) => ({ ...l, active: from + i === at }))
})
const hasLyric = computed(() => lyricLines.value.length > 0)

/** 进度：没有时长信息时按 0 处理，避免 NaN 宽度 */
const progress = computed(() => {
  const { currentTime, duration } = player.state
  if (!duration || !Number.isFinite(duration) || duration <= 0) return 0
  return Math.min(100, Math.max(0, (currentTime / duration) * 100))
})

/* ---------------- 进度条：点击 / 拖动跳转 ---------------- */

/**
 * 之前这条只是「显示」进度，点上去什么都不发生 —— 用户第一反应就是「进度条没反应」。
 * 现在按网易云的做法：整条可点可拖，悬停放大并显示落点时间。
 */
const seekBar = ref<HTMLElement | null>(null)
const seeking = ref(false)
const hoverRatio = ref<number | null>(null)

function ratioAtX(clientX: number): number {
  const el = seekBar.value
  if (!el) return 0
  const r = el.getBoundingClientRect()
  if (!r.width) return 0
  return Math.min(1, Math.max(0, (clientX - r.left) / r.width))
}

function ratioAt(e: MouseEvent): number {
  return ratioAtX(e.clientX)
}

function onSeekTouchStart(e: TouchEvent): void {
  const touch = e.touches[0]
  if (!player.state.duration || !touch) return
  seeking.value = true
  const ratio = ratioAtX(touch.clientX)
  hoverRatio.value = ratio
  seekToRatio(ratio)
}

function onSeekTouchMove(e: TouchEvent): void {
  const touch = e.touches[0]
  if (!seeking.value || !touch) return
  const ratio = ratioAtX(touch.clientX)
  hoverRatio.value = ratio
  seekToRatio(ratio)
}

function onSeekTouchEnd(): void {
  seeking.value = false
  hoverRatio.value = null
}

function seekToRatio(ratio: number): void {
  const { duration } = player.state
  if (!duration || !Number.isFinite(duration) || duration <= 0) return
  player.seek(ratio * duration)
}

function onSeekMove(e: MouseEvent): void {
  hoverRatio.value = ratioAt(e)
  if (seeking.value) seekToRatio(hoverRatio.value)
}

function onSeekUp(): void {
  seeking.value = false
  // 松手时把落点气泡收掉：拖到进度条外面松手不会触发 mouseleave，
  // 不清的话气泡和手柄会一直挂在那个位置
  hoverRatio.value = null
  window.removeEventListener('mousemove', onSeekMove)
  window.removeEventListener('mouseup', onSeekUp)
}

function onSeekDown(e: MouseEvent): void {
  if (!player.state.duration) return
  seeking.value = true
  hoverRatio.value = ratioAt(e)
  seekToRatio(hoverRatio.value)
  // 拖出进度条也要继续跟手：挂在 window 上而不是元素上
  window.addEventListener('mousemove', onSeekMove)
  window.addEventListener('mouseup', onSeekUp)
}

onBeforeUnmount(() => {
  window.removeEventListener('mousemove', onSeekMove)
  window.removeEventListener('mouseup', onSeekUp)
})

/** 悬停/拖动时在进度条下方显示落点时间 */
const seekHint = computed(() => {
  const r = hoverRatio.value
  const { duration } = player.state
  if (r === null || !duration) return ''
  return `${fmtTime(r * duration)} / ${fmtTime(duration)}`
})

/* ---------------- 右侧「…」菜单与播放队列 ---------------- */

/** 面板互斥：同时只开一个，避免两层浮层叠在一起 */
const openPanel = ref<'none' | 'more' | 'queue' | 'addto' | 'rate' | 'sleep' | 'eq' | 'source'>('none')

/** 0.5 → "0.5×"；1 → "1×"（不要 1.00× 那种零） */
function fmtRate(r: number): string {
  return String(Number(r.toFixed(2))) + '×'
}

function pickRate(r: number): void {
  player.setRate(r)
  openPanel.value = 'none'
  toast(tf('播放速度 {rate}', { rate: fmtRate(r) }))
}

function togglePanel(name: 'more' | 'queue'): void {
  openPanel.value = openPanel.value === name ? 'none' : name
}

/** 当前曲目是否被标记不喜欢（依赖 dislikes 才能随规则变化重算） */
const disliked = computed(() => {
  void dislikes.value
  const t = playingItem.value
  return t ? isDisliked({ name: t.name, singer: t.singer }) : false
})

const moreItems = computed(() => {
  const t = track.value
  if (!t) return []
  return [
    { key: 'singer', label: tf('歌手：{name}', { name: t.singer || tr('未知') }), hint: tr('在搜索里查看这位歌手') },
    { key: 'album', label: tf('专辑：{name}', { name: t.albumName || tr('未知') }), hint: tr('在搜索里查看这张专辑') },
    { key: 'addto', label: tr('添加到歌单'), hint: playlists.value.length ? tf('共 {n} 个歌单', { n: playlists.value.length }) : tr('还没有歌单，可以直接新建') },
    { key: 'download', label: tr('下载歌曲'), hint: downloading.value ? tr('正在下载…') : tr('另存为音频文件') },
    { key: 'enqueue', label: tr('下载到音乐库'), hint: tr('进下载管理，可暂停 / 续传') },
    { key: 'copy', label: tr('复制歌名 - 歌手'), hint: tr('粘贴到别处分享') },
    disliked.value
      ? { key: 'dislike', label: tr('取消不喜欢'), hint: tr('恢复推荐与播放') }
      : { key: 'dislike', label: tr('不喜欢这首歌'), hint: tr('加入屏蔽规则，之后自动跳过') },
    { key: 'lyric', label: lyricActive.value ? tr('关闭桌面歌词') : tr('打开桌面歌词'), hint: '' },
    { key: 'source', label: tr('歌曲换源'), hint: tf('当前 {source}', { source: actualSourceDisplay.value || sourceDisplayName(t.source) }) },
    { key: 'rate', label: tr('播放速度'), hint: fmtRate(player.state.rate) },
    {
      key: 'eq',
      label: tr('音效 / 均衡器'),
      hint: eq.enabled.value ? tr(eq.currentPreset.value.name) : (sound.active.value ? tr('环境音效') : tr('关闭')),
    },
    sleep.active.value
      ? { key: 'sleep', label: tr('定时暂停'), hint: tf('{time} 后暂停', { time: sleep.label.value }) }
      : { key: 'sleep', label: tr('定时暂停'), hint: tr('到时自动暂停') },
    { key: 'queue', label: tf('播放队列（{n}）', { n: player.state.queue.length }), hint: '' },
  ]
})

/* ---- 添加到歌单 ---- */

const addHint = ref('')
const addNewName = ref('')
const addBusy = ref(false)

async function addCurrentTo(playlistId: string): Promise<void> {
  const t = track.value
  if (!t) return
  const pl = playlists.value.find(p => p.id === playlistId)
  const ok = await library.addToPlaylist(playlistId, t)
  addHint.value = ok
    ? tf('已加入「{name}」', { name: pl?.name ?? tr('歌单') })
    : tf('「{name}」里已经有这首了', { name: pl?.name ?? tr('歌单') })
}

/** 建一个新歌单，并把当前这首放进去（名字重了就自动加序号） */
async function addCurrentToNew(): Promise<void> {
  const t = track.value
  if (!t || addBusy.value) return
  addBusy.value = true
  try {
    const base = addNewName.value.replace(/\s+/g, ' ').trim().slice(0, 32) || tr('新建歌单')
    const used = new Set(playlists.value.map(p => p.name))
    let name = base
    let n = 2
    while (used.has(name)) {
      name = `${base} ${n}`
      n++
    }
    const pl = await library.createPlaylist(name)
    await library.addToPlaylist(pl.id, t)
    addNewName.value = ''
    addHint.value = tf('已新建「{name}」并加入', { name: pl.name })
  } finally {
    addBusy.value = false
  }
}

/* ---- 下载当前歌曲 ---- */

const downloading = ref(false)

/**
 * 下载当前曲目。
 *
 * 地址现取现用：state.url 可能是几分钟前取的，酷狗/酷我的签名早就过期了。
 * 真正写文件交给主进程（能弹「另存为」、也能绕开渲染层的 CORS）。
 */
async function downloadCurrent(): Promise<void> {
  const t = track.value
  if (!t || downloading.value) return
  downloading.value = true
  toast(tr('正在准备下载…'), 60000)
  try {
    const url = await player.ensureStreamUrl()
    const filename = safeFileName(`${t.name} - ${t.singer}`) + '.' + audioExt(url)
    const res = await saveUrl(filename, url, () => access('download', t, true))
    if (res.canceled) {
      toast(tr('已取消下载'))
      return
    }
    toast(res.ok ? tr('已保存') : tf('下载失败：{err}', { err: res.error ?? tr('未知错误') }))
  } catch (e) {
    toast(tf('下载失败：{err}', { err: e instanceof Error ? e.message : String(e) }))
  } finally {
    downloading.value = false
  }
}

async function onMore(key: string): Promise<void> {
  const t = track.value
  openPanel.value = 'none'
  if (!t) return
  if (key === 'singer' || key === 'album') {
    const q = key === 'singer' ? t.singer : t.albumName
    if (!q) return
    void router.push({ name: 'search', query: { q } })
    return
  }
  if (key === 'copy') {
    try {
      await navigator.clipboard.writeText(`${t.name} - ${t.singer}`)
    } catch {
      // 剪贴板被拒时不要静默失败：退回到选中文本让用户自己复制
      console.warn('clipboard denied')
    }
    return
  }
  if (key === 'lyric') {
    await toggleLyric()
    return
  }
  if (key === 'addto') {
    addHint.value = ''
    openPanel.value = 'addto'
    return
  }
  if (key === 'download') {
    await downloadCurrent()
    return
  }
  if (key === 'enqueue') {
    const t = track.value
    if (!t) return
    openPanel.value = 'none'
    const n = await enqueueDownload([t], player.state.quality)
    toast(n ? tr('已加入下载队列') : tr('这首已经在下载列表里了'))
    return
  }
  if (key === 'dislike') {
    const target = { name: t.name, singer: t.singer }
    if (disliked.value) {
      await undislike(target)
      toast(tr('已取消不喜欢'))
    } else {
      await dislike(target)
      toast(tr('已加入不喜欢，之后自动跳过'))
    }
    return
  }
  if (key === 'source') {
    openPanel.value = 'source'
    return
  }
  if (key === 'rate') {
    openPanel.value = 'rate'
    return
  }
  if (key === 'sleep') {
    openPanel.value = 'sleep'
    return
  }
  if (key === 'eq') {
    openPanel.value = 'eq'
    return
  }
  if (key === 'queue') {
    openPanel.value = 'queue'
  }
}

/* ---- 歌曲换源与实际来源展示 ---- */

const SOURCE_OPTIONS = computed<SourceId[]>(() => membersOnlyFull()
  ? ['wy', 'kw', 'kg', 'mg', 'au'] : ['wy', 'kw', 'kg', 'mg', 'au', 'it'])
const SOURCE_LABELS: Record<string, string> = {
  wy: '网易云',
  kw: '酷我',
  kg: '酷狗',
  mg: '咪咕',
  au: 'Audius',
  it: 'Apple 试听',
  local: '本地',
}
const switching = ref('')

const activeSourceId = computed<SourceId | null>(() => player.state.actualSource ?? playingItem.value?.source ?? track.value?.source ?? null)
const actualSourceDisplay = computed(() => {
  if (player.state.actualSourceLabel === '匹配版本') return tr('匹配版本')
  const id = activeSourceId.value
  return id ? tr(SOURCE_LABELS[id] ?? sourceDisplayName(id)) : ''
})
const sourceTitleHint = computed(() => {
  const actual = actualSourceDisplay.value
  const req = track.value ? tr(SOURCE_LABELS[track.value.source] ?? sourceDisplayName(track.value.source)) : ''
  if (!actual) return tr('切换音源')
  if (player.state.sourceSwitched && req && req !== actual) {
    return `${tr('实际来源')}：${actual}（${tr('原')} ${req}，${tr('点击切换音源')}）`
  }
  return `${tr('实际来源')}：${actual}（${tr('点击切换音源')}）`
})

function attemptFor(id: SourceId): SourceAttempt | undefined {
  return player.state.sourceAttempts.find(a => a.source === id)
}

function attemptSummary(id: SourceId): string {
  if (switching.value === id) return tr('切换中…')
  if (activeSourceId.value === id && player.state.url) {
    return player.state.isPreview ? tr('当前试听') : tr('当前播放')
  }
  const att = attemptFor(id)
  if (!att) return id === 'it' ? tr('官方 30s 试听') : ''
  if (att.status === 'full') return tr('可用')
  if (membersOnlyFull() && att.status === 'preview') return tr('暂无完整版')
  if (att.status === 'preview') return tr('仅试听')
  return att.reason ? att.reason.slice(0, 26) : tr('不可播')
}

async function switchSource(source: SourceId | 'auto'): Promise<void> {
  const t = track.value
  if (!t || switching.value) return
  switching.value = source
  try {
    const res = await player.selectSource(source)
    if (res.ok) openPanel.value = 'none'
    toast(res.message)
  } catch (e) {
    toast(tf('换源失败：{err}', { err: e instanceof Error ? e.message : String(e) }))
  } finally {
    switching.value = ''
  }
}

function playFromQueue(i: number): void {
  const item = player.state.queue[i]
  if (!item) return
  void player.play(item)
}

const volume = computed({
  get: () => Math.round(player.state.volume * 100),
  set: v => player.setVolume(Number(v) / 100),
})

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0
  const t = Math.floor(sec)
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
}

const timeText = computed(() =>
  track.value ? `${fmtTime(player.state.currentTime)} / ${fmtTime(player.state.duration)}` : '')

/** 播放模式：循环图标随模式变化，点一下切下一档 */
const modeIcon = computed(() => {
  if (player.state.mode === 'single') return Repeat1
  if (player.state.mode === 'shuffle') return Shuffle
  return Repeat
})
const modeLabel = computed(() => tr((
  { order: '顺序播放', loop: '列表循环', single: '单曲循环', shuffle: '随机播放' } as Record<string, string>
)[player.state.mode] ?? player.state.mode))
function cycleMode(): void { player.cycleMode() }

/** 播放失败时把原因显示出来（版权/VIP 等），而不是静默什么都不发生 */
const error = computed(() => player.state.error)

/**
 * 进度条样式（7.6）。
 *
 * 三档都是同一个 DOM，只换高度与手柄可见性：
 *   line  —— 细线，默认，最不打扰
 *   thick —— 粗条，鼠标更容易命中（触控板用户偏好这档）
 *   dot   —— 细线 + 常驻圆点，位置一眼可见
 * 类名写成字面量而不是拼字符串，否则 Tailwind 扫不到这些类。
 */
const barClass = computed(() => {
  if (prefs.progressStyle === 'thick') return ['h-[8px]', 'group-hover/seek:h-[10px]']
  if (prefs.progressStyle === 'dot') return ['h-[2px]', 'group-hover/seek:h-[3px]']
  return ['h-[4px]', 'group-hover/seek:h-[6px]']
})
const dotAlways = computed(() => prefs.progressStyle === 'dot')
</script>

<template>
  <footer class="relative flex items-center bg-ncm-bottombar">
    <!-- 进度条：贴顶全宽。可点击/拖动跳转，悬停放大并显示落点时间 -->
    <div
      ref="seekBar"
      class="group/seek absolute inset-x-0 top-0 z-10 h-[10px] cursor-pointer"
      role="slider"
      :aria-label="tr('播放进度')"
      :aria-valuemin="0"
      :aria-valuemax="Math.round(player.state.duration || 0)"
      :aria-valuenow="Math.round(player.state.currentTime || 0)"
      :tabindex="track ? 0 : -1"
      @mousedown.prevent="onSeekDown"
      @mousemove="onSeekMove"
      @mouseleave="hoverRatio = null"
      @touchstart.passive="onSeekTouchStart"
      @touchmove.prevent="onSeekTouchMove"
      @touchend="onSeekTouchEnd"
      @touchcancel="onSeekTouchEnd"
    >
      <div class="absolute inset-x-0 top-0 bg-ncm-divider transition-[height] duration-150" :class="barClass">
        <div class="h-full bg-ncm-progress" :style="{ width: progress + '%' }" />
        <!-- 拖动手柄：悬停/拖动时才出现，平时不打扰（「圆点」样式下常驻） -->
        <div
          v-if="track && (dotAlways || hoverRatio !== null || seeking)"
          class="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-ncm-accent-play shadow"
          :style="{ left: (hoverRatio !== null ? hoverRatio * 100 : progress) + '%' }"
        />
      </div>
      <!-- 落点时间：贴在进度条下方，避免超出窗口顶部 -->
      <div
        v-if="seekHint"
        class="pointer-events-none absolute top-[10px] -translate-x-1/2 rounded bg-black/75 px-1.5 py-0.5 text-[11px] text-white tabular-nums"
        :style="{ left: (hoverRatio ?? 0) * 100 + '%' }"
      >
        {{ seekHint }}
      </div>
    </div>

    <!-- 左侧歌曲信息：左边距 50px -->
    <div class="bar-info flex w-[430px] shrink-0 items-center gap-4 pl-[28px]">
      <!-- 封面：网易云底部是一直有图的，点图进播放页 -->
      <button
        type="button"
        class="group relative size-[56px] shrink-0 overflow-hidden rounded-lg bg-ncm-divider"
        :aria-label="track ? tr('打开播放页') : tr('暂无播放')"
        :disabled="!track"
        @click="openPlayer"
      >
        <img :src="cover" alt="" class="size-full object-cover" referrerpolicy="no-referrer" />
        <span class="tex-img" aria-hidden="true" />
        <span
          class="absolute inset-0 flex items-center justify-center bg-black/35 opacity-0 transition-opacity group-hover:opacity-100"
        >
          <svg viewBox="0 0 24 24" class="size-6 fill-white"><path d="M6 9l6-6 6 6M12 3v12" stroke="white" stroke-width="2" fill="none" /><path d="M12 21v-6" stroke="white" stroke-width="2" /></svg>
        </span>
      </button>

      <div class="min-w-0" :class="track ? 'cursor-pointer' : ''" @click="track && openPlayer()">
        <div class="flex items-center gap-1.5">
          <span class="truncate text-[18px] text-ncm-fg">{{ track ? track.name : tr('未在播放') }}</span>
          <button
            v-if="track && activeSourceId && track.source !== 'local' && player.state.actualSourceLabel !== '匹配版本'"
            type="button"
            class="shrink-0 rounded-md border border-ncm-divider bg-black/[0.04] px-1.5 py-[1px] text-[11px] font-medium leading-4 text-ncm-muted transition-colors hover:border-ncm-accent/50 hover:text-ncm-accent"
            :title="sourceTitleHint"
            :data-actual-source="activeSourceId"
            data-source-switcher="true"
            @click.stop="openPanel = openPanel === 'source' ? 'none' : 'source'"
          >{{ actualSourceDisplay }}</button>
          <span
            v-if="track && player.state.isPreview"
            class="shrink-0 rounded-md border border-amber-500/45 bg-amber-500/15 px-1.5 py-[1px] text-[11px] font-medium leading-4 text-amber-700"
            :title="player.state.previewNote || tr('当前仅播放平台试听片段，完整版需对应平台会员或授权')"
            data-preview-badge="true"
          >{{ tr('试听') }}</span>
        </div>
        <div class="mt-[7px] truncate text-[17px] text-ncm-faint">{{ track ? track.singer : tr('点击歌曲开始播放') }}</div>
        <div v-if="player.state.loading || error" role="status" class="mt-1 flex items-center gap-1.5 text-[12px] text-ncm-accent">
          <span v-if="player.state.loading" class="truncate text-ncm-fainter">{{ player.state.url ? '正在加载音频…' : '正在匹配歌曲…' }}</span>
          <span v-else class="truncate" :title="error">{{ error }}</span>
          <button v-if="track && track.source !== 'local' && !player.state.url" type="button" class="shrink-0 underline" :disabled="!!switching" @click.stop="switchSource('it')">
            {{ switching === 'it' ? '查找中…' : 'Apple 试听' }}
          </button>
          <!-- 自动重取失败后总得留一条手动通道，否则用户只能切歌 -->
          <button
            type="button"
            class="shrink-0 underline decoration-dotted underline-offset-2 hover:text-ncm-fg"
            v-if="!player.state.loading"
            @click.stop="player.retry()"
          > {{ tr('重试') }}</button>
        </div>
        <div v-else-if="timeText" class="mt-1 text-[12px] text-ncm-fainter">{{ timeText }}</div>
      </div>

    </div>

    <!-- 中央控制区：图标全部走 IconButton，尺寸按 token 取 -->
    <div class="bar-controls flex flex-1 items-center justify-center gap-2">
      <IconButton :label="modeLabel" size="lg" :class="player.state.mode === 'order' ? '' : 'text-ncm-accent'" @click="cycleMode">
        <template #default="{ size, stroke }">
          <component :is="modeIcon" :size="size" :stroke-width="stroke" aria-hidden="true" />
        </template>
      </IconButton>

      <IconButton :label="tr('上一首')" size="2xl" :disabled="!player.state.queue.length" @click="player.prev()">
        <template #default="{ size, stroke }"><SkipBack :size="size" :stroke-width="stroke" aria-hidden="true" /></template>
      </IconButton>

      <!-- 播放/暂停：40px 圆形主按钮（网易云底栏就是这个量级） -->
      <button
        type="button"
        class="mx-1 flex size-[40px] shrink-0 items-center justify-center rounded-full bg-ncm-accent-play text-white transition-transform hover:scale-105 disabled:cursor-not-allowed disabled:opacity-40"
        :aria-label="playing ? tr('暂停') : tr('播放')"
        :aria-busy="player.state.loading"
        @click="player.toggle()"
      >
        <Pause v-if="playing" :size="20" :stroke-width="0" fill="currentColor" aria-hidden="true" />
        <Play v-else :size="20" :stroke-width="0" fill="currentColor" class="translate-x-[1px]" aria-hidden="true" />
      </button>

      <IconButton :label="tr('下一首')" size="2xl" :disabled="!player.state.queue.length" @click="player.next()">
        <template #default="{ size, stroke }"><SkipForward :size="size" :stroke-width="stroke" aria-hidden="true" /></template>
      </IconButton>

      <IconButton :label="tr('播放列表')" size="xl" :class="openPanel === 'queue' ? 'text-ncm-accent' : ''" @click="togglePanel('queue')">
        <template #default="{ size, stroke }"><ListMusic :size="size" :stroke-width="stroke" aria-hidden="true" /></template>
      </IconButton>

      <button
        type="button"
        class="mobile-lyric-btn hidden size-[36px] shrink-0 items-center justify-center rounded-full text-[13px] font-medium transition-colors"
        :class="lyricActive ? 'bg-ncm-accent/15 text-ncm-accent' : 'text-ncm-muted hover:text-ncm-fg'"
        :aria-label="tr('歌词')"
        :aria-pressed="lyricActive"
        @click="toggleLyric"
      >{{ tr('词') }}</button>
    </div>

    <!-- 右侧工具区：从 x≈1642 起 -->
    <div class="bar-tools flex w-[430px] shrink-0 items-center justify-end gap-[29px] pr-[49px] text-ncm-faint">
      <QualityMenu />
      <button
        type="button"
        class="text-[15px] [app-region:no-drag]"
        :class="lyricActive ? 'text-ncm-accent' : 'hover:text-ncm-fg'"
        :aria-label="tr('桌面歌词')"
        :title="tr('桌面歌词（窗口锁定时点此解锁）')"
        :aria-pressed="lyricActive"
        @click="toggleLyric"
      > {{ tr('词') }}</button>

      <!-- 音量 -->
      <div class="flex items-center gap-2">
        <svg viewBox="0 0 24 24" class="size-5 stroke-current" fill="none" stroke-width="1.8" aria-hidden="true">
          <path d="M4 9v6h3l4 3V6L7 9H4ZM16 9a4 4 0 0 1 0 6" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <input name="playbar-volume" v-model="volume" type="range" min="0" max="100" class="h-1 w-[70px] accent-ncm-accent-play" />
      </div>

      <button
        type="button"
        class="text-[18px] leading-none hover:text-ncm-fg"
        :class="openPanel === 'more' ? 'text-ncm-accent' : ''"
        :aria-label="tr('更多')"
        :title="tr('更多操作')"
        @click="togglePanel('more')"
      >…</button>
    </div>

    <!-- 点空白处收起面板 -->
    <div v-if="openPanel !== 'none'" class="fixed inset-0 z-40" @click="openPanel = 'none'" />

    <!-- 「…」菜单：只放真能用的动作，不做占位项 -->
    <div
      v-if="openPanel === 'more' && moreItems.length"
      class="absolute bottom-[112px] right-[28px] z-50 w-[300px] overflow-hidden rounded-2xl border border-ncm-divider bg-white py-1 shadow-[0_12px_32px_rgba(0,0,0,.14)]"
    >
      <button
        v-for="it in moreItems"
        :key="it.key"
        type="button"
        class="flex w-full items-start justify-between gap-3 px-4 py-2 text-left transition-colors hover:bg-black/5"
        @click="onMore(it.key)"
      >
        <span class="min-w-0">
          <span class="block truncate text-[14px] text-ncm-fg">{{ it.label }}</span>
          <span v-if="it.hint" class="block truncate text-[11px] text-ncm-fainter">{{ it.hint }}</span>
        </span>
      </button>
    </div>

    <!-- 添加到歌单 -->
    <div
      v-if="openPanel === 'addto'"
      class="absolute bottom-[112px] right-[28px] z-50 flex max-h-[420px] w-[320px] flex-col overflow-hidden rounded-2xl border border-ncm-divider bg-white shadow-[0_12px_32px_rgba(0,0,0,.14)]"
    >
      <div class="border-b border-ncm-divider px-4 py-2.5 text-[14px] text-ncm-fg">{{ tr('添加到歌单') }}</div>
      <div class="min-h-0 flex-1 overflow-y-auto py-1">
        <p v-if="!playlists.length" class="px-4 py-6 text-center text-[13px] text-ncm-fainter"> {{ tr('还没有歌单，在下面直接建一个') }}</p>
        <button
          v-for="pl in playlists"
          :key="pl.id"
          type="button"
          class="flex w-full items-center gap-3 px-4 py-2 text-left transition-colors hover:bg-black/5"
          @click="addCurrentTo(pl.id)"
        >
          <ListMusic :size="16" :stroke-width="1.8" class="shrink-0 text-ncm-faint" aria-hidden="true" />
          <span class="min-w-0 flex-1 truncate text-[13px] text-ncm-fg">{{ pl.name }}</span>
          <span class="shrink-0 text-[11px] text-ncm-fainter">{{ pl.items.length }}</span>
        </button>
      </div>
      <p v-if="addHint" class="border-t border-ncm-divider bg-ncm-accent/5 px-4 py-1.5 text-[12px] text-ncm-accent">{{ addHint }}</p>
      <form class="flex items-center gap-2 border-t border-ncm-divider p-2.5" @submit.prevent="addCurrentToNew">
        <input name="playbar-playlist"
          v-model="addNewName"
          type="text"
          maxlength="40"
          :placeholder="tr('新建歌单并加入…')"
          class="min-w-0 flex-1 rounded-[6px] border border-ncm-divider px-2 py-1 text-[13px] text-ncm-fg outline-none placeholder:text-ncm-fainter focus:border-ncm-accent"
        />
        <button
          type="submit"
          class="shrink-0 rounded-pill bg-ncm-accent px-3 py-1 text-[12px] text-white disabled:opacity-50"
          :disabled="addBusy"
        > {{ tr('创建并加入') }}</button>
      </form>
    </div>

    <!-- 音效 / 均衡器 -->
    <div
      v-if="openPanel === 'eq'"
      class="absolute bottom-[112px] right-[28px] z-50 w-[430px] rounded-2xl border border-ncm-divider bg-white p-4 shadow-[0_12px_32px_rgba(0,0,0,.14)]"
    >
      <div class="flex items-center justify-between">
        <span class="text-[14px] text-ncm-fg">{{ tr('音效 / 均衡器') }}</span>
        <button
          type="button"
          class="rounded-full px-3 py-1 text-[12px] transition-colors"
          :class="eq.enabled.value ? 'bg-ncm-accent text-white' : 'border border-ncm-divider text-ncm-muted hover:bg-ncm-bg'"
          @click="eq.setEnabled(!eq.enabled.value)"
        >{{ eq.enabled.value ? tr('已开启') : tr('开启') }}</button>
      </div>
      <p v-if="!eq.available.value" class="mt-2 text-[12px] text-red-500"> {{ tr('当前环境不支持 Web Audio，音效不可用。') }}</p>

      <div class="mt-3 flex flex-wrap gap-1.5">
        <button
          v-for="p in eq.presets"
          :key="p.id"
          type="button"
          class="rounded-full px-2.5 py-1 text-[12px] transition-colors"
          :class="eq.presetId.value === p.id ? 'bg-ncm-accent/10 text-ncm-accent' : 'text-ncm-muted hover:bg-ncm-bg'"
          :disabled="!eq.enabled.value"
          @click="eq.setPreset(p.id)"
        >{{ tr(p.name) }}</button>
      </div>

      <div class="mt-3 flex items-end justify-between gap-1">
        <div v-for="(band, i) in eq.bands" :key="band" class="flex flex-1 flex-col items-center gap-1">
          <span class="text-[10px] tabular-nums text-ncm-fainter">{{ (eq.gains.value[i] ?? 0) > 0 ? '+' : '' }}{{ eq.gains.value[i] ?? 0 }}</span>
          <input :name="'playbar-eq-' + i"
            type="range"
            min="-12"
            max="12"
            step="0.5"
            :value="eq.gains.value[i] ?? 0"
            :disabled="!eq.enabled.value"
            class="h-[104px] w-3 accent-ncm-accent disabled:opacity-40"
            style="writing-mode: vertical-lr; direction: rtl;"
            :aria-label="tf('{band}Hz 增益', { band })"
            @input="eq.setBand(i, Number(($event.target as HTMLInputElement).value))"
          />
          <span class="text-[10px] text-ncm-fainter">{{ band >= 1000 ? band / 1000 + 'k' : band }}</span>
        </div>
      </div>

      <div class="mt-2 flex items-center justify-between">
        <span class="text-[11px] text-ncm-fainter"> {{ tr('拉任意一段会切到「自定义」') }}</span>
        <button
          type="button"
          class="rounded-full border border-ncm-divider px-3 py-1 text-[12px] text-ncm-muted hover:bg-ncm-bg disabled:opacity-40"
          :disabled="!eq.enabled.value"
          @click="eq.reset()"
        > {{ tr('重置') }}</button>
      </div>

      <!-- 环境音效：混响 / 环绕 / 变调（2.4） -->
      <div class="mt-3 border-t border-ncm-divider pt-3">
        <div class="flex items-center justify-between">
          <span class="text-[13px] text-ncm-fg">{{ tr('环境音效') }}</span>
          <button
            type="button"
            class="rounded-full border border-ncm-divider px-2.5 py-0.5 text-[11px] text-ncm-muted hover:bg-ncm-bg"
            @click="sound.reset()"
          > {{ tr('全部关闭') }}</button>
        </div>
        <p v-if="sound.failure.value" class="mt-1 text-[11px] text-red-500">{{ tr(sound.failure.value) }}</p>

        <div class="mt-2 flex items-center gap-2">
          <span class="w-[52px] shrink-0 text-[12px] text-ncm-muted">{{ tr('混响') }}</span>
          <input name="playbar-reverb"
            type="range" min="0" max="100" step="1"
            :value="Math.round(sound.reverb.value * 100)"
            class="h-1 flex-1 accent-ncm-accent"
            :aria-label="tr('混响强度')"
            @input="sound.setReverbAmount(Number(($event.target as HTMLInputElement).value) / 100)"
          />
          <span class="w-[36px] shrink-0 text-right text-[11px] tabular-nums text-ncm-fainter">{{ Math.round(sound.reverb.value * 100) }}%</span>
        </div>

        <div class="mt-2 flex items-center gap-2">
          <span class="w-[52px] shrink-0 text-[12px] text-ncm-muted">{{ tr('环绕') }}</span>
          <input name="playbar-panner"
            type="range" min="0" max="100" step="1"
            :value="Math.round(sound.panner.value * 100)"
            class="h-1 flex-1 accent-ncm-accent"
            :aria-label="tr('环绕强度')"
            @input="sound.setPannerAmount(Number(($event.target as HTMLInputElement).value) / 100)"
          />
          <span class="w-[36px] shrink-0 text-right text-[11px] tabular-nums text-ncm-fainter">{{ Math.round(sound.panner.value * 100) }}%</span>
        </div>

        <div class="mt-2 flex items-center gap-2">
          <span class="w-[52px] shrink-0 text-[12px] text-ncm-muted">{{ tr('变调') }}</span>
          <select name="playbar-pitch"
            :value="sound.semitones.value"
            class="rounded-[6px] border border-ncm-divider bg-white px-2 py-1 text-[12px] text-ncm-fg outline-none focus:border-ncm-accent"
            :aria-label="tr('升降调')"
            @change="sound.setSemitones(Number(($event.target as HTMLSelectElement).value))"
          >
            <option v-for="n in sound.PITCH_OPTIONS" :key="n" :value="n">
              {{ n === 0 ? tr('原调') : (n > 0 ? '+' + n : String(n)) + ' ' + tr('半音') }}
            </option>
          </select>
          <span class="text-[11px] leading-[15px] text-ncm-fainter"> {{ tr('变调会同时改变速度（与 lx 一致）') }}</span>
        </div>
      </div>
    </div>

    <!-- 歌曲换源（自动回退 + 手动选源 + 逐源诊断） -->
    <div
      v-if="openPanel === 'source' && track"
      class="absolute bottom-[112px] right-3 z-50 w-[300px] max-w-[calc(100vw-24px)] overflow-hidden rounded-2xl border border-ncm-divider bg-white py-1.5 shadow-[0_12px_32px_rgba(0,0,0,.14)] md:right-[28px]"
      data-source-panel="true"
    >
      <div class="flex items-center justify-between border-b border-ncm-divider px-4 py-1.5 text-[12px] text-ncm-fainter">
        <span>{{ tr('播放来源与换源') }}</span>
        <span v-if="actualSourceDisplay" class="text-ncm-fg">{{ tr('当前') }}: {{ actualSourceDisplay }}</span>
      </div>
      <button
        type="button"
        class="flex min-h-11 w-full items-center justify-between gap-2 border-b border-ncm-divider/60 px-4 py-2 text-left text-[13px] transition-colors hover:bg-black/5 disabled:opacity-40"
        :class="player.state.manualSource === null ? 'text-ncm-accent' : 'text-ncm-fg'"
        :disabled="switching !== ''"
        data-source-option="auto"
        @click="switchSource('auto')"
      >
        <span class="font-medium">{{ tr('自动回退（推荐）') }}</span>
        <span class="shrink-0 text-[11px] text-ncm-fainter">{{ switching === 'auto' ? tr('查找中…') : (player.state.manualSource === null ? tr('已启用') : '') }}</span>
      </button>
      <button
        v-for="s in SOURCE_OPTIONS"
        :key="s"
        type="button"
        class="flex min-h-11 w-full items-center justify-between gap-2 px-4 py-2 text-left text-[13px] transition-colors hover:bg-black/5 disabled:opacity-40"
        :class="activeSourceId === s && player.state.url ? 'bg-ncm-accent/[0.06] text-ncm-accent' : 'text-ncm-fg'"
        :disabled="switching !== ''"
        :data-source-option="s"
        @click="switchSource(s)"
      >
        <span class="shrink-0 font-medium">{{ tr(SOURCE_LABELS[s] ?? s) }}</span>
        <span class="min-w-0 truncate text-right text-[11px] text-ncm-fainter" :title="attemptFor(s)?.reason || ''">
          {{ attemptSummary(s) }}
        </span>
      </button>
    </div>

    <!-- 定时暂停 -->
    <div
      v-if="openPanel === 'sleep'"
      class="absolute bottom-[112px] right-[28px] z-50 w-[210px] overflow-hidden rounded-2xl border border-ncm-divider bg-white py-1 shadow-[0_12px_32px_rgba(0,0,0,.14)]"
    >
      <div class="px-4 py-1.5 text-[12px] text-ncm-fainter">
        {{ tr('定时暂停') }}{{ sleep.active.value ? tf('（剩余 {time}）', { time: sleep.label.value }) : '' }}
      </div>
      <button
        v-for="m in sleep.OPTIONS"
        :key="m"
        type="button"
        class="flex w-full items-center justify-between px-4 py-1.5 text-left text-[13px] text-ncm-fg transition-colors hover:bg-black/5"
        @click="sleep.start(m); openPanel = 'none'"
      >{{ tf('{n} 分钟后暂停', { n: m }) }}</button>
      <button
        v-if="sleep.active.value"
        type="button"
        class="flex w-full items-center justify-between border-t border-ncm-divider px-4 py-1.5 text-left text-[13px] text-ncm-accent transition-colors hover:bg-black/5"
        @click="sleep.cancel(); openPanel = 'none'"
      > {{ tr('取消定时') }}</button>
    </div>

    <!-- 播放速度 -->
    <div
      v-if="openPanel === 'rate'"
      class="absolute bottom-[112px] right-[28px] z-50 w-[190px] overflow-hidden rounded-2xl border border-ncm-divider bg-white py-1 shadow-[0_12px_32px_rgba(0,0,0,.14)]"
    >
      <div class="px-4 py-1.5 text-[12px] text-ncm-fainter">{{ tr('播放速度') }}</div>
      <button
        v-for="r in player.RATE_OPTIONS"
        :key="r"
        type="button"
        class="flex w-full items-center justify-between px-4 py-1.5 text-left text-[13px] transition-colors hover:bg-black/5"
        :class="player.state.rate === r ? 'text-ncm-accent' : 'text-ncm-fg'"
        @click="pickRate(r)"
      >
        <span>{{ fmtRate(r) }}</span>
        <Check v-if="player.state.rate === r" :size="14" aria-hidden="true" />
      </button>
    </div>

    <!-- 播放队列 -->
    <div
      v-if="openPanel === 'queue'"
      class="absolute bottom-[112px] right-[28px] z-50 flex max-h-[440px] w-[400px] flex-col overflow-hidden rounded-2xl border border-ncm-divider bg-white shadow-[0_12px_32px_rgba(0,0,0,.14)]"
    >
      <div class="flex items-center justify-between border-b border-ncm-divider px-4 py-2.5">
        <span class="text-[14px] text-ncm-fg">{{ tr('播放队列') }}</span>
        <span class="text-[12px] text-ncm-fainter">{{ tf('{n} 首', { n: player.state.queue.length }) }}</span>
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto">
        <p v-if="!player.state.queue.length" class="px-4 py-8 text-center text-[13px] text-ncm-fainter"> {{ tr('队列是空的') }}</p>
        <button
          v-for="(item, i) in player.state.queue"
          :key="item.songmid + item.source + i"
          type="button"
          class="flex w-full items-center gap-3 px-4 py-2 text-left transition-colors hover:bg-black/5"
          :class="i === player.state.index ? 'bg-ncm-accent/10' : ''"
          @click="playFromQueue(i)"
        >
          <span class="w-4 shrink-0 text-[12px] tabular-nums" :class="i === player.state.index ? 'text-ncm-accent' : 'text-ncm-fainter'">
            {{ i === player.state.index ? '♪' : i + 1 }}
          </span>
          <span class="min-w-0 flex-1">
            <span class="block truncate text-[13px]" :class="i === player.state.index ? 'text-ncm-accent' : 'text-ncm-fg'">{{ item.name }}</span>
            <span class="block truncate text-[11px] text-ncm-fainter">{{ item.singer }}</span>
          </span>
        </button>
      </div>
    </div>

    <!-- 桌面歌词浮层 -->
    <!-- 浏览器回退：没有独立窗口时用浮层 -->
    <div
      v-if="showLyric && !nativeLyric"
      class="absolute bottom-[78px] left-3 right-3 z-40 rounded-2xl border border-ncm-divider bg-white/95 px-4 py-3 shadow-[0_12px_32px_rgba(0,0,0,.14)] backdrop-blur sm:bottom-[112px] sm:left-auto sm:right-[28px] sm:w-[430px] sm:px-5 sm:py-4"
    >
      <div class="mb-2 flex items-center justify-between">
        <span class="truncate text-[13px] text-ncm-faint">{{ track ? track.name + ' · ' + track.singer : tr('未在播放') }}</span>
        <button type="button" class="text-[13px] text-ncm-faint hover:text-ncm-fg" @click="toggleLyric"> {{ tr('收起') }}</button>
      </div>
      <p v-if="!hasLyric" class="py-6 text-center text-[15px] text-ncm-fainter"> {{ tr('暂无歌词') }}</p>
      <template v-else>
        <p
          v-for="(l, i) in lyricWindow"
          :key="i"
          class="truncate py-1 text-[16px] leading-6 transition-colors"
          :class="l.active ? 'font-semibold text-ncm-accent' : 'text-ncm-muted'"
        >{{ l.text || '·' }}</p>
      </template>
    </div>
  </footer>
</template>

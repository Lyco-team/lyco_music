/**
 * 云同步（桌面端）
 *
 * 默认服务器就是我们的 lain42.top —— 用户什么都不用填。
 * 填了订阅链接后，同步令牌自动复用订阅令牌（会员身份即同步身份），
 * 所以「激活会员」的同时就把同步一起开通了。
 *
 * 也允许手动填自建地址：那时用独立的同步令牌。
 */
import { computed, ref } from 'vue'
import { Library, DEFAULT_SYNC_BASE, type SyncOutcome, type SyncDevice, type DislikeTarget } from '@lxmn/core'
import { subscription } from './subscription'

const library = new Library()
const favorites = ref<Awaited<ReturnType<Library['snapshot']>>['favorites']>([])
const playlists = ref<Awaited<ReturnType<Library['snapshot']>>['playlists']>([])
const history = ref<Awaited<ReturnType<Library['snapshot']>>['history']>([])
/** 试听列表：有序，用户能看见也能改顺序 */
const trial = ref<Awaited<ReturnType<Library['snapshot']>>['trial']>([])
/**
 * 「不喜欢」规则。
 *
 * 内核的 isDisliked 是同步的（随机播放每切一首都要判断），但它读的是
 * 内核内部的索引，Vue 感知不到变化。所以这里额外维护一份规则数组：
 * 它变了，用到 isDisliked 的模板才会重新渲染。
 */
const dislikes = ref<string[]>([])

const configured = ref(false)
const tokenMask = ref('')
const baseUrl = ref(DEFAULT_SYNC_BASE)
const busy = ref(false)
const error = ref('')
const lastSyncedAt = ref(0)
const lastMessage = ref('')

/* ---------------- 自动同步 ---------------- */

/**
 * 自动同步的心跳。
 *
 * 以前只有用户点「立即同步」才会拉一次，于是手机上改完歌单，桌面上永远
 * 是旧的 —— 用户会以为同步坏了。这里补上三件事：
 *   1. 启动后自动开通（会员身份即同步身份），不用先去设置页点一下；
 *   2. 定时拉取远端（30 秒），窗口重新获得焦点时立即拉一次；
 *   3. 本地收藏/歌单改动后 1.2 秒内推一次，断网时静默失败，下次心跳重试。
 */
const AUTO_SYNC_INTERVAL = 30_000
const AUTO_SYNC_DEBOUNCE = 1_200

const autoEnabled = ref(false)
const autoSyncing = ref(false)
const autoError = ref('')
const autoLastAt = ref(0)

let autoStarted = false
let autoTimer: ReturnType<typeof setInterval> | null = null
let autoDebounce: ReturnType<typeof setTimeout> | null = null
let autoInFlight: Promise<SyncOutcome | null> | null = null
/** 同步自身触发的 emit 不该再排一次同步，否则会变成无限循环 */
let suppressLocalWatch = false
let wired = false

function pull(): void {
  const s = library.snapshot()
  favorites.value = s.favorites
  playlists.value = s.playlists
  history.value = s.history
  trial.value = s.trial
  dislikes.value = [...s.dislikes]
}

/** 掩码显示令牌，避免在界面上明文暴露订阅链接 */
function mask(t: string): string {
  if (!t) return ''
  if (t.length <= 8) return t[0] + '****'
  return t.slice(0, 4) + '****' + t.slice(-4)
}

function ensureWired(): void {
  if (wired) return
  wired = true
  library.subscribe(() => {
    pull()
    scheduleAutoSync()
  })
}

/**
 * 本地曲库发生变化后延迟推一次。
 *
 * 1.2 秒的防抖是为了把「连续点收藏 / 拖动歌单顺序」合并成一次请求；
 * 同步自身 replace 引起的 emit 由 suppressLocalWatch 挡掉。
 */
function scheduleAutoSync(delay = AUTO_SYNC_DEBOUNCE): void {
  if (!autoStarted || suppressLocalWatch) return
  if (autoDebounce) clearTimeout(autoDebounce)
  autoDebounce = setTimeout(() => {
    autoDebounce = null
    void runAutoSync()
  }, delay)
}

function absorbOutcome(r: SyncOutcome): void {
  autoLastAt.value = Date.now()
  if (r.state === 'ok') {
    lastSyncedAt.value = autoLastAt.value
    autoError.value = ''
    autoEnabled.value = true
  } else if (r.state === 'disabled') {
    autoEnabled.value = false
    configured.value = false
  } else if (r.state === 'error') {
    autoError.value = r.reason
  }
}

/**
 * 自动同步一次（不显示手动同步的转圈）。
 *
 * 未配置时先看会员令牌：会员身份就是同步身份，登录/激活后无需再点开关。
 * 网络错误只记录在 autoError，不打断播放，也不清本地数据。
 */
async function runAutoSync(force = false): Promise<SyncOutcome | null> {
  if (!autoStarted) return null
  if (autoInFlight) return autoInFlight
  if (!force && typeof document !== 'undefined' && document.visibilityState === 'hidden') return null

  autoInFlight = (async () => {
    autoSyncing.value = true
    suppressLocalWatch = true
    try {
      let ready = await library.syncConfigured()
      if (!ready) {
        const t = (await subscription.token().catch(() => '')).trim()
        if (t) {
          await library.configureSync(t)
          ready = true
          configured.value = true
          tokenMask.value = mask(t)
        }
      }
      if (!ready) {
        autoEnabled.value = false
        return null
      }

      autoEnabled.value = true
      configured.value = true
      if (!tokenMask.value) tokenMask.value = mask(await library.syncToken().catch(() => ''))

      const r = await library.syncNow()
      suppressLocalWatch = false
      pull()
      absorbOutcome(r)
      // 失败原因记录在 autoError / 设置页，播放时不弹打扰性提示，下一轮心跳自动重试。
      return r
    } catch (e) {
      autoError.value = e instanceof Error ? e.message : String(e)
      return null
    } finally {
      suppressLocalWatch = false
      autoSyncing.value = false
    }
  })()

  try {
    return await autoInFlight
  } finally {
    autoInFlight = null
  }
}

function installAutoListeners(): void {
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', () => { void runAutoSync(true) })
    window.addEventListener('online', () => { void runAutoSync(true) })
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void runAutoSync(true)
    })
  }
  if (!autoTimer) {
    autoTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void runAutoSync()
    }, AUTO_SYNC_INTERVAL)
  }
}

/**
 * 启动自动同步：恢复上次同步结果 → 立刻拉一次 → 起 30 秒心跳。
 *
 * 由 main.ts 在应用启动时调用；重复调用是安全的。
 */
export async function startAutoSync(): Promise<void> {
  ensureWired()
  await library.load()
  pull()

  try {
    const r = await library.restoreSync()
    configured.value = r.configured
    autoEnabled.value = r.configured
    if (r.syncedAt) lastSyncedAt.value = r.syncedAt
    if (r.configured) tokenMask.value = mask(await library.syncToken())
    pull()
  } catch {
    // 同步缓存坏了也不该拦住启动；下一轮心跳会重新建立。
  }

  if (!autoStarted) {
    autoStarted = true
    installAutoListeners()
  }
  await runAutoSync(true)
}

/**
 * 会员 / 账号登录后自动开通同步。
 *
 * 账号联动的订阅已经写进 subscription 缓存，这里直接复用它；
 * 不再要求用户去设置页点「用会员令牌开通」。
 */
export async function enableSyncForMembership(token?: string): Promise<boolean> {
  const t = (token ?? (await subscription.token().catch(() => ''))).trim()
  if (!t) return false

  const current = await library.syncToken().catch(() => '')
  if (current !== t) await library.configureSync(t)
  configured.value = true
  autoEnabled.value = true
  tokenMask.value = mask(t)

  if (!autoStarted) {
    await startAutoSync()
  } else {
    await runAutoSync(true)
  }
  return true
}

/** 退出账号时，只有当前令牌确实属于该账号才关闭同步，避免误伤手动配置。 */
export async function stopSyncIfToken(token: string): Promise<void> {
  const t = token.trim()
  if (!t) return
  const current = await library.syncToken().catch(() => '')
  if (current !== t) return
  await library.disableSync()
  configured.value = false
  autoEnabled.value = false
  tokenMask.value = ''
  autoError.value = ''
  lastMessage.value = '已退出账号，云同步已停止（本地收藏保留）'
}

export function useSync() {
  ensureWired()
  // 首屏修复：main.ts 的顶层 library.load() 不触发 emit，subscribe 注册的
  // pull 收不到「加载完成」通知 → favorites/history 等响应式快照会一直为空，
  // 直到用户做一次写操作。主动 load（已 loaded 时直接返回快照）后 pull 一次，
  // 保证回到首页就能看到基于本地曲库的真实推荐。
  void library.load().then(pull)

  const server = computed(() => library.syncServer)

  async function restore(): Promise<void> {
    await library.load()
    pull()
    const r = await library.restoreSync()
    configured.value = r.configured
    autoEnabled.value = r.configured
    lastSyncedAt.value = r.syncedAt
    pull()
    const t = await library.syncToken()
    tokenMask.value = mask(t)
  }

  /** 用订阅令牌（或自建令牌）开启同步 */
  async function connect(token: string, base?: string): Promise<void> {
    const t = token.trim()
    if (!t) {
      error.value = '请先填入订阅链接或同步令牌'
      return
    }
    busy.value = true
    error.value = ''
    lastMessage.value = ''
    try {
      if (base && base.trim() && base.trim() !== DEFAULT_SYNC_BASE) {
        baseUrl.value = base.trim()
      }
      await library.configureSync(t, baseUrl.value)
      configured.value = true
      tokenMask.value = mask(t)
      await syncNow()
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      busy.value = false
    }
  }

  /**
   * 用当前会员的订阅令牌一键开通同步。
   *
   * 令牌从共享的 SubscriptionClient 缓存里取 —— 用户已经为了音源填过
   * 一次链接，不该再让他为同步填第二次。
   */
  async function connectWithMembership(): Promise<void> {
    const t = await subscription.token()
    if (!t) {
      error.value = '没有找到订阅令牌，请先到「音乐会员」页激活订阅链接'
      return
    }
    await connect(t, baseUrl.value)
  }

  async function disconnect(): Promise<void> {
    await library.disableSync()
    configured.value = false
    autoEnabled.value = false
    tokenMask.value = ''
    lastMessage.value = '已关闭云同步（本地收藏保留）'
  }

  /** 同步一次，并把结果翻译成人话 */
  async function syncNow(): Promise<SyncOutcome | null> {
    busy.value = true
    error.value = ''
    suppressLocalWatch = true
    try {
      const r = await library.syncNow()
      autoLastAt.value = Date.now()
      pull()
      switch (r.state) {
        case 'ok':
          lastSyncedAt.value = Date.now()
          lastMessage.value = r.pushed ? '已上传本机改动' : '已是最新'
          break
        case 'conflict':
          lastMessage.value = '另一台设备也在改，已合并，稍后再同步一次即可'
          break
        case 'disabled':
          configured.value = false
          lastMessage.value = r.reason
          break
        case 'error':
          error.value = r.reason
          break
      }
      return r
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
      return null
    } finally {
      suppressLocalWatch = false
      busy.value = false
    }
  }

  /** 标记不喜欢。传整首（歌名+歌手）最精确，只传一项就是「屏蔽这首歌/这个人」 */
  async function dislike(target: DislikeTarget): Promise<void> {
    await library.addDislikes([target])
    pull()
  }

  /** 取消不喜欢（规则里能精确匹配到的那条才会被删掉） */
  async function undislike(target: DislikeTarget): Promise<void> {
    await library.removeDislike(target)
    pull()
  }

  /* ---------------- 已认证设备（8.3） ---------------- */

  const devices = ref<SyncDevice[]>([])
  const devicesError = ref('')

  async function loadDevices(): Promise<void> {
    if (!configured.value) {
      devices.value = []
      return
    }
    devicesError.value = ''
    try {
      devices.value = await library.syncDevices()
    } catch (e) {
      devicesError.value = e instanceof Error ? e.message : String(e)
      devices.value = []
    }
  }

  /**
   * 撤销一台设备。
   *
   * 撤销后它再同步会被服务端拒绝 —— 这是「手机丢了」时唯一有用的动作：
   * 不用改令牌把所有设备踢下线，只踢那一台。
   */
  async function revokeDevice(id: string): Promise<boolean> {
    const ok = await library.revokeSyncDevice(id)
    await loadDevices()
    return ok
  }

  return {
    library, favorites, playlists, history, trial, dislikes,
    configured, tokenMask, baseUrl, busy, error, lastSyncedAt, lastMessage, server,
    autoEnabled, autoSyncing, autoError, autoLastAt,
    restore, connect, connectWithMembership, disconnect, syncNow, pull,
    startAutoSync, enableSyncForMembership, stopSyncIfToken,
    dislike, undislike,
    devices, devicesError, loadDevices, revokeDevice,
    isDisliked: (t: DislikeTarget | null | undefined): boolean => library.isDisliked(t),
    setDislikeRules: async (text: string) => { await library.setDislikeRules(text); pull() },
    clearDislikes: async () => { await library.clearDislikes(); pull() },
    DEFAULT_SYNC_BASE,
  }
}

export { library }

/**
 * 网页端账户身份解析与本地曲库槽位隔离（纯函数模块，可离线单测）。
 *
 * 职责：
 *   1. 按可信优先级解析真实显示名，避免把服务端兜底生成的「听众xxxxxx」当真实用户名；
 *   2. 按 Lilyco subject UUID 隔离本地曲库（lxmn.lxmn.library），确保：
 *      - 同账号刷新：原样保留歌单、收藏与权限；
 *      - 退出登录：把当前账号本地歌单快照保存至该账号专属槽位，活动槽位切回访客槽位；
 *      - 切换账号：A 账号的歌单、会员与同步状态绝不串入 B 账号，再次登录 A 账号时可完整恢复。
 */

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export const ACTIVE_LIBRARY_STORAGE_KEY = 'lxmn.lxmn.library'
export const WEB_ACCOUNT_OWNER_KEY = 'lxmn.web.account.subject'
export const WEB_ACCOUNT_LIBRARY_PREFIX = 'lxmn.web.library.account.'
export const WEB_GUEST_LIBRARY_KEY = 'lxmn.web.library.guest'
const DESKTOP_PROFILE_CACHE_KEY = 'lxmn.account.profile.v1'

export interface DisplayNameInput {
  membershipUsername?: string | null
  meUsername?: string | null
  customNick?: string | null
  meNick?: string | null
  subject?: string | null
}

export interface ResolvedDisplayName {
  username: string
  isFallback: boolean
}

export interface ScopeReconcileResult {
  changed: boolean
  prevSubject: string | null
  nextSubject: string | null
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof globalThis.localStorage === 'undefined' ? null : globalThis.localStorage
  } catch {
    return null
  }
}

function clean(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** 识别服务端未设置昵称时按 uid/subject 前 6 位生成的占位名（如 听众a3e75c） */
export function isSyntheticListenerNick(nick: string | null | undefined, subject?: string | null): boolean {
  const v = clean(nick)
  if (!v) return true
  if (/^听众[0-9a-f]{6}$/i.test(v)) return true
  const s = clean(subject)
  if (s.length >= 6 && v.toLowerCase() === ('听众' + s.slice(0, 6)).toLowerCase()) return true
  return false
}

/**
 * 统一解析可信显示名：
 *   1. 已验证的关联会员用户名（来自 billing 账本）
 *   2. /api/me 返回的已验证账户用户名
 *   3. 当前账号显式保存的自定义昵称（非占位名）
 *   4. /api/me nick（仅在非占位名时采用）
 *   5. 兜底「Lilyco 账号」（不再展示听众xxxxxx）
 */
export function resolveWebDisplayName(input: DisplayNameInput): ResolvedDisplayName {
  const candidates = [
    clean(input.membershipUsername),
    clean(input.meUsername),
    clean(input.customNick),
  ]
  for (const name of candidates) {
    if (name && !isSyntheticListenerNick(name, input.subject)) {
      return { username: name, isFallback: false }
    }
  }
  const meNick = clean(input.meNick)
  if (meNick && !isSyntheticListenerNick(meNick, input.subject)) {
    return { username: meNick, isFallback: false }
  }
  return { username: 'Lilyco 账号', isFallback: true }
}

function saveSlot(store: StorageLike, key: string, data: string | null): void {
  try {
    if (data !== null) store.setItem(key, data)
    else store.removeItem(key)
  } catch {
    // 隐私模式或配额满时不阻断登录流程
  }
}

/**
 * 协调浏览器本地曲库归属槽位。
 * 规则：
 *   - 相同 subject（刷新）：不改动活动槽位；
 *   - 访客 -> 账号 S：若 S 已有专属槽位则恢复 S（并把访客槽位归档），否则继承当前本地歌单给 S（防止老用户升级丢歌单）；
 *   - 账号 S -> 访客（退出）：把 S 的曲库归档至专属槽位，活动槽位恢复为访客槽位；
 *   - 账号 A -> 账号 B（切号）：归档 A，恢复 B（无则置空），严禁跨号串库。
 */
export function reconcileWebAccountScope(
  rawNextSubject: string | null | undefined,
  storage: StorageLike | null = defaultStorage(),
): ScopeReconcileResult {
  const nextSubject = clean(rawNextSubject) || null
  if (!storage) return { changed: false, prevSubject: null, nextSubject }

  const prevSubject = clean(storage.getItem(WEB_ACCOUNT_OWNER_KEY)) || null
  if (prevSubject === nextSubject) {
    return { changed: false, prevSubject, nextSubject }
  }

  const currentLib = storage.getItem(ACTIVE_LIBRARY_STORAGE_KEY)

  // 清除桌面端遗留公开资料缓存，避免网页端账号切换后出现陈旧缓存
  try { storage.removeItem(DESKTOP_PROFILE_CACHE_KEY) } catch { /* ignore */ }

  if (prevSubject !== null) {
    // 保存离开账号的曲库，确保再次登录时完整保留其本地歌单
    saveSlot(storage, WEB_ACCOUNT_LIBRARY_PREFIX + prevSubject, currentLib)
  }

  if (nextSubject === null) {
    // 退出到访客态：恢复访客槽位（无则置空，隔离上一账号数据）
    const guestLib = storage.getItem(WEB_GUEST_LIBRARY_KEY)
    saveSlot(storage, ACTIVE_LIBRARY_STORAGE_KEY, guestLib)
    try { storage.removeItem(WEB_ACCOUNT_OWNER_KEY) } catch { /* ignore */ }
    return { changed: true, prevSubject, nextSubject }
  }

  // 登录或切换到目标账号 nextSubject
  const targetSlotKey = WEB_ACCOUNT_LIBRARY_PREFIX + nextSubject
  const savedTarget = storage.getItem(targetSlotKey)

  if (prevSubject === null) {
    if (savedTarget !== null) {
      // 目标账号之前登出过：保留当前访客槽位并恢复目标账号专属曲库
      saveSlot(storage, WEB_GUEST_LIBRARY_KEY, currentLib)
      saveSlot(storage, ACTIVE_LIBRARY_STORAGE_KEY, savedTarget)
    } else if (currentLib !== null) {
      // 首次记录该账号（含升级前已登录的老用户）：无损承接当前本地歌单
      saveSlot(storage, targetSlotKey, currentLib)
    }
  } else {
    // 直接从 prevSubject 切换到 nextSubject：严格隔离，绝不继承 prevSubject 的曲库
    saveSlot(storage, ACTIVE_LIBRARY_STORAGE_KEY, savedTarget)
  }

  try { storage.setItem(WEB_ACCOUNT_OWNER_KEY, nextSubject) } catch { /* ignore */ }
  return { changed: true, prevSubject, nextSubject }
}

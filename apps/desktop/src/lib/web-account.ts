import { computed, ref } from 'vue'
import { syncMembershipFromSubUrl, unbindWebMembershipAndSync } from './account-bridge'
import { reloadLibraryFromStorage } from './sync'
import { reconcileWebAccountScope, resolveWebDisplayName } from './web-account-isolation'

export const musicWeb = typeof location !== 'undefined' && location.origin === 'https://music.lilyco42.top'

export interface WebProfile {
  subject: string
  username: string
  avatar: string
  isFallback: boolean
}

export interface WebMembership {
  username: string
  active: boolean
  linked: boolean
  plan: { id: string; expires_at?: string | null }
  sub_url: string
}

interface ApiMeResponse {
  ok?: boolean
  uid?: string
  nick?: string
  lilyco?: {
    enabled?: boolean
    signedIn?: boolean
    subject?: string | null
    username?: string | null
    customNick?: string | null
    membership?: { linked?: boolean; active?: boolean; plan?: { id: string; expires_at?: string | null } | null } | null
  }
}

const profile = ref<WebProfile | null>(null)
const membership = ref<WebMembership | null>(null)
const signedIn = computed(() => profile.value !== null)
const vip = computed(() => membership.value?.active === true)
const loading = ref(true)
const error = ref('')
const syncBridgeError = ref('')
const needsLink = ref(false)
let pending: Promise<void> | undefined
let ready = false
let lastMeIdentity: { meUsername?: string | null; customNick?: string | null; meNick?: string | null; subject: string } | null = null

function refreshProfileName(membershipUsername?: string | null): void {
  const base = lastMeIdentity
  if (!base) return
  const resolved = resolveWebDisplayName({
    membershipUsername,
    meUsername: base.meUsername,
    customNick: base.customNick,
    meNick: base.meNick,
    subject: base.subject,
  })
  profile.value = {
    subject: base.subject,
    username: resolved.username,
    avatar: '',
    isFallback: resolved.isFallback,
  }
}

async function applyVerifiedMembership(data: WebMembership): Promise<void> {
  membership.value = data
  needsLink.value = false
  syncBridgeError.value = ''
  refreshProfileName(data.username)

  if (data.active && typeof data.sub_url === 'string' && data.sub_url) {
    const res = await syncMembershipFromSubUrl(data.sub_url, { forceReplace: true })
    if (!res.bound) {
      syncBridgeError.value = '会员订阅同步暂未完成，可稍后在「音乐会员」页刷新。'
    }
  } else {
    // 会员已过期或无有效订阅：不保留上一会话的自动订阅/同步权限
    await unbindWebMembershipAndSync(true)
  }
}

async function readMembership(credentials?: { username: string; password: string }): Promise<void> {
  const response = await fetch('/api/membership', {
    method: credentials ? 'POST' : 'GET',
    cache: 'no-store',
    redirect: 'error',
    headers: credentials ? { 'Content-Type': 'application/json' } : undefined,
    body: credentials ? JSON.stringify({ link: true, ...credentials }) : undefined,
  })
  const data = await response.json()
  if (data.linkRequired) {
    membership.value = null
    needsLink.value = true
    await unbindWebMembershipAndSync(true)
    return
  }
  if (!response.ok || !data.ok || !data.linked || !data.plan || typeof data.sub_url !== 'string') {
    throw new Error(data.error || '未能读取会员信息，请刷新账号状态。')
  }
  await applyVerifiedMembership(data as WebMembership)
}

function extractSubject(me: ApiMeResponse): string {
  const direct = typeof me.lilyco?.subject === 'string' ? me.lilyco.subject.trim() : ''
  if (direct) return direct
  const uid = typeof me.uid === 'string' ? me.uid.trim() : ''
  return uid.startsWith('lilyco:') ? uid.slice(7) : ''
}

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  syncBridgeError.value = ''
  membership.value = null
  needsLink.value = false
  profile.value = null
  lastMeIdentity = null
  try {
    const response = await fetch('/api/me', { cache: 'no-store', redirect: 'error' })
    const me = (await response.json()) as ApiMeResponse
    if (!response.ok || !me.ok || !me.lilyco?.enabled) {
      throw new Error('账号服务暂不可用，请重试。')
    }
    if (!me.lilyco.signedIn) {
      window.dispatchEvent(new Event('music-session-ended'))
      const scope = reconcileWebAccountScope(null)
      await unbindWebMembershipAndSync(scope.changed)
      if (scope.changed) await reloadLibraryFromStorage()
      ready = true
      return
    }

    const subject = extractSubject(me)
    const scope = reconcileWebAccountScope(subject || null)
    if (scope.changed) {
      // 先撤掉旧账号的订阅与同步，再切曲库槽位，严防把上一账号歌单推入新账号云端
      await unbindWebMembershipAndSync(true)
      await reloadLibraryFromStorage()
    }

    lastMeIdentity = {
      subject,
      meUsername: me.lilyco.username ?? null,
      customNick: me.lilyco.customNick ?? null,
      meNick: me.nick ?? null,
    }
    refreshProfileName(me.lilyco.username ?? null)
    await readMembership()
    ready = true
  } catch (reason) {
    ready = false
    error.value = reason instanceof Error && !(reason instanceof TypeError)
      ? reason.message
      : '暂时无法连接账号服务。'
  } finally {
    loading.value = false
  }
}

function restore(force = false): Promise<void> {
  if (pending) return pending
  if (!force && ready) return Promise.resolve()
  pending = load().finally(() => { pending = undefined })
  return pending
}

async function logout(): Promise<void> {
  const response = await fetch('/api/account/logout', { method: 'POST', redirect: 'error' })
  if (response.status !== 204) throw new Error('退出失败，请重试。')
  window.dispatchEvent(new Event('music-session-ended'))
  reconcileWebAccountScope(null)
  await unbindWebMembershipAndSync(true)
  await reloadLibraryFromStorage()
  profile.value = null
  membership.value = null
  needsLink.value = false
  syncBridgeError.value = ''
  error.value = ''
  lastMeIdentity = null
  ready = false
}

export const webAccount = {
  profile,
  membership,
  signedIn,
  vip,
  loading,
  error,
  syncBridgeError,
  needsLink,
  restore,
  readMembership,
  logout,
}

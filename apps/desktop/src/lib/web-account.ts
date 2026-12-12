import { computed, ref } from 'vue'

export const musicWeb = typeof location !== 'undefined' && location.origin === 'https://music.lilyco42.top'

interface Membership {
  username: string
  active: boolean
  plan: { id: string; expires_at?: string | null }
  sub_url: string
}

const profile = ref<{username: string; avatar: string} | null>(null)
const membership = ref<Membership | null>(null)
const signedIn = computed(() => profile.value !== null)
const vip = computed(() => membership.value?.active === true)
const loading = ref(true)
const error = ref('')
const needsLink = ref(false)
let pending: Promise<void> | undefined
let ready = false

async function readMembership(credentials?: {username: string; password: string}) {
  const response = await fetch('/api/membership', {
    method: credentials ? 'POST' : 'GET',
    cache: 'no-store',
    redirect: 'error',
    headers: credentials ? {'Content-Type':'application/json'} : undefined,
    body: credentials ? JSON.stringify({link: true, ...credentials}) : undefined,
  })
  const data = await response.json()
  if (data.linkRequired) {
    needsLink.value = true
    return
  }
  if (!response.ok || !data.ok || !data.linked || !data.plan || typeof data.sub_url !== 'string') {
    throw new Error(data.error || '未能读取会员信息，请刷新账号状态。')
  }
  membership.value = data
  needsLink.value = false
}

async function load() {
  loading.value = true
  error.value = ''
  membership.value = null
  needsLink.value = false
  profile.value = null
  try {
    const response = await fetch('/api/me', {cache: 'no-store', redirect: 'error'})
    const me = await response.json()
    if (!response.ok || !me.ok || !me.lilyco?.enabled) throw new Error('账号服务暂不可用，请重试。')
    if (me.lilyco.signedIn) {
      profile.value = {username: me.nick || 'Lilyco 用户', avatar: ''}
      await readMembership()
    }
    ready = true
  } catch (reason) {
    ready = false
    error.value = reason instanceof Error && !(reason instanceof TypeError)
      ? reason.message : '暂时无法连接账号服务。'
  } finally {
    loading.value = false
  }
}

function restore(force = false) {
  if (pending) return pending
  if (!force && ready) return Promise.resolve()
  pending = load().finally(() => { pending = undefined })
  return pending
}

export const webAccount = {profile, membership, signedIn, vip, loading, error, needsLink, restore, readMembership}

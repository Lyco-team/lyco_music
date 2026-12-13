import { useAccount } from './auth'
import { useMembership } from './membership'
import { ref } from 'vue'
import { canonicalCommentTrackId, type MusicItem } from '@lxmn/core'
import { musicWeb, webAccount } from './web-account'

type Kind = 'play' | 'lyrics' | 'download'
type Balance = Record<Kind, number>
interface Usage { ok: boolean; vip: boolean; resetAt: number; remaining: Balance | null; error?: string }
export const usage = ref<Usage | null>(null)
export const usageError = ref('')
export const membersOnlyFull = () => musicWeb ? (usage.value?.vip === true || webAccount.vip.value) : (useMembership().isActive.value || useAccount().vip.value)
export const shop = 'https://lilyco42.top/#/shop'

async function trackId(item: MusicItem) {
  const id = canonicalCommentTrackId(item)
  if (id) return id
  if (item.source !== 'local') throw new Error('缺少曲目标识，无法计入额度')
  const bytes = new TextEncoder().encode(String(item.id))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return 'local:' + Array.from(hash, n => n.toString(16).padStart(2,'0')).join('')
}

export async function access(action: Kind | 'status', item?: MusicItem, commit = false): Promise<void> {
  if (!musicWeb) {
    if (typeof location === 'undefined' || location.protocol !== 'file:' || !item || item.source === 'local') return
    const account = useAccount()
    await account.restore()
    if (!account.signedIn.value) {
      location.hash = '/account'
      throw new Error('请先登录音乐账号')
    }
    return
  }
  await webAccount.restore()
  if (!webAccount.signedIn.value) {
    if (action !== 'status') location.hash = '/account'
    throw new Error('请先登录 Lilyco 账号')
  }
  const subject = webAccount.profile.value?.subject
  const response = await fetch('/api/music/access', {
    method:'POST', credentials:'same-origin', cache:'no-store', redirect:'error',
    headers:{'Content-Type':'application/json'},
    body: JSON.stringify({action,key:item ? await trackId(item) : undefined,commit}),
  })
  const data = await response.json() as Usage
  if (!webAccount.signedIn.value || webAccount.profile.value?.subject !== subject) throw new Error('账号已切换')
  if (response.status === 401) {
    usage.value=null
    location.hash='/account'
    void webAccount.restore(true)
  }
  if (data.remaining || data.vip) usage.value = data
  if (!response.ok || !data.ok) throw new Error(data.error || '暂时无法读取音乐额度')
}

export async function refreshUsage() {
  usageError.value = ''
  try { await access('status') }
  catch(e) { usage.value=null; usageError.value=e instanceof Error ? e.message : '暂时无法读取额度' }
}

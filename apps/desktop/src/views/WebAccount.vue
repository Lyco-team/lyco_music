<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import MusicAllowance from '@/components/MusicAllowance.vue'
import { useRoute } from 'vue-router'
import { ArrowRight, Camera, Cloud, Crown, LogOut, RefreshCw, Trash2, UserRound } from 'lucide-vue-next'
import { webAccount } from '@/lib/web-account'
import { resizeAvatarImage } from '@/lib/avatar-image'
import { useMembership } from '@/lib/membership'
import { useSync } from '@/lib/sync'

const route = useRoute()
const { profile, membership, vip, loading, error, syncBridgeError, needsLink, restore } = webAccount
const coreMembership = useMembership()
const {
  configured: syncConfigured,
  autoEnabled,
  autoSyncing,
  autoError,
  lastSyncedAt,
  tokenMask,
  playlists,
  favorites,
  busy: syncBusy,
  syncNow,
} = useSync()

const username = ref('')
const password = ref('')
const message = ref('')
const busy = ref(false)
const avatarInput = ref<HTMLInputElement | null>(null)
const avatarBusy = ref(false)
const avatarNotice = ref('')
const avatarError = ref('')

onMounted(() => void restore())

function pickAvatar() {
  if (avatarBusy.value || busy.value) return
  avatarError.value = ''
  avatarNotice.value = ''
  avatarInput.value?.click()
}

async function onAvatarFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || avatarBusy.value) return
  avatarBusy.value = true
  avatarError.value = ''
  avatarNotice.value = ''
  try {
    const image = await resizeAvatarImage(file)
    await webAccount.uploadAvatar(image)
    avatarNotice.value = '头像已更新。'
  } catch (reason) {
    avatarError.value = reason instanceof Error && reason.message ? reason.message : '头像上传失败，请重试。'
  } finally {
    avatarBusy.value = false
  }
}

async function removeAvatar() {
  if (avatarBusy.value || busy.value) return
  avatarBusy.value = true
  avatarError.value = ''
  avatarNotice.value = ''
  try {
    await webAccount.removeAvatar()
    avatarNotice.value = '已移除头像。'
  } catch (reason) {
    avatarError.value = reason instanceof Error && reason.message ? reason.message : '移除头像失败，请重试。'
  } finally {
    avatarBusy.value = false
  }
}

const syncStatusText = computed(() => {
  if (!syncConfigured.value) return '未开通'
  if (autoSyncing.value || syncBusy.value) return '正在同步…'
  return autoEnabled.value ? '已开启自动同步' : '已开通'
})

function fmtTime(ms: number): string {
  if (!ms) return '尚未同步'
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

async function perform(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  message.value = ''
  try {
    await action()
  } catch (reason) {
    message.value = reason instanceof Error && !(reason instanceof TypeError)
      ? reason.message : '网络连接失败，请重试。'
  } finally {
    busy.value = false
  }
}

const showLegacy = ref(false)
async function checkLegacy() {
  showLegacy.value = false
  password.value = ''
  await perform(async () => {
    const res = await fetch('/api/membership/legacy-status', {cache:'no-store'})
    const result = await res.json()
    if (!res.ok || !result.ok) throw new Error(result.error || '暂时无法验证旧会员。')
    showLegacy.value = true
  })
}
function link() {
  void perform(async () => {
    const credentials = { username: username.value.trim(), password: password.value }
    password.value = ''
    await webAccount.readMembership(credentials)
    message.value = vip.value ? '音乐会员已关联。' : '已关联，当前会员已过期。'
  })
}

function logout() {
  void perform(async () => {
    await webAccount.logout()
    location.replace('/app/#/account')
    location.reload()
  })
}

function runSync() {
  void perform(async () => {
    const res = await syncNow()
    if (res?.state === 'ok') message.value = '歌单与收藏已完成云同步。'
    else if (res?.state === 'error') message.value = res.reason || '同步失败，请稍后重试。'
  })
}

function copySubscription() {
  void perform(async () => {
    if (!membership.value) return
    try {
      await navigator.clipboard.writeText(membership.value.sub_url)
      message.value = '订阅链接已复制，请妥善保管。'
    } catch {
      message.value = '复制失败，请允许浏览器访问剪贴板。'
    }
  })
}
</script>

<template>
  <section class="mx-auto max-w-[650px] py-6 text-ncm-fg sm:py-10">
    <h1 class="mb-5 text-[26px] font-bold">我的账户</h1>
    <div class="rounded-2xl border border-ncm-divider bg-ncm-topbar p-5 sm:p-7">
      <p v-if="loading" role="status">正在检查登录状态…</p>
      <template v-else>
        <div class="flex items-center gap-4">
          <div class="grid size-16 shrink-0 place-items-center overflow-hidden rounded-full bg-ncm-accent/10 text-ncm-accent">
            <img
              v-if="profile?.avatar"
              :src="profile?.avatar || ''"
              alt="头像"
              class="size-full object-cover"
              referrerpolicy="no-referrer"
            />
            <UserRound v-else :size="30" />
          </div>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2">
              <h2 class="break-all text-xl font-semibold">{{ profile?.username || 'Lilyco 账号' }}</h2>
              <span v-if="vip" class="inline-flex items-center gap-1 rounded-full bg-ncm-accent/15 px-2.5 py-0.5 text-xs font-semibold text-ncm-accent">
                <Crown :size="13" /> VIP
              </span>
            </div>
            <p class="mt-1 text-sm text-ncm-muted">
              {{ profile ? '已通过 Lilyco 统一账号登录' : '使用同一账号访问音乐、漫画和作品库。' }}
            </p>
            <div v-if="profile" class="mt-3 flex flex-wrap items-center gap-2">
              <input
                ref="avatarInput"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                class="sr-only"
                @change="onAvatarFileChange"
              />
              <button
                type="button"
                class="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-ncm-divider px-3.5 text-xs font-medium text-ncm-fg hover:bg-black/5 disabled:opacity-55"
                :disabled="avatarBusy || busy"
                @click="pickAvatar"
              ><RefreshCw v-if="avatarBusy" :size="14" class="animate-spin" /><Camera v-else :size="14" />{{ profile?.avatar ? '更换头像' : '上传头像' }}</button>
              <button
                v-if="profile?.avatar"
                type="button"
                class="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-ncm-divider px-3.5 text-xs font-medium text-ncm-muted hover:bg-black/5 disabled:opacity-55"
                :disabled="avatarBusy || busy"
                @click="removeAvatar"
              ><Trash2 :size="14" />移除头像</button>
              <span class="text-xs text-ncm-faint">支持 PNG / JPEG / WebP，自动裁剪为 256×256</span>
            </div>
            <p v-if="avatarError" role="alert" class="mt-2 text-xs text-ncm-accent">{{ avatarError }}</p>
            <p v-else-if="avatarNotice" role="status" class="mt-2 text-xs text-ncm-muted">{{ avatarNotice }}</p>
          </div>
        </div>
        <p v-if="route.query.account_error && !profile" class="mt-4 text-sm" role="alert">登录未完成，请重新登录。</p>
        <div v-if="error" class="mt-4 text-sm" role="alert">
          {{ error }}
          <button class="min-h-11 px-3 text-ncm-accent" @click="restore(true)">重试</button>
        </div>
        <MusicAllowance v-if="profile" />
        <a v-if="!profile && !error" href="/api/account/start" class="primary mt-6">
          登录或注册 Lilyco 账号 <ArrowRight :size="18" />
        </a>
        <template v-if="profile">
          <div class="mt-6 border-t border-ncm-divider pt-5">
            <h3 class="flex items-center gap-2 font-semibold"><Crown :size="19" class="text-ncm-accent" />音乐会员</h3>
            <div v-if="membership" class="mt-3 text-sm">
              <p class="break-all">{{ membership.username }} · {{ membership.plan.id === 'music_annual' ? '年卡' : '月卡' }} · {{ membership.active ? '有效' : '已过期' }}</p>
              <p class="mt-1 text-ncm-muted">{{ membership.plan.expires_at ? '到期日 ' + membership.plan.expires_at.slice(0, 10) : '长期有效' }}</p>
              <p v-if="membership.active" class="mt-1 text-xs text-ncm-muted">
                {{ coreMembership.isActive.value ? '音源订阅已自动接通，无需手动粘贴链接。' : (syncBridgeError || '正在同步会员音源订阅…') }}
              </p>
              <p v-if="membership.source === 'lilyco'" class="mt-2 text-xs text-ncm-muted">主站已自动识别音乐权益，无需再次登录。</p>
              <button v-else-if="membership.active" class="primary mt-4" :disabled="busy" @click="copySubscription">复制订阅链接</button>
            </div>
            <div v-else-if="needsLink" class="mt-3 text-sm">
              <p>当前 Lilyco 账号暂无音乐会员，可使用每日免费额度。</p>
              <button type="button" :disabled="busy" class="py-3 text-ncm-accent" @click="checkLegacy">找回旧版音乐会员</button>
              <form v-if="showLegacy" class="grid gap-3" @submit.prevent="link">
              <p class="text-ncm-muted">已有音乐会员？验证原会员账号后，会员权益将关联到当前 Lilyco 账号。</p>
              <label>原会员账号<input v-model="username" autocomplete="username" required maxlength="128"></label>
              <label>原会员密码<input v-model="password" type="password" autocomplete="current-password" required maxlength="256"></label>
              <button class="primary" :disabled="busy || !username.trim() || !password">验证并关联会员</button>
              </form>
            </div>
          </div>

          <div class="mt-6 border-t border-ncm-divider pt-5">
            <div class="flex items-center justify-between gap-2">
              <h3 class="flex items-center gap-2 font-semibold"><Cloud :size="19" class="text-ncm-accent" />云同步</h3>
              <span
                class="rounded-full px-2.5 py-0.5 text-xs font-medium"
                :class="syncConfigured ? 'bg-[#e8f6ec] text-[#2f7d47]' : 'bg-black/5 text-ncm-muted'"
              >{{ syncStatusText }}</span>
            </div>
            <div class="mt-3 text-sm text-ncm-muted">
              <p>当前歌单 {{ playlists.length }} 个 · 收藏 {{ favorites.length }} 首</p>
              <p v-if="syncConfigured" class="mt-1 text-xs">
                令牌 {{ tokenMask || '—' }} · 最近同步 {{ fmtTime(lastSyncedAt) }}
              </p>
              <p v-else class="mt-1 text-xs">有效音乐会员可自动同步网页版歌单与收藏。</p>
              <p v-if="membership?.source === 'lilyco' && syncConfigured" class="mt-1 text-xs">网页端使用 Lilyco 云同步，旧服务的云端歌单尚未迁入。</p>
              <p v-if="autoError" class="mt-1 text-xs text-ncm-accent">{{ autoError }}</p>
              <div class="mt-3 flex flex-wrap items-center gap-3">
                <button
                  v-if="syncConfigured"
                  type="button"
                  class="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-ncm-divider px-4 text-xs font-medium text-ncm-fg hover:bg-black/5"
                  :disabled="busy || syncBusy"
                  @click="runSync"
                ><RefreshCw :size="14" />立即同步</button>
                <RouterLink class="inline-flex min-h-11 items-center text-xs text-ncm-accent" to="/sync">查看云同步详情 →</RouterLink>
              </div>
            </div>
          </div>

          <p v-if="message" role="status" class="mt-4 text-sm">{{ message }}</p>

          <div class="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-ncm-divider pt-3 text-sm">
            <RouterLink class="flex min-h-11 items-center text-ncm-accent" to="/membership">管理音乐订阅</RouterLink>
            <button class="flex min-h-11 items-center gap-2 text-ncm-muted" :disabled="busy" @click="logout"><LogOut :size="16" />退出音乐站</button>
          </div>
        </template>
      </template>
    </div>
  </section>
</template>

<style scoped>
.primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: .5rem;
  min-height: 44px;
  padding: .6rem 1rem;
  border-radius: 2rem;
  background: var(--color-ncm-accent);
  color: white;
  font-weight: 600;
  font-size: 15px;
}
button:disabled { opacity: .55; }
input {
  display: block;
  width: 100%;
  min-width: 0;
  margin-top: .35rem;
  border: 1px solid var(--color-ncm-divider);
  border-radius: .75rem;
  padding: .7rem;
  font-size: 16px;
}
</style>

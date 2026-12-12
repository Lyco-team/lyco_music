<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { ArrowRight, Crown, LogOut, UserRound } from 'lucide-vue-next'
import { webAccount } from '@/lib/web-account'

const route = useRoute()
const {profile, membership, loading, error, needsLink, restore} = webAccount
const username = ref('')
const password = ref('')
const message = ref('')
const busy = ref(false)

onMounted(() => void restore())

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

function link() {
  void perform(async () => {
    const credentials = {username: username.value.trim(), password: password.value}
    password.value = ''
    await webAccount.readMembership(credentials)
    message.value = '音乐会员已关联。'
  })
}

function logout() {
  void perform(async () => {
    const response = await fetch('/api/account/logout', {method: 'POST', redirect: 'error'})
    if (response.status !== 204) throw new Error('退出失败，请重试。')
    location.replace('/app/#/account')
    location.reload()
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
          <div class="grid size-12 shrink-0 place-items-center rounded-full bg-ncm-accent/10 text-ncm-accent">
            <UserRound :size="25" />
          </div>
          <div class="min-w-0">
            <h2 class="break-all text-xl font-semibold">{{ profile?.username || 'Lilyco 账号' }}</h2>
            <p class="mt-1 text-sm text-ncm-muted">{{ profile ? '已登录 Lilyco 音乐' : '使用同一账号访问音乐、漫画和作品库。' }}</p>
          </div>
        </div>
        <p v-if="route.query.account_error && !profile" class="mt-4 text-sm" role="alert">登录未完成，请重新登录。</p>
        <div v-if="error" class="mt-4 text-sm" role="alert">
          {{ error }}
          <button class="min-h-11 px-3 text-ncm-accent" @click="restore(true)">重试</button>
        </div>
        <a v-if="!profile && !error" href="/api/account/start" class="primary mt-6">
          登录或注册 Lilyco 账号 <ArrowRight :size="18" />
        </a>
        <template v-if="profile">
          <div class="mt-6 border-t border-ncm-divider pt-5">
            <h3 class="flex items-center gap-2 font-semibold"><Crown :size="19" class="text-ncm-accent" />音乐会员</h3>
            <div v-if="membership" class="mt-3 text-sm">
              <p class="break-all">{{ membership.username }} · {{ membership.plan.id === 'music_annual' ? '年卡' : '月卡' }} · {{ membership.active ? '有效' : '已过期' }}</p>
              <p class="mt-1 text-ncm-muted">{{ membership.plan.expires_at ? '到期日 ' + membership.plan.expires_at.slice(0, 10) : '长期有效' }}</p>
              <button v-if="membership.active" class="primary mt-4" :disabled="busy" @click="copySubscription">复制订阅链接</button>
            </div>
            <form v-else-if="needsLink" class="mt-3 grid gap-3 text-sm" @submit.prevent="link">
              <p class="text-ncm-muted">已有音乐会员？验证原会员账号后，会员权益将关联到当前 Lilyco 账号。</p>
              <label>原会员账号<input v-model="username" autocomplete="username" required maxlength="128"></label>
              <label>原会员密码<input v-model="password" type="password" autocomplete="current-password" required maxlength="256"></label>
              <button class="primary" :disabled="busy || !username.trim() || !password">验证并关联会员</button>
            </form>
            <p v-if="message" role="status" class="mt-3 text-sm">{{ message }}</p>
          </div>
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

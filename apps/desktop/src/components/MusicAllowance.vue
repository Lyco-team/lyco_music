<script setup lang="ts">
import { onMounted, onUnmounted, watch } from 'vue'
import { usage, usageError, refreshUsage } from '@/lib/music-access'
import { WALLET_URL } from '@lxmn/core'
import { webAccount } from '@/lib/web-account'
const labels = {play:'播放',download:'下载',lyrics:'歌词'}
const signedIn = webAccount.signedIn
function refresh() { if (signedIn.value) void refreshUsage() }
watch(signedIn, value=>{usage.value=null; if(value) refresh()})
onMounted(()=>{refresh();window.addEventListener('focus',refresh)})
onUnmounted(()=>window.removeEventListener('focus',refresh))
</script>
<template>
  <section class="allowance" data-music-allowance aria-label="音乐权益">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <strong>{{ !signedIn ? '登录后听歌' : usage?.vip ? '音乐会员 · 不限每日首数' : '今日剩余额度' }}</strong>
      <button v-if="signedIn" class="underline" @click="refresh">刷新额度</button>
      <a v-else href="/api/account/start" class="underline">登录 Lilyco</a>
    </div>
    <div v-if="!usage?.vip" class="slots">
      <span v-for="(label,key) in labels" :key="key">{{ label }} <b>{{ signedIn ? usage?.remaining?.[key] ?? '–' : 10 }}</b> / 10 首</span>
    </div>
    <p v-if="signedIn && usageError" role="alert">{{ usageError }}</p>
    <p>{{ usage?.vip ? '优先匹配完整音源，不自动播放试听。可用曲目以各平台授权为准。' : '三项分别计数，同一项当天重复使用同一曲目只计一次。北京时间 00:00 重置。' }}</p>
    <a :href="WALLET_URL" target="_blank" rel="noopener noreferrer" class="underline">前往 Lilyco 主站充值 →</a>
    <p>充值增加主站钱包余额，不会自动开通音乐会员。请勿购买代理套餐来续费音乐。</p>
  </section>
</template>
<style scoped>
.allowance {margin:16px 0; padding:20px;border-radius:18px;background:linear-gradient(118deg,#202345,#553453);color:#fff;font-size:14px}
.slots {display:flex;flex-wrap:wrap;gap:10px 24px;margin-top:12px}
.slots b {font-size:20px;color:#ffe4ae}
.allowance p {margin:8px 0;font-size:13px;color:#eae6f3}
.allowance a,.allowance button {min-height:32px;color:#ffedcc}
</style>

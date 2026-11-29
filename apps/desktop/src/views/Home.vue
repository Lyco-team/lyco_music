<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { coverFor } from '@/lib/covers'
import { useI18n } from '@/lib/i18n'
import { usePlayer } from '@/lib/player'
import { useRecommend } from '@/lib/recommend'
import { WY_BOARDS } from '@lxmn/core'
import ChannelCard from '@/components/ui/ChannelCard.vue'
import PlaylistCard from '@/components/ui/PlaylistCard.vue'
import ActivityBanner from '@/components/ui/ActivityBanner.vue'

const { t } = useI18n()
const player = usePlayer()
const {
  items: recommendItems, loading: recommendLoading, source: recommendSource, refresh: refreshRecommend,
  playlists: recommendedPlaylists, refreshPlaylists,
  discoveryItems, discoveryLoading, refreshDiscovery,
} = useRecommend()

/** 展示用歌单：真实个性化推荐优先，空/失败时回退静态兜底（首页永不空白） */
const fallbackPlaylists = [
  '华语流行精选', '轻音乐助眠', '深夜电台', '电子舞曲', '摇滚经典',
  '民谣故事', '古典名曲', '爵士夜曲', '影视原声',
].map(title => ({ id: `fallback-${title}`, title, cover: '', plays: 0 }))
const displayPlaylists = computed(() => recommendedPlaylists.value.length
  ? recommendedPlaylists.value.map(p => ({ id: p.id, title: p.name, cover: p.cover, plays: p.playCount, reason: p.reason }))
  : fallbackPlaylists)

/**
 * 首页「推荐」—— 实测规格：
 * 频道卡 7 张、207x266（比例 0.78）、间距 20px，整图背景 + 底部蒙层
 * 推荐歌单 1 行 9 列、封面 156x157、水平间距 19~20px、标题 2 行省略
 * 精选活动 4 张横幅、373x209、间距 24~25px
 * 区块纵向间距 38~47px
 */
const channels = computed(() => [
  { title: t('home.ch.daily', '每日推荐'), desc: t('home.ch.dailyDesc', '根据你的口味生成'), tone: '#e57373', keyword: '热门' },
  { title: t('home.ch.roam', '私人漫游'), desc: t('home.ch.roamDesc', '无限漫游'), tone: '#64b5f6', keyword: '华语流行' },
  { title: t('home.ch.radar', '私人雷达'), desc: t('home.ch.radarDesc', '为你精选'), tone: '#9575cd', keyword: '轻音乐' },
  { title: t('home.ch.hiphop', '嘻哈/说唱日推'), desc: t('home.ch.updated', '每日更新'), tone: '#4db6ac', keyword: '说唱' },
  { title: t('home.ch.mood', '心情氛围歌单'), desc: t('home.ch.moodDesc', '此刻的心情'), tone: '#ffb74d', keyword: '治愈' },
  { title: t('home.ch.western', '欧美流行日推'), desc: t('home.ch.updated', '每日更新'), tone: '#7986cb', keyword: '欧美流行' },
  { title: t('home.ch.folk', '民谣日推'), desc: t('home.ch.updated', '每日更新'), tone: '#a1887f', keyword: '民谣' },
])

const router = useRouter()

const covers = reactive<Record<string, string>>({})
const loaded = ref(false)
const channelsRow = ref<HTMLElement | null>(null)
const playlistsRow = ref<HTMLElement | null>(null)

async function fillCover(key: string): Promise<void> {
  const url = await coverFor(key).catch(() => '')
  if (url) covers[key] = url
}

onMounted(async () => {
  const channelKeys = [...new Set(channels.value.map(c => c.keyword))]
  const rest = [...new Set(fallbackPlaylists.map(p => p.title))].filter(k => !channelKeys.includes(k))
  await Promise.all(channelKeys.map(fillCover))
  loaded.value = true
  void Promise.all(rest.map(fillCover))
  // 拉真实个性化推荐（服务端全局 CF，未登录回退本地引擎）
  void refreshRecommend()
  // 拉个性化歌单推荐（口味关键词 → 搜歌单 → 重排）
  void refreshPlaylists()
  // 拉全网探索（官方榜新歌/飙升/热歌，按口味排序 + 注入推荐候选池）
  void refreshDiscovery()
})

function picFor(keyword: string, fallback: string): string {
  return covers[keyword] || fallback
}

function openChannel(keyword: string): void {
  void router.push({ name: 'search', query: { q: keyword } })
}

/** 打开发现页的排行榜（全部 18 个官方榜） */
function openBoards(): void {
  void router.push({ name: 'discover' })
}

function scrollRow(el: HTMLElement | null, dir: -1 | 1): void {
  el?.scrollBy({ left: dir * 454, behavior: 'smooth' })
}


const activities = ['新歌抢先听', '会员福利社', '音乐人计划', '线下演出'].map((title, i) => ({
  id: i,
  title,
}))

function openPlaylist(title: string): void {
  void router.push({ name: 'search', query: { q: title } })
}
</script>

<template>
  <div class="pt-4">
    <!-- ============ 顶部精选频道：7 张，207x266 ============ -->
    <section class="relative">
      <div ref="channelsRow" class="no-scrollbar flex gap-5 overflow-x-auto scroll-smooth pb-1">
        <ChannelCard
          v-for="ch in channels"
          :key="ch.title"
          :title="ch.title"
          :desc="ch.desc"
          :tone="ch.tone"
          :cover="covers[ch.keyword]"
          @open="openChannel(ch.keyword)"
        />
      </div>

      <button type="button" class="absolute -left-9 top-1/2 -translate-y-1/2 text-[26px] text-[#b9bfca] hover:text-ncm-accent" aria-label="上一组" @click="scrollRow(channelsRow, -1)">‹</button>
      <button type="button" class="absolute -right-9 top-1/2 -translate-y-1/2 text-[26px] text-[#b9bfca] hover:text-ncm-accent" aria-label="下一组" @click="scrollRow(channelsRow, 1)">›</button>
    </section>

    <!-- ============ 每日推荐 · 为你而选（真实协同过滤） ============ -->
    <section class="mt-[43px]">
      <div class="mb-[18px] flex items-center gap-2">
        <h2 class="text-[24px] font-bold leading-8 text-ncm-fg">每日推荐 · 为你而选</h2>
        <span class="rounded-full bg-ncm-accent/10 px-2 py-[2px] text-[12px] text-ncm-accent">
          {{ recommendSource === 'server' ? '个性化' : '本地推荐' }}
        </span>
        <div class="flex-1" />
        <button type="button" class="text-[15px] text-ncm-faint hover:text-ncm-accent" aria-label="换一批" @click="refreshRecommend()">↻ 换一批</button>
      </div>

      <p v-if="recommendLoading" class="text-[14px] text-ncm-faint">正在根据你的口味生成推荐…</p>
      <p v-else-if="!recommendItems.length" class="text-[14px] text-ncm-faint">
        多听几首歌、收藏几首喜欢的，推荐会越来越懂你。
      </p>
      <div v-else class="grid grid-cols-5 gap-x-5 gap-y-4">
        <div
          v-for="(song, i) in recommendItems.slice(0, 10)"
          :key="String(song.source) + '-' + String(song.songmid ?? song.id) + '-' + i"
          class="group cursor-pointer rounded-lg bg-white/5 p-3 hover:bg-white/10"
          :title="String((song as any).reason || '')"
          @click="player.play(song, recommendItems)"
        >
          <div class="relative mb-2 aspect-square w-full overflow-hidden rounded">
            <img :src="song.picUrl || './art/playlist-default.jpg'" :alt="song.name" class="h-full w-full object-cover" loading="lazy" />
            <span class="absolute bottom-1 right-1 rounded bg-black/60 px-1.5 py-0.5 text-[11px] text-white/80">▶</span>
          </div>
          <div class="truncate text-[14px] text-ncm-fg">{{ song.name }}</div>
          <div class="mt-0.5 truncate text-[12px] text-ncm-faint">{{ song.singer }}</div>
          <div v-if="(song as any).reason" class="mt-1 truncate text-[11px] text-ncm-accent/80">{{ (song as any).reason }}</div>
        </div>
      </div>
    </section>

    <!-- ============ 新歌速递 · 全网探索（榜单内容池 + 口味排序） ============ -->
    <section class="mt-[43px]">
      <div class="mb-[18px] flex items-center gap-2">
        <h2 class="text-[24px] font-bold leading-8 text-ncm-fg">新歌速递 · 全网探索</h2>
        <span class="rounded-full bg-ncm-accent/10 px-2 py-[2px] text-[12px] text-ncm-accent">全网榜单</span>
        <div class="flex-1" />
        <button type="button" class="mr-4 text-[15px] text-ncm-faint hover:text-ncm-accent" @click="openBoards()">全部榜单 ›</button>
        <button type="button" class="text-[15px] text-ncm-faint hover:text-ncm-accent" aria-label="换一批" @click="refreshDiscovery()">↻ 换一批</button>
      </div>

      <p v-if="discoveryLoading" class="text-[14px] text-ncm-faint">正在拉取全网新歌榜…</p>
      <p v-else-if="!discoveryItems.length" class="text-[14px] text-ncm-faint">暂时连不上榜单，稍后再试。</p>
      <div v-else class="grid grid-cols-5 gap-x-5 gap-y-4">
        <div
          v-for="(song, i) in discoveryItems.slice(0, 20)"
          :key="String(song.source) + '-' + String(song.songmid ?? song.id) + '-' + i"
          class="group cursor-pointer rounded-lg bg-white/5 p-3 hover:bg-white/10"
          :title="String((song as any).reason || '')"
          @click="player.play(song, discoveryItems)"
        >
          <div class="relative mb-2 aspect-square w-full overflow-hidden rounded">
            <img :src="song.picUrl || './art/playlist-default.jpg'" :alt="song.name" class="h-full w-full object-cover" loading="lazy" />
            <span class="absolute bottom-1 right-1 rounded bg-black/60 px-1.5 py-0.5 text-[11px] text-white/80">▶</span>
          </div>
          <div class="truncate text-[14px] text-ncm-fg">{{ song.name }}</div>
          <div class="mt-0.5 truncate text-[12px] text-ncm-faint">{{ song.singer }}</div>
          <div v-if="(song as any).reason" class="mt-1 truncate text-[11px] text-ncm-accent/80">{{ (song as any).reason }}</div>
        </div>
      </div>
    </section>

    <!-- ============ 排行榜：网易云官方榜入口（点开进发现页看完整曲目） ============ -->
    <section class="mt-[43px]">
      <div class="mb-[18px] flex items-center gap-2">
        <h2 class="text-[24px] font-bold leading-8 text-ncm-fg">排行榜</h2>
        <span class="text-[20px] leading-8 text-ncm-fainter">›</span>
        <div class="flex-1" />
        <button type="button" class="text-[15px] text-ncm-faint hover:text-ncm-accent" @click="openBoards()">全部榜单</button>
      </div>
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        <button
          v-for="b in WY_BOARDS.slice(0, 8)"
          :key="b.id"
          type="button"
          class="rounded-xl border border-ncm-divider p-4 text-left transition-all hover:border-ncm-accent/60 hover:bg-ncm-accent/5"
          @click="openBoards()"
        >
          <p class="text-[15px] font-medium text-ncm-fg">{{ b.name }}</p>
          <p class="mt-1 text-[12px] leading-[17px] text-ncm-faint">{{ b.desc }}</p>
        </button>
      </div>
    </section>

    <!-- ============ 推荐歌单：9 列，封面 156x157 ============ -->
    <section class="mt-[43px]">
      <div class="mb-[18px] flex items-center gap-2">
        <h2 class="text-[24px] font-bold leading-8 text-ncm-fg">推荐歌单</h2>
        <span class="text-[20px] leading-8 text-ncm-fainter">›</span>
        <div class="flex-1" />
        <button type="button" class="text-[15px] text-ncm-faint hover:text-ncm-accent" aria-label="刷新" @click="refreshPlaylists()">↻</button>
      </div>

      <div ref="playlistsRow" class="no-scrollbar flex gap-5 overflow-x-auto scroll-smooth pb-1">
        <PlaylistCard
          v-for="pl in displayPlaylists"
          :key="pl.id"
          :title="pl.title"
          :cover="pl.cover || picFor(pl.title, './art/playlist-default.jpg')"
          :plays="pl.plays"
          @open="openPlaylist(pl.title)"
        />
      </div>
    </section>

    <!-- ============ 精选活动：4 张，373x209 ============ -->
    <section class="mt-[43px]">
      <div class="mb-[18px] flex items-center gap-2">
        <h2 class="text-[24px] font-bold leading-8 text-ncm-fg">精选活动</h2>
        <span class="text-[20px] leading-8 text-ncm-fainter">›</span>
      </div>

      <div class="no-scrollbar flex gap-[24px] overflow-x-auto scroll-smooth pb-1">
        <ActivityBanner
          v-for="a in activities"
          :key="a.id"
          :title="a.title"
          @open="openPlaylist(a.title)"
        />
      </div>
    </section>
  </div>
</template>

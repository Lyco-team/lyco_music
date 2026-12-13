<script setup lang="ts">
import { computed, ref } from 'vue'
import { locale } from '@/lib/i18n'
import { safeFileName, saveText } from '@/lib/download'
import { buildSrt, type SubtitleMode } from '@/lib/subtitles'
const props = defineProps<{
  name: string; artist: string; duration: number; plain: boolean; busy: boolean; preview: boolean
  lines: readonly { time: number; text: string; translation?: string }[]
}>()
defineEmits<{ audio: []; lrc: [] }>()
const message = ref('')
const labels = computed(() => ({
  'zh-CN': ['下载歌曲','原文','译文','双语','暂无时间轴','暂无译文','仅试听','导出失败','正在下载'],
  'zh-TW': ['下載歌曲','原文','譯文','雙語','暫無時間軸','暫無譯文','僅試聽','匯出失敗','正在下載'],
  'en-US': ['Audio','Original','Translation','Bilingual','No timestamps','No translation','Preview only','Export failed','Downloading'],
  'ko-KR': ['곡 다운로드','원문','번역','이중 언어','타임스탬프 없음','번역 없음','미리 듣기','내보내기 실패','다운로드 중'],
}[locale.value]))
const modes: SubtitleMode[] = ['original','translation','bilingual']
const timed = computed(() => !props.plain && props.lines.some(l=>Number.isFinite(l.time) && l.text.trim()))
const translated = computed(() => props.lines.some(l=>l.translation?.trim()))
async function save(mode: SubtitleMode) {
  message.value = ''
  const content = buildSrt(props.lines,mode,props.preview ? 0 : props.duration)
  if (!content) { message.value = labels.value[4] ?? ''; return }
  try {
    const file = safeFileName(props.name + ' - ' + props.artist) + '.' + mode + '.srt'
    const result = await saveText(file,content)
    if (!result.ok && !result.canceled) message.value = result.error || labels.value[7] || ''
  } catch { message.value = labels.value[7] ?? '' }
}
</script>
<template>
  <div class="exports" data-track-exports>
    <button type="button" :disabled="busy || preview" @click="$emit('audio')">{{ labels[preview ? 6 : busy ? 8 : 0] }}</button>
    <button type="button" :disabled="!lines.length" @click="$emit('lrc')">LRC</button>
    <button v-for="(mode,i) in modes" :key="mode" type="button" :disabled="!timed || (i > 0 && !translated)"
      @click="save(mode)">{{ labels[i+1] }} SRT</button>
    <span role="status">{{ message || (!timed ? labels[4] : !translated ? labels[5] : '') }}</span>
  </div>
</template>
<style scoped>
.exports{display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:12px;margin-bottom:10px;flex:none}
.exports button{border:1px solid currentColor;border-radius:18px;padding:5px 10px;min-height:34px}
.exports button:first-child{background:#fff;color:#2a2038;border-color:white}
.exports button:disabled{opacity:.52;cursor:not-allowed}
.exports button:enabled:hover,.exports button:focus-visible{outline:2px solid currentColor;outline-offset:1px}
</style>

<script setup lang="ts">
import {ref,watch} from 'vue'
import {intervalSeconds} from '@lxmn/core'
import {usePlayer,biliRequest} from '../lib/player'
import {rank} from '../../../../deploy/bili/public/match.mjs'
import catalog from '../../../../deploy/bili/public/catalog.json'
const player=usePlayer()
const choices=ref<ReturnType<typeof rank>>([])
const index=ref(0)
const search=ref('')
const busy=ref(false)
const cached=ref(false)
function close(){biliRequest.value=0}
watch(()=>[player.state.loading,player.state.playing,player.state.url] as const,([loading,playing,url])=>{
  if(loading||playing||url)close()
})
watch(biliRequest,async(request,_,cleanup)=>{
  choices.value=[]
  index.value=0
  search.value=''
  const item=player.current.value
  if(!request||!item||item.source==='local')return
  const title=item.name.replace(/\s*[(（](?:feat\.?|ft\.?|featuring)\s+[^)）]+[)）]/gi,'').trim()
  const artist=item.singer.split(/[（(/、]/)[0]?.trim()||''
  if(!title||!artist)return
  const seconds=intervalSeconds(item.interval)
  search.value='https://search.bilibili.com/all?keyword='+encodeURIComponent(title+' '+artist)
  const controller=new AbortController()
  const timer=setTimeout(()=>controller.abort(),7000)
  cleanup(()=>{clearTimeout(timer);controller.abort()})
  busy.value=true
  let rows=catalog
  cached.value=true
  try{
    const params=new URLSearchParams({title,artist,seconds:String(seconds)})
    const res=await fetch('https://bili.lilyco42.top/api/search?'+params,{credentials:'omit',signal:controller.signal})
    if(res.ok){
      const data=await res.json()
      if(request===biliRequest.value&&Array.isArray(data.results)&&data.results.length){
        rows=data.results
        cached.value=!!data.cached
      }
    }
  }catch{/* Fall back to verified metadata. */}
  finally{clearTimeout(timer)}
  if(request!==biliRequest.value)return
  busy.value=false
  choices.value=rank(rows.map(v=>({...v,bvid:v.id,duration:v.seconds,like:v.likes})),title,artist,seconds)
})
</script>
<template>
  <aside v-if="search" class="bili-box" aria-label="B 站备用播放器">
    <div><strong>{{ busy?'正在查找 B 站视频…':choices.length?'B 站候选视频':'暂无匹配视频' }}</strong>
      <button v-if="index+1<choices.length" @click="index++">下一条</button>
      <button @click="close">关闭</button>
    </div>
    <template v-if="choices[index]">
      <iframe :key="choices[index]!.id" :title="choices[index]!.title" :src="'https://player.bilibili.com/player.html?autoplay=1&muted=0&bvid='+choices[index]!.id" allow="autoplay; fullscreen" allowfullscreen />
      <a :href="'https://www.bilibili.com/video/'+choices[index]!.id" target="_blank" rel="noopener">{{ choices[index]!.title }} ↗</a>
      <small>{{ choices[index]!.author }} · {{ choices[index]!.likes }} 赞{{ cached?' · 缓存结果':'' }}</small>
    </template>
    <div><a :href="search" target="_blank" rel="noopener">B 站搜索 ↗</a><a href="/tools/bili/" target="_blank" rel="noopener">音频工具 ↗</a></div>
  </aside>
</template>
<style scoped>
.bili-box{position:fixed;right:14px;bottom:119px;z-index:80;width:min(370px,92vw);max-height:65vh;overflow:auto;padding:14px;background:#152135;color:white;box-shadow:0 8px 30px #0004;border-radius:14px;font-size:13px}
.bili-box div{display:flex;align-items:center;gap:14px;justify-content:space-between}
.bili-box button,.bili-box a{color:#b7daff;cursor:pointer}
.bili-box small{display:block;margin:6px 0;color:#e4e9f4}
iframe{width:100%;aspect-ratio:16/9;border:0;margin:10px 0}
</style>

import {openMp3Stream} from '../../../../deploy/bili/public/stream.mjs'
import {intervalSeconds,type MusicItem} from '@lxmn/core'
import {rank} from '../../../../deploy/bili/public/match.mjs'

export function localMatchingEnabled(){
  try{return localStorage.getItem('lyco.match.local')==='yes'}catch{return false}
}

async function post(path:string,body:object,signal:AbortSignal){
  const result=await fetch('http://127.0.0.1:17643/'+path,{
    method:'POST',credentials:'omit',redirect:'error',cache:'no-store',signal,
    headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
  })
  if(!result.ok)throw new Error('未找到可播放的匹配版本')
  return result
}

export async function matchRecording(item:MusicItem,signal:AbortSignal){
  const title=item.name.replace(/\s*[(（](?:feat\.?|ft\.?|featuring)\s+[^)）]+[)）]/gi,'').trim()
  const artist=item.singer.split(/[（(/、]/)[0]?.trim()
  if(!title||!artist||item.source==='local')return null
  const result=await post('search',{keyword:title+' '+artist},signal)
  const {rows}=await result.json()
  const candidates=rank(rows,title,artist,intervalSeconds(item.interval))
  for(const candidate of candidates.slice(0,2)){
    try{
      const r=await post('mp3',{id:candidate.id,authorized:true},signal)
      const media=openMp3Stream(r,candidate.seconds,signal)
      if(media)return {candidate,blob:media}
      const blob=await r.blob()
      if(blob.type==='audio/mpeg'&&blob.size>0)return {candidate,blob}
    }catch(e){if(signal.aborted)throw e}
  }
  return null
}

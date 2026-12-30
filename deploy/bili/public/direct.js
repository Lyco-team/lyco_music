import {openMp3Stream} from './stream.mjs'
import {rank,video,valid} from './match.mjs'
const $=id=>document.getElementById(id),node=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text})
const time=v=>Math.floor(v.seconds/60)+':'+String(v.seconds%60).padStart(2,'0')
const label=v=>v.display+' · '+time(v)
$('auto').checked=localStorage.getItem('lyco.match.local')!=='no'
$('priority').checked=$('auto').checked&&localStorage.getItem('lyco.match.priority')!=='no'
$('auto').onchange=()=>{
 if(!$('auto').checked){
  $('priority').checked=false
  localStorage.setItem('lyco.match.priority','no')
 }else if(localStorage.getItem('lyco.match.priority')===null){
  $('priority').checked=true
  localStorage.setItem('lyco.match.priority','yes')
 }
 localStorage.setItem('lyco.match.local',$('auto').checked?'yes':'no')
}
$('priority').onchange=()=>{
 if($('priority').checked){
  $('auto').checked=true
  localStorage.setItem('lyco.match.local','yes')
  localStorage.setItem('lyco.match.priority','yes')
 }else localStorage.setItem('lyco.match.priority','no')
}
const client='http://127.0.0.1:17643'
let request,objectURL,streamURL
function reset(){
 request?.abort()
 request=new AbortController()
 $('help').hidden=true
 $('player').replaceChildren()
 if(streamURL)URL.revokeObjectURL(streamURL)
 if(objectURL)URL.revokeObjectURL(objectURL)
 return request.signal
}
async function post(path,body,signal){
 const res=await fetch(client+'/'+path,{method:'POST',headers:{'Content-Type':'application/json'},credentials:'omit',cache:'no-store',redirect:'error',body:JSON.stringify(body),signal})
 if(!res.ok)throw Error((await res.json().catch(()=>({}))).error||'处理失败')
 return res
}
const tokenStatus=$('token-status')
function renderToken(t){
 $('clear-token').hidden=!t?.configured
 tokenStatus.dataset.state=''
 if(t?.verified)tokenStatus.textContent='B 站已连接'+(t.uname?'：'+t.uname:'')
 else if(t?.configured)tokenStatus.textContent='凭据已保存，尚未验证'
 else tokenStatus.textContent='尚未导入 B 站凭据'
}
async function refreshToken(){
 try{
  const {token}=await (await post('status',{})).json()
  renderToken(token)
 }catch{
  tokenStatus.dataset.state='error'
  tokenStatus.textContent='本机组件未连接（127.0.0.1:17643）'
  $('clear-token').hidden=true
 }
}
$('save-token').onclick=async()=>{
 const input=$('token'),token=input.value.trim()
 if(!token)return
 const button=$('save-token')
 button.disabled=true
 tokenStatus.dataset.state=''
 try{
  const {token:status,warning}=await (await post('token',{token})).json()
  input.value=''
  renderToken(status)
  $('auto').checked=true
  $('priority').checked=true
  localStorage.setItem('lyco.match.local','yes')
  localStorage.setItem('lyco.match.priority','yes')
  tokenStatus.textContent+=' · 已开启自动匹配与优先本机匹配'+(warning?'（'+warning+'）':'')
 }catch(e){
  tokenStatus.dataset.state='error'
  tokenStatus.textContent=e.message
 }finally{button.disabled=false}
}
$('clear-token').onclick=async()=>{
 const button=$('clear-token')
 button.disabled=true
 tokenStatus.dataset.state=''
 try{
  const {token}=await (await post('token',{token:''})).json()
  renderToken(token)
 }catch(e){
  tokenStatus.dataset.state='error'
  tokenStatus.textContent=e.message
 }finally{button.disabled=false}
}
void refreshToken()
function error(e){
 if(e instanceof TypeError){
  $('help').hidden=false
  $('status').textContent='无法连接本机组件。'
 }else $('status').textContent=e.message
}
async function convert(v){
 const signal=reset()
 for(const b of document.querySelectorAll('.row'))b.setAttribute('aria-current',String(b.dataset.id===v.id))
 const link=node('a','查看原投稿 ↗')
 link.href='https://www.bilibili.com/video/'+v.id;link.target='_blank';link.rel='noopener noreferrer'
 const detail=node('details','')
 detail.append(node('summary','版本详情'),node('p',v.title+' · '+v.author+' · '+v.likes.toLocaleString()+' 赞'),link)
 $('player').append(node('strong',label(v)),detail)
 $('status').textContent='已匹配，正在准备播放…'
 try{
  const response=await post('mp3',{id:v.id,authorized:true},signal)
  const audio=document.createElement('audio')
  audio.controls=true
  const media=openMp3Stream(response.clone(),v.seconds,signal)
  if(media){
    streamURL=URL.createObjectURL(media)
    audio.src=streamURL
    $('player').append(audio)
    $('status').textContent='可播放 · 正在生成完整 MP3…'
    void audio.play().catch(()=>{})
  }
  const blob=await response.blob()
  if(signal.aborted)return
  if(!blob.size||blob.type!=='audio/mpeg')throw Error('没有获取到有效 MP3')
  objectURL=URL.createObjectURL(blob)
  if(!media){audio.src=objectURL;$('player').append(audio);void audio.play().catch(()=>{})}
  const save=node('a','下载 MP3 · '+(blob.size/1048576).toFixed(2)+' MB')
  save.download=v.display.replace(/[\\/:*?"<>|]/g,'_').slice(0,100)+'.mp3'
  save.href=objectURL
  audio.before(save)
  $('status').textContent='匹配成功 · 可播放或保存'
 }catch(e){if(!signal.aborted)error(e)}
}
document.querySelector('form').onsubmit=async e=>{
 e.preventDefault()
 const signal=reset(),title=$('title').value.trim(),artist=$('artist').value.trim()
 const id=title.match(/(?:^|\/)(BV[0-9A-Za-z]{10})(?:$|[/?#])/)?.[1]
 $('status').textContent='正在搜索…';$('results').replaceChildren()
 try{
  if(!id&&(/https?:\/\//i.test(title)||!title))throw Error('请输入歌名或含 BV 号的视频链接')
  if(id&&!valid(id))throw Error('BV 号无效')
  const song=title.replace(/\s*[(（](?:feat\.?|ft\.?|featuring)\s+[^)）]+[)）]/gi,'').trim()
  const singer=artist.split(/[（(/、]/)[0].trim()
  const {rows}=await (await post('search',id?{id}:{keyword:[song,singer].filter(Boolean).join(' ')},signal)).json()
  if(signal.aborted)return
  const results=id?rows.filter(v=>v.bvid===id).map(video):rank(rows,song,singer,0)
  if(!results.length)throw Error('未找到匹配的单曲，请分开填写歌名和歌手。')
  for(const [i,v] of results.entries()){
   v.display=id?v.title:[title,artist].filter(Boolean).join(' · ')
   if(results.length===1)break
   const b=node('button','版本 '+(i+1)+' · '+label(v));b.className='row';b.dataset.id=v.id;b.onclick=()=>convert(v);$('results').append(b)
  }
  await convert(results[0])
 }catch(e){if(!signal.aborted)error(e)}
}
let queue=Promise.resolve()
$('files').onchange=e=>{
 for(const file of e.target.files){
 const line=node('div',file.name+' · 等待处理');$('jobs').append(line)
 queue=queue.then(async()=>{
 let ctx,w
 try{
 if(file.size>100*1024*1024)throw Error('超过 100 MB')
 line.textContent=file.name+' · 解码中'
 ctx=new AudioContext({sampleRate:44100})
 const pcm=await ctx.decodeAudioData(await file.arrayBuffer())
 const channels=Array.from({length:Math.min(2,pcm.numberOfChannels)},(_,i)=>pcm.getChannelData(i).slice())
 w=new Worker('./encode.js',{type:'module'})
 const blob=await new Promise((resolve,reject)=>{
 w.onerror=()=>reject(Error('编码失败'))
 w.onmessage=({data})=>typeof data==='number'?line.textContent=file.name+' · '+data+'%':resolve(data)
 w.postMessage(channels,channels.map(x=>x.buffer))
 })
 const link=node('a','下载 '+file.name.replace(/\.[^.]+$/,'')+'.mp3')
 link.download=link.textContent.slice(3);link.href=URL.createObjectURL(blob)
 line.replaceChildren(link)
 }catch(err){line.textContent=file.name+' · '+(err.name==='EncodingError'?'浏览器无法解码该格式':err.message)}
 finally{w?.terminate();await ctx?.close().catch(()=>{})}
 })
 }
 e.target.value=''
}

const $=id=>document.getElementById(id),node=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text})
const label=v=>v.title+' · '+v.author+' · '+Math.floor(v.seconds/60)+':'+String(v.seconds%60).padStart(2,'0')+' · '+v.likes.toLocaleString()+' 赞'
function show(v){
 const frame=document.createElement('iframe')
 frame.title=v.title;frame.allowFullscreen=true;frame.src='https://player.bilibili.com/player.html?autoplay=0&bvid='+v.id
 const link=node('a','在 B 站打开 ↗')
 link.target='_blank';link.rel='noopener';link.href='https://www.bilibili.com/video/'+v.id
 $('player').replaceChildren(frame,link)
}
let seq=0
document.querySelector('form').onsubmit=async e=>{
 e.preventDefault()
 const token=++seq,title=$('title').value.trim(),artist=$('artist').value.trim()
 const id=title.match(/(?:^|\/)(BV[0-9A-Za-z]{10})(?:$|[/?#])/)?.[1]
 $('status').textContent='正在匹配…';$('results').replaceChildren();$('player').replaceChildren()
 try{
 if(!id&&/https?:\/\//i.test(title))throw Error('请使用含 BV 号的完整视频链接')
 let data=await fetch('https://bili.lilyco42.top/api/search?'+new URLSearchParams(id?{id}:{title,artist}),{signal:AbortSignal.timeout(11000),credentials:'omit'}).then(r=>r.json()).catch(()=>null)
 if(token!==seq)return
 if(!data?.results?.length){
 const local=await fetch('./catalog.json').then(r=>r.json())
 const {rank}=await import('./match.mjs')
 if(token!==seq)return
 data={cached:true,results:id?local.filter(v=>v.id===id):rank(local.map(v=>({...v,bvid:v.id,duration:v.seconds,like:v.likes})),title,artist,0)}
 if(id&&!data.results.length){
 show({id,title:'B 站原投稿'})
 $('status').textContent='未获取到详情，已按 BV 号打开原投稿'
 return
 }
 if(!data.results.length){
 const link=node('a','在 B 站继续搜索 ↗')
 link.href='https://search.bilibili.com/all?keyword='+encodeURIComponent(title+' '+artist)
 link.target='_blank';link.rel='noopener';$('results').append(link)
 }
 }
 $('status').textContent=id?'原投稿 · 未筛选':data.results.length?'找到 '+data.results.length+' 条候选，点击切换':'没有匹配的单曲，请检查歌名和歌手'
 if(data.cached&&data.results.length)$('status').textContent+=' · 缓存结果'
 for(const v of data.results){
 const b=node('button',label(v));b.className='row';b.onclick=()=>show(v);$('results').append(b)
 }
 if(data.results.length)show(data.results[0])
 }catch(err){if(token===seq)$('status').textContent=err.message||'查询失败'}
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

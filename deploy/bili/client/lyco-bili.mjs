import http from 'node:http'
import {spawn,execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {readFile,writeFile,mkdir,chmod,rename,unlink} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {pipeline} from 'node:stream/promises'
import {once} from 'node:events'
const run=promisify(execFile)
const host='127.0.0.1',port=17643
const origins=new Set(['http://127.0.0.1:17643','https://music.lilyco42.top','https://bili.lilyco42.top'])
const UA='Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const valid=id=>typeof id==='string'&&/^BV[0-9A-Za-z]{10}$/.test(id)
const configDir=join(process.env.XDG_CONFIG_HOME||join(homedir(),'.config'),'lyco-bili')
const configPath=join(configDir,'config.json')
const cookiePath=join(configDir,'cookies.txt')
let token='',tokenVerified=false,tokenUname=null,tokenCheckedAt=0,cookieFileSig=''
let guestCookie='',guestPending=null,busy=false,searching=0
const searches=new Map()
const recent=new Map()

function number(value){
  if(typeof value==='number')return Number.isFinite(value)?value:0
  const text=String(value??'').replace(/,/g,'').trim()
  const match=text.match(/^([\d.]+)\s*(万|亿)?$/)
  if(match)return Math.round(Number(match[1])*(match[2]==='亿'?1e8:match[2]==='万'?1e4:1))
  const n=Number(text.replace(/[^\d.]/g,''))
  return Number.isFinite(n)?Math.round(n):0
}
function duration(value){
  if(typeof value==='number')return Math.max(0,Math.round(value))
  const parts=String(value??'').split(':').map(Number)
  if(parts.length>1&&parts.every(Number.isFinite))return Math.round(parts.reduce((a,b)=>a*60+b,0))
  return Math.max(0,number(value))
}
function normalizeRows(list){
  return (Array.isArray(list)?list:[]).filter(v=>v&&valid(v.bvid)&&!v.is_pay&&!v.is_charge_video).map(v=>{
    const like=number(v.like??v.likes??v.stat?.like??0)
    const play=number(v.play??v.plays??v.stat?.view??v.view??0)
    const seconds=duration(v.duration??v.seconds??0)
    return {bvid:v.bvid,id:v.bvid,title:String(v.title??''),author:String(v.author??v.owner?.name??''),
      duration:seconds,seconds,like,likes:like,play,plays:play}
  })
}
const known=normalizeRows(await readFile(new URL('./public/catalog.json',import.meta.url),'utf8')
  .then(text=>JSON.parse(text).map(v=>({...v,bvid:v.bvid||v.id,like:v.like??v.likes,play:v.play??v.plays})))
  .catch(()=>[]))

function normalizeToken(raw){
  let s=String(raw??'').trim()
  if(!s)return ''
  if(/^cookie\s*:/i.test(s))s=s.replace(/^cookie\s*:/i,'').trim()
  if(s.startsWith('{')||s.startsWith('[')){
    try{
      const parsed=JSON.parse(s)
      const source=Array.isArray(parsed)?parsed:(parsed&&typeof parsed==='object'?(parsed.cookies??parsed):null)
      if(Array.isArray(source)){
        s=source.filter(x=>x&&typeof x==='object'&&typeof x.name==='string'&&x.value!=null&&String(x.value))
          .map(x=>x.name+'='+String(x.value)).join('; ')
      }else if(source&&typeof source==='object'){
        s=Object.entries(source).filter(([k,v])=>/^[\w.-]+$/.test(k)&&v!=null&&String(v))
          .map(([k,v])=>k+'='+String(v)).join('; ')
      }
    }catch{}
  }
  s=s.replace(/[\r\n]+/g,'; ').replace(/;\s*;/g,';').replace(/^;\s*|;\s*$/g,'').trim()
  if(!s)return ''
  if(!s.includes('='))s='SESSDATA='+s
  s=s.slice(0,4096)
  if(!/^[^\s=;]+=[^;]*(?:;\s*[^\s=;]+=[^;]*)*$/.test(s))return ''
  return s
}
function cookiePairs(raw){
  return raw.split(';').map(part=>part.trim()).filter(Boolean).map(part=>{
    const i=part.indexOf('=')
    return i>0?[part.slice(0,i).trim(),part.slice(i+1).trim()]:null
  }).filter(([k,v])=>k&&/^[\w.-]+$/.test(k)&&v)
}
function cookieSig(){
  return token+'\0'+guestCookie
}
async function writeCookieFile(){
  const pairs=[...cookiePairs(guestCookie),...cookiePairs(token)]
  if(!pairs.length){cookieFileSig='';await unlink(cookiePath).catch(()=>{});return}
  const lines=['# Netscape HTTP Cookie File']
  for(const [k,v] of pairs)lines.push(`.bilibili.com\tTRUE\t/\tTRUE\t0\t${k}\t${v}`)
  await mkdir(configDir,{recursive:true,mode:0o700})
  await chmod(configDir,0o700).catch(()=>{})
  const tmp=cookiePath+'.tmp'
  await writeFile(tmp,lines.join('\n')+'\n',{mode:0o600})
  await chmod(tmp,0o600).catch(()=>{})
  await rename(tmp,cookiePath)
  cookieFileSig=cookieSig()
}
async function persistConfig(){
  await mkdir(configDir,{recursive:true,mode:0o700})
  await chmod(configDir,0o700).catch(()=>{})
  const tmp=configPath+'.tmp'
  await writeFile(tmp,JSON.stringify({token,uname:tokenUname,verified:tokenVerified,updatedAt:Date.now()}),{mode:0o600})
  await chmod(tmp,0o600).catch(()=>{})
  await rename(tmp,configPath)
  await writeCookieFile()
}
try{
  const cfg=JSON.parse(await readFile(configPath,'utf8'))
  token=normalizeToken(cfg.token||'')
  tokenUname=typeof cfg.uname==='string'?cfg.uname:null
  tokenVerified=cfg.verified===true
}catch{}
if(process.env.LYCO_BILI_TOKEN)token=normalizeToken(process.env.LYCO_BILI_TOKEN)
if(token)await writeCookieFile().catch(()=>{})

async function curlJson(url,{signal,timeout=14000,referer='https://www.bilibili.com/',origin='',cookies=true}={}){
  if(cookies&&(token||guestCookie)&&cookieFileSig!==cookieSig())await writeCookieFile()
  const args=['-q','-fsS','--max-time',String(timeout),'-H','User-Agent: '+UA,'-H','Referer: '+referer]
  if(origin)args.push('-H','Origin: '+origin)
  if(cookies&&(token||guestCookie))args.push('-b',cookiePath)
  args.push(url)
  const {stdout}=await run('curl',args,{maxBuffer:8000000,signal})
  return JSON.parse(stdout)
}
async function ensureGuestCookie(signal){
  if(guestCookie)return
  if(!guestPending){
    guestPending=(async()=>{
      try{
        const j=await curlJson('https://api.bilibili.com/x/frontend/finger/spi',{signal,timeout:8000,cookies:false})
        const d=j?.data||{}
        if(j?.code===0&&typeof d.b_3==='string'&&d.b_3){
          guestCookie='buvid3='+d.b_3+(typeof d.b_4==='string'&&d.b_4?'; buvid4='+d.b_4:'')
        }
      }catch{}
      finally{guestPending=null}
    })()
  }
  await guestPending
}
async function navStatus(signal,force=false){
  if(!token)return {configured:false,verified:false,uname:null}
  if(!force&&tokenCheckedAt&&Date.now()-tokenCheckedAt<60000){
    return {configured:true,verified:tokenVerified,uname:tokenUname}
  }
  try{
    const j=await curlJson('https://api.bilibili.com/x/web-interface/nav',{signal,timeout:12000})
    const d=j?.data||{}
    if(j?.code===0&&d.isLogin===true){
      tokenVerified=true
      tokenUname=typeof d.uname==='string'?d.uname:null
      tokenCheckedAt=Date.now()
      return {configured:true,verified:true,uname:tokenUname}
    }
    if(j?.code===-101||j?.code===-400){
      tokenVerified=false
      tokenUname=null
      tokenCheckedAt=Date.now()
      return {configured:true,verified:false,uname:null,invalid:true}
    }
    return {configured:true,verified:tokenVerified,uname:tokenUname,warning:'B 站返回异常状态，稍后可重试验证'}
  }catch{
    return {configured:true,verified:tokenVerified,uname:tokenUname,warning:'暂时无法验证 B 站登录状态，凭据已保留'}
  }
}

function remember(cache,key,value,limit){
  cache.delete(key)
  cache.set(key,{value,until:Date.now()+600000})
  if(cache.size>limit)cache.delete(cache.keys().next().value)
}
function cached(cache,key){
  const entry=cache.get(key)
  if(entry?.until>Date.now())return entry.value
  cache.delete(key)
}
async function lookup(body,signal){
  const key=JSON.stringify([body.id,body.keyword])
  const hit=cached(searches,key)
  if(hit)return hit
  if(valid(body.id)){
    const video=known.find(v=>v.bvid===body.id)
    if(video)return [video]
  }
  try{
    const rows=await search(body,signal)
    if(rows.length)remember(searches,key,rows,50)
    return rows
  }catch(e){
    if(signal.aborted)throw e
    const compact=s=>s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
    const words=typeof body.keyword==='string'?body.keyword.trim().split(/\s+/).map(compact).filter(Boolean):[]
    const rows=known.filter(v=>body.id?v.bvid===body.id:words.length&&words.every(word=>compact(v.title+' '+v.author).includes(word)))
    if(!rows.length)throw e
    // Catalog fallback has no live play counts; do not cache it, otherwise a
    // transient Bilibili search failure would hide live rankings for 10 minutes.
    return rows
  }
}
async function search({id,keyword},signal){
  if(id?!valid(id):typeof keyword!=='string'||!keyword.trim()||keyword.length>185)throw Error('输入不正确')
  if(!id)await ensureGuestCookie(signal)
  const url=new URL('https://api.bilibili.com/x/web-interface/'+(id?'view':'search/type'))
  url.search=new URLSearchParams(id?{bvid:id}:{keyword,search_type:'video'}).toString().replaceAll('+','%20')
  const opts=id?{signal,timeout:14000}:{signal,timeout:14000,referer:'https://search.bilibili.com/',origin:'https://search.bilibili.com'}
  let lastErr
  for(let attempt=0;attempt<(id?1:3);attempt++){
    if(signal.aborted)throw Error('请求已取消')
    try{
      const j=await curlJson(url.href,opts)
      if(j?.code===0)return normalizeRows(id?[j.data]:(j.data?.result||[]))
      lastErr=Error('B 站搜索未返回结果')
    }catch(e){
      lastErr=e
      if(signal.aborted)throw e
    }
    if(attempt<2)await new Promise(resolve=>setTimeout(resolve,150*(attempt+1)))
  }
  throw lastErr||Error('B 站搜索未返回结果')
}
const cidCache=new Map()
function rememberCid(id,cid){
  cidCache.set(id,{cid,until:Date.now()+21600000})
  if(cidCache.size>80)cidCache.delete(cidCache.keys().next().value)
}
async function audioSources(id,signal){
  const videoUrl='https://www.bilibili.com/video/'+id+'/'
  const opts={signal,timeout:12000,referer:videoUrl}
  let hit=cidCache.get(id)
  if(!hit||hit.until<Date.now()){
    const p=await curlJson('https://api.bilibili.com/x/player/pagelist?bvid='+encodeURIComponent(id),{...opts,timeout:8000})
    const cid=Number(Array.isArray(p?.data)?p.data[0]?.cid:0)
    if(p?.code!==0||!Number.isSafeInteger(cid)||cid<=0)throw Error('无法读取视频分P')
    rememberCid(id,cid)
    hit={cid}
  }
  const j=await curlJson('https://api.bilibili.com/x/player/playurl?bvid='+encodeURIComponent(id)+'&cid='+hit.cid+'&fnval=16&fourk=1&qn=80',opts)
  if(j?.code!==0)throw Error('B 站未返回播放地址')
  const urls=[]
  const add=url=>{
    if(typeof url!=='string'||!url.startsWith('https://')||url.length>8192||/\s/.test(url))return
    if(!urls.includes(url))urls.push(url)
  }
  const audios=Array.isArray(j.data?.dash?.audio)?j.data.dash.audio.slice():[]
  audios.sort((a,b)=>{
    const am=/^mp4a/i.test(String(a?.codecs||''))?1:0,bm=/^mp4a/i.test(String(b?.codecs||''))?1:0
    return bm-am||number(b?.bandwidth)-number(a?.bandwidth)
  })
  const best=audios[0]
  if(best){
    add(best.baseUrl||best.base_url)
    for(const b of Array.isArray(best.backupUrl)?best.backupUrl:Array.isArray(best.backup_url)?best.backup_url:[])add(b)
  }
  if(!urls.length){
    for(const part of Array.isArray(j.data?.durl)?j.data.durl:[]){
      add(part?.url)
      for(const b of Array.isArray(part?.backup_url)?part.backup_url:[])add(b)
    }
  }
  if(!urls.length)throw Error('未找到可用音轨')
  return {urls:urls.slice(0,3),referer:videoUrl}
}
async function streamOutput(stream,ctrl,res,onFirst){
  const chunks=[],cacheLimit=12*1024*1024
  let total=0,started=false
  for await(const chunk of stream){
    if(!started){started=true;res.setHeader('Content-Type','audio/mpeg');onFirst?.()}
    total+=chunk.length
    if(total<=cacheLimit)chunks.push(chunk)
    else if(chunks.length)chunks.length=0
    if(!res.write(chunk))await once(res,'drain',{signal:ctrl.signal})
  }
  if(!started||!total)throw Error('没有生成音频')
  return {chunks,total}
}
async function extractDirect(id,source,url,signal,res){
  const ctrl=new AbortController()
  const abort=()=>ctrl.abort()
  signal.throwIfAborted()
  signal.addEventListener('abort',abort,{once:true})
  const timer=setTimeout(abort,100000)
  const encoder=spawn('ffmpeg',['-nostdin','-v','error','-user_agent',UA,'-referer',source.referer,'-i',url,'-map','0:a:0','-t','1200','-vn','-map_metadata','-1','-c:a','libmp3lame','-b:a','192k','-ar','44100','-flush_packets','1','-f','mp3','pipe:1'],{signal:ctrl.signal,stdio:['ignore','pipe','pipe']})
  let errText=''
  encoder.stderr.setEncoding('utf8')
  encoder.stderr.on('data',chunk=>{errText=(errText+chunk).slice(-2000)})
  let started=false
  try{
    const [exit]=await Promise.all([
      once(encoder,'close'),
      streamOutput(encoder.stdout,ctrl,res,()=>{started=true})
    ])
    if(exit[0]!==0)throw Error('转码失败'+(errText.trim()?' · '+errText.trim():''))
    res.end()
  }catch(error){
    error.started=started
    error.detail=errText.trim()
    throw error
  }finally{
    clearTimeout(timer)
    signal.removeEventListener('abort',abort)
    abort()
  }
}
async function extractAudio(id,signal,res){
  const ctrl=new AbortController()
  const abort=()=>ctrl.abort()
  signal.throwIfAborted()
  signal.addEventListener('abort',abort,{once:true})
  const timer=setTimeout(abort,100000)
  const options={signal:ctrl.signal,stdio:['ignore','pipe','pipe']}
  if((token||guestCookie)&&cookieFileSig!==cookieSig())await writeCookieFile().catch(()=>{})
  const ytdlpArgs=['--ignore-config','--no-playlist','--no-progress','--no-cache-dir','--max-filesize','100M',
    '--match-filters','duration <= 1200','--retries','1','--socket-timeout','10']
  if(token||guestCookie)ytdlpArgs.push('--cookies',cookiePath)
  ytdlpArgs.push('-f','bestaudio','-o','-','https://www.bilibili.com/video/'+id+'/')
  const source=spawn('yt-dlp',ytdlpArgs,options)
  const encoder=spawn('ffmpeg',['-nostdin','-v','error','-protocol_whitelist','pipe','-i','pipe:0','-map','0:a:0','-t','1200','-vn','-map_metadata','-1','-c:a','libmp3lame','-b:a','192k','-ar','44100','-flush_packets','1','-f','mp3','pipe:1'],{signal:ctrl.signal,stdio:['pipe','pipe','pipe']})
  const tail=(stream)=>{let text='';stream.setEncoding('utf8');stream.on('data',chunk=>{text=(text+chunk).slice(-2000)});return ()=>text.trim()}
  const sourceErr=tail(source.stderr),encoderErr=tail(encoder.stderr)
  let started=false
  try{
    const [a,b]=await Promise.all([
      once(source,'close'),once(encoder,'close'),
      pipeline(source.stdout,async function* limit(input){
        let bytes=0
        for await(const chunk of input){
          bytes+=chunk.length
          if(bytes>104857600)throw Error('文件过大')
          yield chunk
        }
      },encoder.stdin,{signal:ctrl.signal}),
      streamOutput(encoder.stdout,ctrl,res,()=>{started=true}).then(({chunks,total})=>{
        if(chunks.length)remember(recent,id,Buffer.concat(chunks,total),2)
        res.end()
      })
    ])
    if(a[0]!==0||b[0]!==0)throw Error('转码失败'+(sourceErr()?' · '+sourceErr():encoderErr()?' · '+encoderErr():''))
  }catch(error){
    error.started=started
    error.detail=[sourceErr(),encoderErr()].filter(Boolean).join(' | ')
    throw error
  }finally{
    clearTimeout(timer)
    signal.removeEventListener('abort',abort)
    abort()
  }
}
async function mp3(id,signal,res){
  const hit=cached(recent,id)
  if(hit){res.setHeader('Content-Type','audio/mpeg');return res.end(hit)}
  let lastError=null
  let source=null
  try{
    source=await audioSources(id,signal)
  }catch(error){
    if(signal.aborted)throw error
    lastError=error
    console.warn('bili audio source resolve failed',id,String(error?.message||error).slice(0,200))
  }
  if(source){
    for(const url of source.urls){
      if(signal.aborted)throw Error('请求已取消')
      try{
        await extractDirect(id,source,url,signal,res)
        return
      }catch(error){
        if(signal.aborted)throw error
        if(error?.started){res.destroy();return}
        lastError=error
        console.warn('bili direct audio failed',id,String(error?.detail||error?.message||error).slice(0,240))
        if(/\b(?:403|404|410)\b/.test(String(error?.detail||'')))break
      }
    }
  }
  for(let attempt=0;attempt<2;attempt++){
    if(signal.aborted)throw Error('请求已取消')
    try{
      return await extractAudio(id,signal,res)
    }catch(error){
      if(signal.aborted)throw error
      if(error?.started){res.destroy();return}
      lastError=error
      console.warn('bili ytdlp fallback failed',id,attempt+1,String(error?.detail||error?.message||error).slice(0,240))
      if(attempt>=1)break
      if(/\b(?:412|403)\b/.test(String(error?.detail||'')))guestCookie=''
      await ensureGuestCookie(signal).catch(()=>{})
      await new Promise(resolve=>setTimeout(resolve,300))
    }
  }
  throw lastError||Error('没有可用音轨')
}
const server=http.createServer(async(req,res)=>{
  const origin=req.headers.origin
  if(req.headers.host!==host+':'+port){res.writeHead(403).end();return}
  if(req.method==='GET'){
    const files=new Map([['/','index.html'],...['direct.js','stream.mjs','match.mjs','lame.js','encode.js','LICENSE-lame.txt'].map(f=>['/'+f,f])])
    const file=files.get(req.url.split('?')[0])
    if(!file){res.writeHead(404).end();return}
    try{
      const data=await readFile(new URL('./public/'+file,import.meta.url))
      res.writeHead(200,{'Content-Type':file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.txt')?'text/plain':'text/javascript','Cache-Control':'no-store','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'self'; style-src 'unsafe-inline'; media-src blob:; frame-ancestors 'none'"}).end(data)
    }catch{res.writeHead(404).end()}
    return
  }
  if(!origins.has(origin)){res.writeHead(403).end();return}
  res.setHeader('Access-Control-Allow-Origin',origin)
  res.setHeader('Access-Control-Allow-Methods','POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers','Content-Type')
  res.setHeader('Access-Control-Allow-Private-Network','true')
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Vary','Origin')
  if(req.method==='OPTIONS'){res.writeHead(204).end();return}
  const json=(code,data)=>res.writeHead(code,{'Content-Type':'application/json'}).end(JSON.stringify(data))
  if(req.method!=='POST'||!req.headers['content-type']?.startsWith('application/json')||!(Number(req.headers['content-length'])<=16384))return json(400,{error:'无效请求'})
  const ctrl=new AbortController()
  res.on('close',()=>{if(!res.writableEnded)ctrl.abort()})
  try{
    let str=''
    req.setEncoding('utf8')
    for await(const part of req)str+=part
    const body=str.trim()?JSON.parse(str):{}
    if(req.url==='/status'){
      return json(200,{ok:true,service:'lyco-bili',busy,token:await navStatus(ctrl.signal),cache:{recent:recent.size,searches:searches.size}})
    }
    if(req.url==='/token'){
      if(body.token===undefined||body.token===null||String(body.token).trim()===''){
        token='';tokenVerified=false;tokenUname=null;tokenCheckedAt=0
        await persistConfig()
        return json(200,{ok:true,token:{configured:false,verified:false,uname:null}})
      }
      const next=normalizeToken(body.token)
      if(!next)return json(400,{ok:false,error:'B 站凭据格式无效，请粘贴 Cookie 请求头或 SESSDATA 值'})
      const prev={token,tokenVerified,tokenUname,tokenCheckedAt}
      token=next;tokenVerified=false;tokenUname=null;tokenCheckedAt=0
      await writeCookieFile()
      const info=await navStatus(ctrl.signal,true)
      if(info.invalid){
        ;({token,tokenVerified,tokenUname,tokenCheckedAt}=prev)
        await writeCookieFile().catch(()=>{})
        return json(400,{ok:false,error:'B 站凭据无效或已过期，请重新登录后复制 Cookie'})
      }
      if(info.verified){tokenVerified=true;tokenUname=info.uname}
      await persistConfig()
      return json(200,{ok:true,token:{configured:true,verified:tokenVerified,uname:tokenUname,...(info.warning?{warning:info.warning}:{})},...(info.warning?{warning:info.warning}:{})})
    }
    if(req.url==='/search'){
      if(searching>=3)return json(429,{error:'请稍后再搜索'})
      searching++
      try{return json(200,{rows:await lookup(body,ctrl.signal)})}finally{searching--}
    }
    if(req.method!=='POST'||req.url!=='/mp3'||!valid(body.id)||body.authorized!==true)return json(400,{error:'需要有效 BV 号及使用授权'})
    if(busy)return json(409,{error:'本机正在转码，请稍后再试'})
    busy=true
    try{
      await mp3(body.id,ctrl.signal,res)
    }finally{busy=false}
  }catch{
    if(res.headersSent)res.destroy()
    else if(!res.destroyed)json(502,{error:req.url==='/search'?'未找到匹配歌曲，请稍后重试或粘贴链接':req.url==='/token'?'保存失败，请稍后重试':'没有可用的公开音轨，或超过 20 分钟、100 MB 限制'})
  }
})
server.requestTimeout=15000
server.listen(port,host,()=>console.log('Lyco Bili listening on loopback',port))

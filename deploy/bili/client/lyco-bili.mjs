import http from 'node:http'
import {spawn,execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {readFile} from 'node:fs/promises'
import {pipeline} from 'node:stream/promises'
import {once} from 'node:events'
const run=promisify(execFile)
const host='127.0.0.1',port=17643
const origins=new Set(['http://127.0.0.1:17643','https://music.lilyco42.top','https://bili.lilyco42.top'])
const valid=id=>typeof id==='string'&&/^BV[0-9A-Za-z]{10}$/.test(id)
let busy=false,searching=0
const searches=new Map()
const recent=new Map()
const known=JSON.parse(await readFile(new URL('./public/catalog.json',import.meta.url),'utf8'))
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
    const video=known.find(v=>v.id===body.id)
    if(video)return [{...video,bvid:video.id,duration:video.seconds,like:video.likes}]
  }
  try{
    const rows=await search(body,signal)
    if(rows.length)remember(searches,key,rows,50)
    return rows
  }catch(e){
    if(signal.aborted)throw e
    const compact=s=>s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
    const words=typeof body.keyword==='string'?body.keyword.trim().split(/\s+/).map(compact).filter(Boolean):[]
    const rows=known.filter(v=>body.id?v.id===body.id:words.length&&words.every(word=>compact(v.title+' '+v.author).includes(word)))
    if(!rows.length)throw e
    const fallback=rows.map(v=>({...v,bvid:v.id,duration:v.seconds,like:v.likes}))
    remember(searches,key,fallback,50)
    return fallback
  }
}
async function search({id,keyword},signal){
  if(id?!valid(id):typeof keyword!=='string'||!keyword.trim()||keyword.length>185)throw Error('输入不正确')
  const url=new URL('https://api.bilibili.com/x/web-interface/'+(id?'view':'search/type'))
  url.search=new URLSearchParams(id?{bvid:id}:{keyword,search_type:'video'}).toString().replaceAll('+','%20')
  const {stdout}=await run('curl',['-q','-fsS','--max-time','14',url.href],{maxBuffer:4000000,signal})
  const j=JSON.parse(stdout)
  if(j.code!==0)throw Error('B 站搜索未返回结果')
  return (id?[j.data]:j.data.result).filter(v=>valid(v.bvid)&&!v.is_pay&&!v.is_charge_video).map(v=>({
    bvid:v.bvid,title:v.title,author:v.author||v.owner?.name,duration:v.duration,like:v.like??v.stat?.like??0
  }))
}
async function mp3(id,signal,res){
  const hit=cached(recent,id)
  res.setHeader('Content-Type','audio/mpeg')
  if(hit)return res.end(hit)
  const ctrl=new AbortController()
  const abort=()=>ctrl.abort()
  signal.throwIfAborted()
  signal.addEventListener('abort',abort,{once:true})
  const timer=setTimeout(abort,100000)
  const options={signal:ctrl.signal,stdio:['pipe','pipe','ignore']}
  const source=spawn('yt-dlp',['--ignore-config','--no-playlist','--no-progress','--no-cache-dir','--max-filesize','100M','--match-filters','duration <= 1200','--retries','1','--socket-timeout','10','-f','bestaudio','-o','-','https://www.bilibili.com/video/'+id+'/'],options)
  const encoder=spawn('ffmpeg',['-nostdin','-v','error','-protocol_whitelist','pipe','-i','pipe:0','-map','0:a:0','-t','1200','-vn','-map_metadata','-1','-c:a','libmp3lame','-b:a','192k','-ar','44100','-flush_packets','1','-f','mp3','pipe:1'],options)
  // Bound retained memory independently of the 20-minute stream limit.
  const chunks=[]
  const cacheLimit=12*1024*1024
  let total=0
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
      (async()=>{
        for await(const chunk of encoder.stdout){
          total+=chunk.length
          if(total<=cacheLimit)chunks.push(chunk)
          else if(chunks.length)chunks.length=0
          if(!res.write(chunk))await once(res,'drain',{signal:ctrl.signal})
        }
      })()
    ])
    if(a[0]!==0||b[0]!==0||!total)throw Error('转码失败')
    if(chunks.length)remember(recent,id,Buffer.concat(chunks,total),2)
    res.end()
  }finally{
    clearTimeout(timer)
    signal.removeEventListener('abort',abort)
    abort()
  }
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
  if(req.method!=='POST'||req.headers['content-type']!=='application/json'||!(Number(req.headers['content-length'])<=4096))return json(400,{error:'无效请求'})
  const ctrl=new AbortController()
  res.on('close',()=>{if(!res.writableEnded)ctrl.abort()})
  try{
    let str=''
    req.setEncoding('utf8')
    for await(const part of req)str+=part
    const body=JSON.parse(str)
    if(req.url==='/search'){
      if(searching>=3)return json(429,{error:'请稍后再搜索'})
      searching++
      try{return json(200,{rows:await lookup(body,ctrl.signal)})}finally{searching--}
    }
    if(req.url!=='/mp3'||!valid(body.id)||body.authorized!==true)return json(400,{error:'需要有效 BV 号及使用授权'})
    if(busy)return json(409,{error:'本机正在转码，请稍后再试'})
    busy=true
    try{
      await mp3(body.id,ctrl.signal,res)
    }finally{busy=false}
  }catch{
    if(res.headersSent)res.destroy()
    else if(!res.destroyed)json(502,{error:req.url==='/search'?'未找到匹配歌曲，请稍后重试或粘贴链接':'没有可用的公开音轨，或超过 20 分钟、100 MB 限制'})
  }
})
server.requestTimeout=15000
server.listen(port,host,()=>console.log('Lyco Bili listening on loopback',port))

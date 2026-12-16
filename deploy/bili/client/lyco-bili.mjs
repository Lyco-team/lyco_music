import http from 'node:http'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp,rm,readFile,stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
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
    return rows.map(v=>({...v,bvid:v.id,duration:v.seconds,like:v.likes}))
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
async function mp3(id,signal){
  const hit=cached(recent,id)
  if(hit)return hit
  const cwd=await mkdtemp(join(tmpdir(),'lyco-bili-'))
  try{
    await run('yt-dlp',['--ignore-config','--no-playlist','--no-progress','--no-cache-dir','--no-part','--max-filesize','100M','--match-filters','duration <= 1200','--retries','1','--socket-timeout','15','-f','bestaudio','-o','track.m4a','https://www.bilibili.com/video/'+id+'/'],{cwd,signal,timeout:100000})
    const {size}=await stat(join(cwd,'track.m4a'))
    if(!size||size>104857600)throw Error('无音频或文件过大')
    await run('ffmpeg',['-nostdin','-v','error','-protocol_whitelist','file','-i','track.m4a','-map','0:a:0','-t','1200','-vn','-map_metadata','-1','-c:a','libmp3lame','-b:a','192k','-ar','44100','result.mp3'],{cwd,signal,timeout:70000})
    const data=await readFile(join(cwd,'result.mp3'))
    remember(recent,id,data,2)
    return data
  }finally{await rm(cwd,{recursive:true,force:true})}
}
const server=http.createServer(async(req,res)=>{
  const origin=req.headers.origin
  if(req.headers.host!==host+':'+port){res.writeHead(403).end();return}
  if(req.method==='GET'){
    const files=new Map([['/','index.html'],...['direct.js','match.mjs','lame.js','encode.js','LICENSE-lame.txt'].map(f=>['/'+f,f])])
    const file=files.get(req.url)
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
      const data=await mp3(body.id,ctrl.signal)
      res.writeHead(200,{'Content-Type':'audio/mpeg','Content-Length':data.length}).end(data)
    }finally{busy=false}
  }catch{
    if(!res.destroyed)json(502,{error:req.url==='/search'?'未找到匹配歌曲，请稍后重试或粘贴链接':'没有可用的公开音轨，或超过 20 分钟、100 MB 限制'})
  }
})
server.requestTimeout=15000
server.listen(port,host,()=>console.log('Lyco Bili listening on loopback',port))

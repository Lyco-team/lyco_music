import catalog from './public/catalog.json'
import {valid,video,rank} from './public/match.mjs'
export default {async fetch(req,env,ctx){
 const u=new URL(req.url),p=u.searchParams
 const headers={'Access-Control-Allow-Origin':'https://music.lilyco42.top','Cache-Control':'no-store'}
 const send=(data,status=200)=>Response.json(data,{status,headers})
 if(req.method!=='GET')return send({},405)
 const title=(p.get('title')||'').trim(),artist=(p.get('artist')||'').trim(),seconds=Number(p.get('seconds')||0),id=p.get('id')
 if(u.pathname!='/api/search'||(id?!valid(id):(!title||title.length>100||artist.length>80||!(seconds>=0&&seconds<=86400))))return send({error:'请检查歌曲名或 BV 号'},400)
 const fallback=()=>{
 const rows=catalog.map(v=>({...v,bvid:v.id,duration:v.seconds,like:v.likes}))
 const results=id?catalog.filter(v=>v.id===id):rank(rows,title,artist,seconds)
 return results.length?send({results,cached:true}):send({error:'B 站暂未返回结果，请打开站内搜索'},502)
 }
 const key=new Request(u.origin+'/cache?'+new URLSearchParams(id?{id}:{title,artist,seconds}))
 const cached=await caches.default.match(key)
 if(cached)return cached
 const url=new URL('https://api.bilibili.com/x/web-interface/'+(id?'view':'search/type'))
 url.search=new URLSearchParams(id?{bvid:id}:{keyword:[title,artist].filter(Boolean).join(' '),search_type:'video'})
 try{
 const r=await fetch(url,{headers:{Referer:'https://www.bilibili.com/'},signal:AbortSignal.timeout(8500)})
 if(!r.ok)return fallback()
 const j=await r.json()
 if(j.code!==0)return fallback()
 const results=id?[video(j.data)]:rank(j.data.result,title,artist,seconds)
 headers['Cache-Control']='public, max-age=600'
 const out=send({results})
 ctx.waitUntil(caches.default.put(key,out.clone()))
 return out
 }catch{return fallback()}
}}

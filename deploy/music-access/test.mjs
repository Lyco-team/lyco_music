import {DatabaseSync} from 'node:sqlite'
import assert from 'node:assert/strict'
import {usage,authorize,accessRequest} from './access.mjs'
const db=new DatabaseSync(':memory:')
const sql={exec(q,...args){const s=db.prepare(q); if(q.startsWith('SELECT'))return {toArray:()=>s.all(...args)};s.run(...args)}}
const t=Date.parse('2026-12-14T15:59:59Z')
const take=(action,id,commit=true,now=t)=>usage(sql,{action,key:'wy:'+id,commit},now)
for(const kind of ['play','download','lyrics']){
 assert.equal((await take(kind,0,false).json()).remaining[kind],10)
 for(let i=1;i<=10;i++)assert.equal((await take(kind,i).json()).remaining[kind],10-i)
 assert.equal(take(kind,11).status,429)
 assert.equal(take(kind,3).status,200)
}
assert.equal((await take('play',11,true,t+1000).json()).remaining.play,9)
assert.equal((await authorize(null)).status,401)
const user={fetch:(_,opt)=>usage(sql,JSON.parse(opt.body),t+1000)}
assert.equal((await (await authorize('member',user,async()=>({active:true}),'play','wy:42',true)).json()).vip,true)
const fake=new Request('https://music.lilyco42.top/api/music/access',{method:'POST',headers:{origin:'https://music.lilyco42.top','content-type':'application/json'},body:JSON.stringify({vip:true,subject:'member',action:'play',key:'wy:1',commit:true})})
const result=await accessRequest(fake,(...args)=>authorize('ordinary',user,async()=>({active:false}),...args))
assert.equal((await result.json()).vip,false)
console.log('Passed independent quotas, duplicate songs, midnight rollover, guest, VIP and forged entitlement tests')

import {execFileSync} from 'node:child_process'
import {writeFileSync} from 'node:fs'
import {rank,video} from './public/match.mjs'
const api=(path,params)=>{
 const url='https://api.bilibili.com/x/web-interface/'+path+'?'+new URLSearchParams(params)
 const data=JSON.parse(execFileSync('curl',['-fsS','--max-time','12','-H','Referer: https://www.bilibili.com/',url],{maxBuffer:4000000}))
 if(data.code!==0)throw Error('B 站接口错误 '+data.code)
 return data.data
}
const items=new Map()
for(const [title,artist,seconds] of [['Cry For Me','Michita',302],['雨爱','杨丞琳',261],['心碎先生','冰心',0],["can't say",'Jux',0]]){
 const list=rank(api('search/type',{keyword:title+' '+artist,search_type:'video'}).result,title,artist,seconds)
 console.log(title,list.length)
 for(const v of list)items.set(v.id,v)
}
for(const bvid of ['BV11ge862EwQ','BV1EP9qY5EcX'])items.set(bvid,video(api('view',{bvid})))
writeFileSync('public/catalog.json',JSON.stringify([...items.values()],null,2)+'\n')

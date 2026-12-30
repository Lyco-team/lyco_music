import {rank} from './public/match.mjs'
import assert from 'node:assert/strict'
const song={bvid:'BV1EP9qY5EcX',title:'Michita《Cry For Me (feat. Ami)》',duration:'5:2',like:95344}
const bad=['单曲循环','1小时','翻唱','伴奏','循环播放','loop','DJ','remix','现场'].map(x=>({...song,title:song.title+' '+x,like:999999}))
const rows=[...bad,{...song,duration:'0:30'},{...song,duration:'10:04'},{...song,title:'Twice Cry For Me'},{...song,like:100},song]
assert.deepEqual(rank(rows,'Cry For Me','Michita',302).map(x=>x.likes),[95344,100])
assert.equal(rank([{...song,title:'《雨爱》',duration:30}],'雨爱','',265).length,0)
const lowLikes={...song,bvid:'BV1aaaaaaaaa',like:10,play:'600万'}
const highLikes={...song,bvid:'BV1bbbbbbbbb',like:99999,play:'1万'}
assert.deepEqual(rank([highLikes,lowLikes],'Cry For Me','Michita',302).map(x=>x.plays),[6000000,10000])
assert.deepEqual(rank([highLikes,lowLikes],'Cry For Me','Michita',302).map(x=>x.likes),[10,99999])

// The first frame must reach the media buffer before the HTTP body ends.
const {openMp3Stream}=await import('./public/stream.mjs')
const abort=new AbortController()
let input
const response=new Response(new ReadableStream({start(c){input=c}}),{headers:{'content-type':'audio/mpeg'}})
assert.equal(openMp3Stream(response,302,abort.signal),null)
assert.equal(response.bodyUsed,false)
const frames=[]
class BufferStub extends EventTarget{
  appendBuffer(data){
    frames.push(...data)
    queueMicrotask(()=>this.dispatchEvent(new Event('updateend')))
  }
}
globalThis.MediaSource=class extends EventTarget{
  static isTypeSupported(type){return type==='audio/mpeg'}
  readyState='open'
  addSourceBuffer(){return new BufferStub()}
  endOfStream(reason){this.readyState=reason||'ended'}
}
try{
  const stream=openMp3Stream(response,302,abort.signal)
  stream.dispatchEvent(new Event('sourceopen'))
  input.enqueue(Uint8Array.of(1,2))
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(frames,[1,2])
  assert.equal(stream.readyState,'open')
  assert.equal(stream.duration,302)
  input.enqueue(Uint8Array.of(3))
  input.close()
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(frames,[1,2,3])
  assert.equal(stream.readyState,'ended')
}finally{delete globalThis.MediaSource}

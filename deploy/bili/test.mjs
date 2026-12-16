import {rank} from './public/match.mjs'
import assert from 'node:assert/strict'
const song={bvid:'BV1EP9qY5EcX',title:'Michita《Cry For Me (feat. Ami)》',duration:'5:2',like:95344}
const bad=['单曲循环','1小时','翻唱','伴奏','循环播放','loop','DJ','remix','现场'].map(x=>({...song,title:song.title+' '+x,like:999999}))
const rows=[...bad,{...song,duration:'0:30'},{...song,duration:'10:04'},{...song,title:'Twice Cry For Me'},{...song,like:100},song]
assert.deepEqual(rank(rows,'Cry For Me','Michita',302).map(x=>x.likes),[95344,100])
assert.equal(rank([{...song,title:'《雨爱》',duration:30}],'雨爱','',265).length,0)

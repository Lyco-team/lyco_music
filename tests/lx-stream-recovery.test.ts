import { expect, it } from 'vitest'
import { SourcePool } from '../packages/core/src/sources/lxscript/pool'
import { toMusicInfo } from '../packages/core/src/sources/lxscript/adapt'
import { setPlatform, type MusicItem } from '@lxmn/core'
import { desktopPlatform } from '@lxmn/platform-desktop'

it('skips stalled and placeholder LX streams for the original Kuwo recording', async () => {
  setPlatform(desktopPlatform)
  const pool = new SourcePool()
  const item = {id:'MUSIC_396482335', source:'kw',name:'Cry For Me (feat. Ami)',singer:'Michita'} as MusicItem
  const info = toMusicInfo(item)
  expect(info.rid).toBe('396482335')
  expect(info.musicrid).toBe('MUSIC_396482335')
  pool.sync(['new Promise(()=>{})',"'https://test.invalid/588957081.mp3?x=1'","'https://test.invalid/004Gmy54cGDqK.mp3'","'https://test.invalid/song.mp3'"].map((value,order)=>({
    id:String(order),name:String(order),order,enabled:true,code:`
      const {on, send, EVENT_NAMES} = globalThis.lx
      on(EVENT_NAMES.request, () => ${value})
      send(EVENT_NAMES.inited,{status:true,sources:{kw:{type:'music',actions:['musicUrl'],qualitys:['128k']}}})
    `
  })))
  expect((await pool.getMusicUrl('kw', info,'128k',{timeoutMs:100})).by).toBe('3')
})

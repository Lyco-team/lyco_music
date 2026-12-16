import { afterEach, expect, it, vi } from 'vitest'
import { registerSource, resetSources, type MusicSource, type MusicItem } from '@lxmn/core'
import { resolveWithFallback } from '../apps/desktop/src/lib/fallback'
const pool = vi.hoisted(() => ({list:vi.fn(),getMusicUrl:vi.fn()}))
vi.mock('../apps/desktop/src/lib/source-pool',()=>({sourcePool:pool}))
vi.mock('../apps/desktop/src/lib/subscription',()=>({subscription:{status:async()=>({state:'none'})}}))
const track = {id:'11',source:'wy',name:'One',singer:'First',interval:'03:00',meta:{}} as MusicItem
function preview() {
  registerSource('wy',{ id:'wy', getMusicUrl:async()=>({url:'https://test.invalid/clip',isPreview:true}) } as unknown as MusicSource)
}
afterEach(()=>{resetSources(); vi.resetAllMocks()})
it('keeps preview-only results out of member playback',async()=>{
  preview()
  pool.list.mockReturnValue([])
  await expect(resolveWithFallback(track,'128k',{fullOnly:true})).rejects.toThrow(/完整/)
  expect((await resolveWithFallback(track,'128k')).info.isPreview).toBe(true)
})
it('uses an enabled LX provider before giving up on a member track',async()=>{
  preview()
  pool.list.mockReturnValue([{enabled:true}])
  pool.getMusicUrl.mockResolvedValue({url:'https://test.invalid/full'})
  const result=await resolveWithFallback(track,'128k',{fullOnly:true})
  expect(result.info.url).toBe('https://test.invalid/full')
  expect(pool.getMusicUrl).toHaveBeenCalledOnce()
})
it('uses the complete single for a restricted album, rejecting covers, wrong lengths and clips', async()=>{
  const item={...track, songmid:11}
  const getMusicUrl=vi.fn(async (song:typeof item)=>{
    if (song.songmid===11) throw new Error('VIP')
    return {url:'https://test.invalid/'+song.songmid,isPreview:song.songmid===14}
  })
  registerSource('wy',{id:'wy',getMusicUrl,musicSearch:async()=>({list:[
    item,{...item,songmid:12,singer:'Other'},{...item,songmid:13,interval:'01:00'},
    {...item,songmid:14},{...item,songmid:15,albumName:'Single'},
  ]})} as unknown as MusicSource)
  pool.list.mockReturnValue([])
  const result=await resolveWithFallback(item,'320k',{fullOnly:true})
  expect(result.item.songmid).toBe(15)
  expect(result.switched).toBe(true)
  expect(getMusicUrl.mock.calls.map(([song])=>song.songmid)).toEqual([11,14,15])
  expect(item.songmid).toBe(11)
})
it('chooses the lossless edition when MP3 resolves first',async()=>{
  const item={...track,songmid:11}
  registerSource('wy',{id:'wy',musicSearch:async()=>({list:[{...item,songmid:12},{...item,songmid:13}]}),
    getMusicUrl:async (song:typeof item)=>{
      if(song.songmid===11) throw new Error('VIP')
      if(song.songmid===13) await new Promise(resolve=>setTimeout(resolve,10))
      return {url:'https://test.invalid/'+song.songmid,quality:song.songmid===13?'flac':'128k'}
    }} as unknown as MusicSource)
  pool.list.mockReturnValue([])
  expect((await resolveWithFallback(item,'flac',{fullOnly:true})).item.songmid).toBe(13)
})

it('tries enabled LX scripts on the requested platform after a native network failure', async () => {
  registerSource('wy', { id:'wy', getMusicUrl:async()=>{ throw new Error('Failed to fetch') } } as unknown as MusicSource)
  pool.list.mockReturnValue([{enabled:true}])
  pool.getMusicUrl.mockResolvedValue({url:'https://test.invalid/song.mp3'})
  const result = await resolveWithFallback(track,'128k',{allowCrossSource:false})
  expect(result.info.url).toBe('https://test.invalid/song.mp3')
})

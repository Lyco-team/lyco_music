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

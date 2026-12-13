import { expect, it, vi, afterEach } from 'vitest'
import { catalog } from '../deploy/lx-catalog/worker'
import seed from '../deploy/lx-catalog/seed.json'

const url = 'https://music.lilyco42.top/api/lx-catalog/pdone'
afterEach(() => vi.unstubAllGlobals())
it('serves only metadata and revalidates the cached snapshot', async () => {
  const upstream = vi.fn(async url => {
    if (url.includes('/git/trees/')) return Response.json({tree:seed.items.map(i=>({path:i.path,type:'blob',sha:i.blobSha}))})
    if (url.endsWith('health-state.json')) return Response.json({sources:{[seed.items[0].slug]:'可用'}})
    if (url.endsWith('CreateLatest.py')) return new Response('VERSIONS = '+JSON.stringify(Object.fromEntries(seed.items.map(i=>[i.slug,i.version]))))
    throw Error('unexpected script fetch')
  })
  vi.stubGlobal('fetch',upstream)
  const store = new Map()
  const cache = {match:key=>store.get(key),put:async (key,res)=>store.set(key,res)}
  const res = await catalog(new Request(url),cache)
  const body = await res.json()
  expect(body.stale).toBeUndefined()
  expect(body.items.length).toBe(seed.items.length)
  expect(body.items[0].upstreamHealth).toBe('healthy')
  expect(body.items.every(i=> !i.code && !i.description)).toBe(true)
  const next = await catalog(new Request(url,{headers:{'If-None-Match':res.headers.get('etag')}}),cache)
  expect(next.status).toBe(304)
  expect(upstream).toHaveBeenCalledTimes(3)
})
it('rejects writes and marks offline seed responses stale',async()=>{
  vi.stubGlobal('fetch',async()=>{throw Error('offline')})
  const cache={match:()=>undefined}
  expect((await catalog(new Request(url,{method:'POST'}),cache)).status).toBe(405)
  const result=await catalog(new Request(url),cache)
  expect((await result.json()).stale).toBe(true)
})

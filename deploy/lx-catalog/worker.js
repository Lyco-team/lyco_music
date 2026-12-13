import seed from './seed.json'
import { createEmptyRepoSnapshot, fetchPdoneRemoteCatalog, reconcileCatalogSnapshot } from '../../packages/core/src/sources/lxscript/repo-sync'

const snapshot = reconcileCatalogSnapshot(createEmptyRepoSnapshot(), seed, 0).snapshot
const raw = 'https://raw.githubusercontent.com/pdone/lx-music-source/'
const tree = 'https://api.github.com/repos/pdone/lx-music-source/git/trees/main?recursive=1'

// All upstream URLs are internal constants or single, validated repository slugs.
async function request({url}) {
  if (url !== tree && !(url.startsWith(raw) &&
    /^(health-status\/health-state\.json|main\/(CreateLatest\.py|[a-zA-Z0-9_-]+\/latest\.js))$/.test(url.slice(raw.length)))) {
    throw Error('Unexpected upstream')
  }
  const res = await fetch(url, {
    headers: {'User-Agent':'LycoMusic-Catalog/1.0'},
    redirect:'error', signal:AbortSignal.timeout(5500),
    cf:{cacheEverything:true,cacheTtlByStatus:{'200-299':1800,'400-599':0}},
  })
  if (!res.ok || Number(res.headers.get('content-length')) > 2000000) throw Error('Upstream unavailable')
  const body = await res.text()
  if (!body || body.length > 2000000) throw Error('Invalid upstream size')
  return {body, statusCode:200, headers:{}}
}

export async function catalog(req, cache = caches.default) {
  if (req.method !== 'GET') return new Response(null,{status:405,headers:{Allow:'GET'}})
  const key = new URL('/api/lx-catalog/pdone',req.url).href
  let res = await cache.match(key)
  if (!res) {
    try {
      const batch = await fetchPdoneRemoteCatalog({prev:snapshot,http:{request}})
      if (!batch.items.length || batch.items.length>100) throw Error('Invalid catalog')
      for (const item of batch.items) {
        item.author = ''
        item.description = ''
      }
      const body = JSON.stringify({...batch,ok:true})
      const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(body))
      const etag = '"'+Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('')+'"'
      res = new Response(body,{headers:{'Content-Type':'application/json; charset=utf-8',
        'Cache-Control':'public, max-age=0, s-maxage=1800, must-revalidate',ETag:etag}})
      await cache.put(key,res.clone()).catch(()=>{})
    } catch {
      return Response.json({...seed,ok:true,stale:true},{headers:{'Cache-Control':'no-store'}})
    }
  }
  const tag = res.headers.get('etag')
  if (tag && req.headers.get('if-none-match')===tag) return new Response(null,{status:304,headers:{etag:tag}})
  return res
}

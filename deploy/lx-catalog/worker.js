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
  const candidates = [url]
  if (url.startsWith(raw)) {
    const [branch,...path] = url.slice(raw.length).split('/')
    candidates.push('https://cdn.jsdelivr.net/gh/pdone/lx-music-source@'+branch+'/'+path.join('/'))
  }
  let failure = 'fetch'
  for (const target of candidates) {
    const controller = new AbortController()
    const timeout = setTimeout(()=>controller.abort(),3100)
    try {
      const res = await fetch(target, {
        headers: {'User-Agent':'LycoMusic-Catalog/1.0'},
        redirect:'manual', signal:controller.signal,
      })
      if (!res.ok) { failure='http-'+res.status; continue }
      if (Number(res.headers.get('content-length')) > 2000000) throw Error('size')
      const body = await res.text()
      if (!body || body.length > 2000000) throw Error('size')
      return {body, statusCode:200, headers:{}}
    } catch { failure = 'network' }
    finally { clearTimeout(timeout) }
  }
  throw Error(failure)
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
    } catch (err) {
      const reason = /^(network|http-[0-9]{3})$/.test(err.message) ? err.message : 'invalid'
      return Response.json({...seed,ok:true,stale:true,reason},{headers:{'Cache-Control':'no-store'}})
    }
  }
  const tag = res.headers.get('etag')
  if (tag && req.headers.get('if-none-match')===tag) return new Response(null,{status:304,headers:{etag:tag}})
  return res
}

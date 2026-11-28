/**
 * 推荐 HTTP 服务 —— 可以单独跑，也可以挂到自建同步服务器后面。
 *
 * 端点：
 *   GET  /api/recommend/health              → { ok, users, documents }
 *   GET  /api/recommend/daily?user=X&limit=20  → 每日推荐（CF + 兜底 + 打散）
 *   GET  /api/recommend/similar?seed=wy:1&user=X&limit=12 → 相似歌曲连播
 *   POST /api/recommend/refresh             → body 为 SyncDocument[]，全量替换数据源
 *
 * 数据源来自同步服务器的 sync_documents；refresh 由上游在文档变更时调用，
 * 或直接用 --docs 指向同步服务器的 JSON 文件（自建模式）。
 */
import http from 'node:http'
import fs from 'node:fs'
import { RecommendService } from '@lxmn/recommender'

const MAX_BODY_BYTES = 16 * 1024 * 1024

function json(res, code, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

/**
 * @param {{ port?: number, docsFile?: string, docs?: any[], token?: string, service?: RecommendService }} opts
 */
export async function start(opts = {}) {
  const svc = opts.service ?? new RecommendService()
  if (opts.docs) svc.setDocuments(opts.docs)
  if (opts.docsFile) {
    try {
      svc.setDocuments(JSON.parse(fs.readFileSync(opts.docsFile, 'utf8')))
    } catch (e) {
      console.warn('[recommend] 读取 docs 文件失败：', e instanceof Error ? e.message : String(e))
    }
  }
  const token = String(opts.token ?? '').trim()
  const wanted = Number(opts.port)
  const port = Number.isFinite(wanted) && wanted >= 0 && wanted <= 65535 ? wanted : 23332

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    const route = url.pathname.replace(/\/+$/, '')
    if (req.method === 'OPTIONS') return json(res, 204, {})

    if (token && route !== '/api/recommend/health') {
      const given = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
      if (given !== token) return json(res, 401, { ok: false, error: 'unauthorized' })
    }

    if (route === '/api/recommend/health') {
      return json(res, 200, { ok: true, ...svc.stats() })
    }

    if (route === '/api/recommend/refresh') {
      if (req.method !== 'POST') return json(res, 405, { ok: false })
      let size = 0
      const chunks = []
      req.on('data', c => {
        size += c.length
        if (size > MAX_BODY_BYTES) { json(res, 413, { ok: false }); req.destroy() }
        else chunks.push(c)
      })
      req.on('end', () => {
        if (size > MAX_BODY_BYTES) return
        try {
          const docs = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          if (!Array.isArray(docs)) throw new Error('expected array')
          svc.setDocuments(docs)
          json(res, 200, { ok: true, ...svc.stats() })
        } catch (e) {
          json(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) })
        }
      })
      return
    }

    if (route === '/api/recommend/daily') {
      const user = String(url.searchParams.get('user') || '').trim()
      if (!user) return json(res, 400, { ok: false, error: 'user required' })
      const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '20', 10) || 20, 1), 100)
      return json(res, 200, { ok: true, user, items: svc.recommend(user, limit) })
    }

    if (route === '/api/recommend/similar') {
      const seed = String(url.searchParams.get('seed') || '').trim()
      const user = String(url.searchParams.get('user') || '').trim()
      if (!seed) return json(res, 400, { ok: false, error: 'seed required' })
      const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '12', 10) || 12, 1), 100)
      return json(res, 200, { ok: true, seed, items: svc.similar(seed, user, limit) })
    }

    json(res, 404, { ok: false, error: 'not found' })
  })

  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve))
  const actualPort = server.address().port
  return {
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    service: svc,
    stop: () => new Promise(resolve => server.close(() => resolve())),
  }
}

// 直接运行时从命令行启动
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const arg = (k, d = '') => {
    const i = process.argv.indexOf(`--${k}`)
    return i >= 0 ? process.argv[i + 1] || d : d
  }
  const srv = await start({
    port: Number(arg('port', '23332')),
    docsFile: arg('docs'),
    token: arg('token'),
  })
  console.log(`[recommend] ready at ${srv.url}`)
}

/**
 * 推荐服务器进程入口（lyco_dev: 多二进制独立部署、优雅退出、配置外置）。
 *
 * 启动：
 *   node server/recommender/index.mjs
 *   RECOMMEND_TOKEN=xxx RECOMMEND_CONFIG=/path/recommend.toml node server/recommender/index.mjs
 *
 * 令牌来自环境变量 RECOMMEND_TOKEN（不入配置文件，最小攻击面）。
 * 优雅退出：SIGINT/SIGTERM 时停止接收新连接，处理完在途请求再退出。
 */
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { RecommendService, DEFAULT_ENGINE_OPTIONS } from '@lxmn/recommender'
import { loadDefaultConfig } from './config.js'
import { RecommendError } from './errors.js'
import { handleRequest, type RequestCtx } from './handler.js'

export interface StartedServer {
  port: number
  url: string
  service: RecommendService
  stop: () => Promise<void>
}

/** 启动服务（依赖注入：注入 service 便于测试，生产用默认实例） */
export async function start(opts: {
  service?: RecommendService
  token?: string
  configPath?: string
  portOverride?: number
} = {}): Promise<StartedServer> {
  // 配置在启动阶段强校验：非法即抛，进程根本起不来（fail fast）
  const config = opts.configPath
    ? (await import('./config.js')).loadConfig(opts.configPath)
    : loadDefaultConfig()
  const token = String(opts.token ?? process.env.RECOMMEND_TOKEN ?? '').trim()
  // 零信任：除显式传空令牌的测试场景外，生产必须设置 RECOMMEND_TOKEN。
  // 允许 opts.token='' 仅供 beforeAll 之外的受控测试；真实启动（无 opts）缺令牌直接拒绝。
  if (!opts.token && !token && !opts.service) {
    throw RecommendError.missingToken('RECOMMEND_TOKEN')
  }
  const svc = opts.service ?? new RecommendService(Date.now(), {
    cacheTtlMs: config.model.cache_ttl_sec * 1000,
    engine: {
      ...DEFAULT_ENGINE_OPTIONS,
      halfLifeDays: config.model.half_life_days,
      recallMultiplier: config.model.recall_multiplier,
      diversityWindow: config.model.diversity_window,
      signals: {
        favorite: config.model.signals.favorite,
        play: config.model.signals.play,
        skip: config.model.signals.skip,
        dislike: config.model.signals.dislike,
      },
    },
  })

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const ctx: Omit<RequestCtx, 'token'> = {
      route: url.pathname.replace(/\/+$/, '') || '/',
      method: req.method ?? 'GET',
      url,
      req,
      res,
      svc,
      config,
      serverToken: token,
    }
    const bearer = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '').trim()
    void handleRequest({ ...ctx, token: bearer })
  })

  const port = opts.portOverride ?? config.server.port
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, config.server.host, resolve)
  })
  const actualPort = (server.address() as { port: number }).port

  return {
    port: actualPort,
    url: `http://${config.server.host}:${actualPort}`,
    service: svc,
    stop: () => new Promise<void>(resolve => server.close(() => resolve())),
  }
}

// 直接运行：启动 + 优雅退出
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
if (isMain) {
  const srv = await start()
  console.log(`[recommend] ready at ${srv.url} (health: ${srv.url}/api/recommend/health)`)
  let closing = false
  const shutdown = async () => {
    if (closing) return
    closing = true
    await srv.stop()
    process.exit(0)
  }
  process.on('SIGINT', () => { void shutdown() })
  process.on('SIGTERM', () => { void shutdown() })
}

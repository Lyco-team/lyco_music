/**
 * 推荐 HTTP 路由分发（薄层：只做 DTO 校验 + 调用 service，不含业务逻辑）。
 * 所有入参先过 zod 校验，失败返回结构化 400；异常统一收口到 RecommendError。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Config } from './config.js'
import type { RecommendService } from '@lxmn/recommender'
import { RecommendError } from './errors.js'
import {
  RefreshBodyDto,
  DailyQueryDto,
  SimilarQueryDto,
  type SyncDocumentInput,
} from './dto.js'

/** 一次请求的上下文（rule-of-4 例外：路由上下文对象，字段由 HTTP 契约决定） */
interface RequestCtx {
  route: string
  method: string
  url: URL
  req: IncomingMessage
  res: ServerResponse
  svc: RecommendService
  config: Config
  /** 本次请求携带的 Bearer 令牌（由入口解析） */
  token: string
  /** 运行时令牌（来自环境变量，不入配置文件） */
  serverToken: string
}

const ROUTES = {
  health: '/api/recommend/health',
  refresh: '/api/recommend/refresh',
  daily: '/api/recommend/daily',
  similar: '/api/recommend/similar',
} as const

export function json(res: ServerResponse, code: number, obj: unknown): void {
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

/** 读取请求体，超限即抛结构化错误（防刷：限制 refresh 体积） */
async function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buf.length
    if (size > maxBytes) throw RecommendError.payloadTooLarge(maxBytes / 1024 / 1024)
    chunks.push(buf)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** 把 zod 校验失败转成结构化 400 */
function badRequest(issues: { path: PropertyKey[]; message: string }[]): RecommendError {
  const first = issues[0]
  return RecommendError.badRequest(
    `请求参数无效：${first ? `${first.path.join('.')} ${first.message}` : '未知错误'}`,
    '按 API 文档提供合法参数',
  )
}

async function handleRefresh(ctx: RequestCtx): Promise<void> {
  if (ctx.method !== 'POST') throw RecommendError.methodNotAllowed()
  const raw = await readBody(ctx.req, ctx.config.limits.max_body_mb * 1024 * 1024)
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw RecommendError.badRequest('请求体不是合法 JSON', '提交 JSON 数组')
  }
  const result = RefreshBodyDto.safeParse(parsed)
  if (!result.success) throw badRequest(result.error.issues)
  ctx.svc.setDocuments(result.data as SyncDocumentInput[])
  json(ctx.res, 200, { ok: true, ...ctx.svc.stats() })
}

function handleDaily(ctx: RequestCtx): void {
  if (ctx.method !== 'GET') throw RecommendError.methodNotAllowed()
  const result = DailyQueryDto.safeParse(Object.fromEntries(ctx.url.searchParams))
  if (!result.success) throw badRequest(result.error.issues)
  const { user, limit } = result.data
  const cap = ctx.config.model.max_limit
  json(ctx.res, 200, { ok: true, user, items: ctx.svc.recommend(user, Math.min(limit ?? 20, cap)) })
}

function handleSimilar(ctx: RequestCtx): void {
  if (ctx.method !== 'GET') throw RecommendError.methodNotAllowed()
  const result = SimilarQueryDto.safeParse(Object.fromEntries(ctx.url.searchParams))
  if (!result.success) throw badRequest(result.error.issues)
  const { seed, user, limit } = result.data
  const cap = ctx.config.model.max_limit
  json(ctx.res, 200, { ok: true, seed, items: ctx.svc.similar(seed, user ?? '', Math.min(limit ?? 12, cap)) })
}

/** 路由表（handler 签名统一，避免多出口分支跳转） */
const HANDLERS: Record<string, (ctx: RequestCtx) => void | Promise<void>> = {
  [ROUTES.health]: ctx => json(ctx.res, 200, { ok: true, ...ctx.svc.stats() }),
  [ROUTES.refresh]: handleRefresh,
  [ROUTES.daily]: handleDaily,
  [ROUTES.similar]: handleSimilar,
}

export async function handleRequest(ctx: RequestCtx): Promise<void> {
  try {
    if (ctx.method === 'OPTIONS') return json(ctx.res, 204, {})
    // health 免鉴权（探针用），其余 Bearer 校验
    if (ctx.route !== ROUTES.health && ctx.token !== ctx.serverToken) {
      throw RecommendError.unauthorized('在 Authorization 头提供 Bearer 令牌')
    }
    const handler = HANDLERS[ctx.route]
    if (!handler) throw RecommendError.notFound(ctx.route)
    await handler(ctx)
  } catch (e) {
    const err = e instanceof RecommendError ? e : RecommendError.internal(e instanceof Error ? e.message : String(e))
    json(ctx.res, err.status, err.toJSON())
  }
}

export { ROUTES }
export type { RequestCtx }

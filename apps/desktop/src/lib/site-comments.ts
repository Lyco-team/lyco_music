/**
 * 站内歌曲评论区客户端（跨设备同步、稳定曲目 ID 防同名串歌、登录鉴权、幂等去重）。
 *
 * 契约：
 * - GET  /api/comments?key=<source>:<id>&page=&after=
 * - POST /api/comments { key, body, client_id, track } + Idempotency-Key
 * - DELETE /api/comments?key=<source>:<id>&id=<commentId>
 */
import { canonicalCommentTrackId, intervalSeconds, type MusicItem } from '@lxmn/core'

export interface SiteCommentItem {
  id: number
  nick: string
  body: string
  created_at: number
  mine: boolean
  client_id?: string
}

export interface SiteCommentsPage {
  ok: true
  key: string
  total: number
  latestId: number
  list: SiteCommentItem[]
}

export interface PostSiteCommentInput {
  item: MusicItem
  body: string
  clientId: string
  baseUrl?: string
}

export type PostSiteCommentResult =
  | { ok: true; key: string; deduplicated: boolean; comment: SiteCommentItem }
  | { ok: false; status: number; needLogin: boolean; error: string }

export interface DeleteSiteCommentResult {
  ok: boolean
  deleted?: number
  error?: string
}

const DEFAULT_API_BASE = ''

function apiBase(override?: string): string {
  if (typeof override === 'string') return override.replace(/\/+$/, '')
  return DEFAULT_API_BASE
}

/** 为曲目生成跨设备稳定、防同名串歌的站内评论曲目 ID */
export function siteCommentKey(item: MusicItem | null | undefined): string | null {
  return canonicalCommentTrackId(item)
}

/** 为一条待发送评论草稿生成幂等 client_id（重试复用同一个，确认成功后再换新） */
export function createCommentClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return 'c-' + crypto.randomUUID()
  }
  return 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12)
}

/**
 * 合并并去重评论列表（按 id 唯一，倒序排列），确保跨设备增量同步或重试回放不出现重复行。
 */
export function mergeUniqueSiteComments(
  existing: readonly SiteCommentItem[],
  incoming: readonly SiteCommentItem[],
): SiteCommentItem[] {
  const byId = new Map<number, SiteCommentItem>()
  for (const c of existing) byId.set(c.id, c)
  for (const c of incoming) byId.set(c.id, c)
  return [...byId.values()].sort((a, b) => (b.created_at - a.created_at) || (b.id - a.id))
}

function normalizeRow(raw: unknown): SiteCommentItem | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = Number(r.id)
  if (!Number.isFinite(id) || id <= 0) return null
  return {
    id,
    nick: typeof r.nick === 'string' && r.nick.trim() ? r.nick.trim() : 'Lyco 听友',
    body: typeof r.body === 'string' ? r.body : '',
    created_at: Number(r.created_at ?? 0),
    mine: Boolean(r.mine),
    ...(typeof r.client_id === 'string' && r.client_id ? { client_id: r.client_id } : {}),
  }
}

export async function fetchSiteComments(
  key: string,
  opts: { page?: number; after?: number; baseUrl?: string } = {},
): Promise<SiteCommentsPage> {
  const params = new URLSearchParams({ key })
  if (opts.page && opts.page > 1) params.set('page', String(opts.page))
  if (opts.after && opts.after > 0) params.set('after', String(opts.after))
  const res = await fetch(`${apiBase(opts.baseUrl)}/api/comments?${params.toString()}`, {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
  })
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean
    error?: string
    total?: number
    latest_id?: number
    list?: unknown[]
  }
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `加载站内评论失败（HTTP ${res.status}）`)
  }
  const list: SiteCommentItem[] = []
  for (const raw of data.list ?? []) {
    const item = normalizeRow(raw)
    if (item) list.push(item)
  }
  return {
    ok: true,
    key,
    total: Number(data.total ?? list.length),
    latestId: Number(data.latest_id ?? list[0]?.id ?? 0),
    list,
  }
}

export async function postSiteComment(input: PostSiteCommentInput): Promise<PostSiteCommentResult> {
  const key = siteCommentKey(input.item)
  if (!key) {
    return { ok: false, status: 400, needLogin: false, error: '该曲目暂不支持站内评论（缺少稳定曲目 ID）' }
  }
  const body = input.body.trim()
  if (!body) {
    return { ok: false, status: 400, needLogin: false, error: '请输入评论内容' }
  }
  const res = await fetch(`${apiBase(input.baseUrl)}/api/comments`, {
    method: 'POST',
    credentials: 'include',
    cache: 'no-store',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': input.clientId,
    },
    body: JSON.stringify({
      key,
      body,
      client_id: input.clientId,
      track: {
        name: input.item.name,
        artist: input.item.singer,
        album: input.item.albumName ?? '',
        duration: intervalSeconds(input.item.interval),
      },
    }),
  })
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean
    error?: string
    needLogin?: boolean
    deduplicated?: boolean
    comment?: unknown
  }
  if (!res.ok || !data.ok) {
    return {
      ok: false,
      status: res.status,
      needLogin: Boolean(data.needLogin || res.status === 401),
      error: data.error || (res.status === 401 ? '请先登录 Lyco 账号后再发表评论' : `发送失败（HTTP ${res.status}）`),
    }
  }
  const comment = normalizeRow(data.comment)
  if (!comment) {
    return { ok: false, status: 500, needLogin: false, error: '评论已提交但返回格式异常，请刷新查看' }
  }
  return {
    ok: true,
    key,
    deduplicated: Boolean(data.deduplicated),
    comment,
  }
}

export async function deleteSiteComment(
  key: string,
  commentId: number,
  baseUrl?: string,
): Promise<DeleteSiteCommentResult> {
  const params = new URLSearchParams({ key, id: String(commentId) })
  const res = await fetch(`${apiBase(baseUrl)}/api/comments?${params.toString()}`, {
    method: 'DELETE',
    credentials: 'include',
    cache: 'no-store',
  })
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; deleted?: number; error?: string }
  if (!res.ok || !data.ok) {
    return { ok: false, error: data.error || `删除失败（HTTP ${res.status}）` }
  }
  return { ok: true, deleted: data.deleted ?? commentId }
}

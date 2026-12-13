/**
 * 站内评论区的稳定曲目 ID（跨设备同步、防同名串歌）。
 *
 * 规则：
 * - 统一采用 `<source>:<canonicalId>`（例如 `wy:27681762`、`kw:396482335`、`kg:38A6...`、`mg:1145605756`）；
 * - 显式绑定音源与曲目唯一 ID，严禁用「歌名 / 歌名+歌手」做键，从根源杜绝同名不同曲（如多首 Cry For Me）
 *   以及同歌手不同版本（原版 / Live / DJ / 翻唱）之间的串歌与串评；
 * - 本地文件（`local`）没有跨设备稳定曲目 ID，返回 null，避免按文件名冲突。
 */
import type { MusicItem, SourceId } from './types'

const ALLOWED_SOURCES = new Set<string>(['wy', 'kw', 'kg', 'mg', 'tx', 'bd', 'xm', 'au', 'it'])
const CANONICAL_ID_RE = /^[A-Za-z0-9_-]{1,80}$/
const FULL_KEY_RE = /^(wy|kw|kg|mg|tx|bd|xm|au|it):([A-Za-z0-9_-]{1,80})$/

export interface ParsedCommentTrackId {
  source: Exclude<SourceId, 'local'>
  id: string
  key: string
}

/** 归一化单个音源的曲目 ID（例如酷我去掉历史 MUSIC_ 前缀、酷狗统一大写 hash） */
function normalizeSourceTrackId(source: string, rawId: string): string {
  let id = rawId.trim()
  if (source === 'kw' && id.startsWith('MUSIC_')) id = id.slice(6)
  if (source === 'kg' && /^[0-9a-f]{32}$/i.test(id)) id = id.toUpperCase()
  return id
}

/**
 * 为曲目生成跨设备稳定的站内评论区曲目 ID。
 * 无法稳定标识（如 local 文件或缺少有效 songmid/id）时返回 null。
 */
export function canonicalCommentTrackId(
  item: Pick<MusicItem, 'source' | 'songmid' | 'id' | 'hash' | 'copyrightId'> | null | undefined,
): string | null {
  if (!item) return null
  const source = String(item.source ?? '').trim().toLowerCase()
  if (!ALLOWED_SOURCES.has(source)) return null
  const raw = item.songmid ?? item.id ?? (source === 'kg' ? item.hash : undefined) ?? ''
  const id = normalizeSourceTrackId(source, String(raw))
  if (!CANONICAL_ID_RE.test(id)) return null
  return `${source}:${id}`
}

/** 校验并解析外部传入的站内评论曲目 ID */
export function parseCommentTrackId(key: string): ParsedCommentTrackId | null {
  const trimmed = String(key ?? '').trim()
  const m = FULL_KEY_RE.exec(trimmed)
  if (!m) return null
  const source = m[1] as Exclude<SourceId, 'local'>
  const id = normalizeSourceTrackId(source, m[2]!)
  if (!CANONICAL_ID_RE.test(id)) return null
  return { source, id, key: `${source}:${id}` }
}

/** 是否合法的站内评论区曲目 ID */
export function isValidCommentTrackId(key: string): boolean {
  return parseCommentTrackId(key) !== null
}

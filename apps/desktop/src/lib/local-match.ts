import { openMp3Stream } from '../../../../deploy/bili/public/stream.mjs'
import { intervalSeconds, type MusicItem } from '@lxmn/core'
import { rank } from '../../../../deploy/bili/public/match.mjs'

export interface BiliCandidate {
  id: string
  title: string
  author: string
  seconds: number
  likes: number
  plays: number
}

export interface LocalMatch {
  candidate: BiliCandidate
  blob: Blob | MediaSource
  cached?: boolean
}

export interface LocalBiliTokenStatus {
  configured: boolean
  verified: boolean
  uname: string | null
  warning?: string
  invalid?: boolean
}

export interface LocalBiliStatus {
  ok: boolean
  service: string
  busy?: boolean
  token: LocalBiliTokenStatus
}

const SERVICE = 'http://127.0.0.1:17643'
const ENABLE_KEY = 'lyco.match.local'
const PRIORITY_KEY = 'lyco.match.priority'
const CACHE_NAME = 'lyco-bili-mp3-v1'
const CACHE_INDEX_KEY = 'lyco.bili.cache.v1'
const CACHE_PREFIX = '/__lyco_bili_cache__/v1/'
const MAX_CACHE_ENTRIES = 12
const MAX_CACHE_BYTES = 96 * 1024 * 1024

export function localMatchingEnabled(): boolean {
  try {
    return localStorage.getItem(ENABLE_KEY) !== 'no'
  } catch {
    return false
  }
}

/**
 * 启用本机匹配后默认优先本机（旧浏览器只勾了「自动匹配」、没写过 priority 时也按优先处理）。
 * 用户明确点过「仅失败后尝试」写入了 no，则尊重该选择。
 */
export function localPriorityEnabled(): boolean {
  if (!localMatchingEnabled()) return false
  try {
    return localStorage.getItem(PRIORITY_KEY) !== 'no'
  } catch {
    return true
  }
}

export function setLocalMatching(enabled: boolean, priority = enabled): void {
  try {
    localStorage.setItem(ENABLE_KEY, enabled ? 'yes' : 'no')
    localStorage.setItem(PRIORITY_KEY, enabled && priority ? 'yes' : 'no')
  } catch {
    // Storage may be disabled.
  }
}

function abortError(): Error {
  const error = new Error('Aborted')
  error.name = 'AbortError'
  return error
}

async function biliPost(
  path: string,
  body: object,
  signal?: AbortSignal,
  timeoutMs = 0,
): Promise<Response> {
  const ctrl = new AbortController()
  const abort = (): void => ctrl.abort()
  if (signal) {
    if (signal.aborted) ctrl.abort()
    else signal.addEventListener('abort', abort, { once: true })
  }
  const timer = timeoutMs > 0 ? setTimeout(() => ctrl.abort(), timeoutMs) : undefined
  try {
    return await fetch(SERVICE + '/' + path, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } finally {
    if (timer) clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

async function responseError(res: Response, fallback: string): Promise<string> {
  try {
    const data = await res.json() as { error?: unknown }
    if (typeof data?.error === 'string' && data.error) return data.error
  } catch {
    // Ignore non-JSON error bodies.
  }
  return fallback
}

export async function localBiliStatus(signal?: AbortSignal): Promise<LocalBiliStatus> {
  const res = await biliPost('status', {}, signal, 8000)
  if (!res.ok) throw new Error(await responseError(res, '本机组件状态读取失败'))
  return await res.json() as LocalBiliStatus
}

export async function saveLocalBiliToken(
  token: string,
  signal?: AbortSignal,
): Promise<{ ok: boolean; token: LocalBiliTokenStatus; warning?: string }> {
  const res = await biliPost('token', { token }, signal, 15000)
  if (!res.ok) throw new Error(await responseError(res, 'B 站凭据保存失败'))
  return await res.json() as { ok: boolean; token: LocalBiliTokenStatus; warning?: string }
}

export async function clearLocalBiliToken(signal?: AbortSignal): Promise<{ ok: boolean; token: LocalBiliTokenStatus }> {
  const res = await biliPost('token', { token: '' }, signal, 8000)
  if (!res.ok) throw new Error(await responseError(res, 'B 站凭据清除失败'))
  return await res.json() as { ok: boolean; token: LocalBiliTokenStatus }
}

/** 同曲缓存键：归一首名/歌手（忽略括号里的合作艺人），供浏览器持久缓存查找 */
export function matchedSongKey(item: Pick<MusicItem, 'name' | 'singer'>): string {
  const fold = (value: unknown): string => String(value ?? '').normalize('NFKC').toLowerCase()
  const title = fold(item.name)
    .replace(/\s*[（(](?:feat\.?|ft\.?|featuring)\s+[^）)]+[）)]/gi, '')
    .replace(/[^\p{L}\p{N}]+/gu, '')
  const rawSinger = String(item.singer ?? '')
  const singer = fold(rawSinger.split(/[（(/、]/)[0] || rawSinger)
    .replace(/[^\p{L}\p{N}]+/gu, '')
  return title + '|' + singer
}

function cacheAvailable(): boolean {
  return typeof caches !== 'undefined'
    && typeof location !== 'undefined'
    && /^https?:$/.test(location.protocol)
}

function cacheUrl(key: string): string {
  return new URL(CACHE_PREFIX + encodeURIComponent(key), location.origin).href
}

interface CacheIndexEntry {
  key: string
  bvid: string
  at: number
  size: number
}

function readCacheIndex(): CacheIndexEntry[] {
  try {
    const raw = localStorage.getItem(CACHE_INDEX_KEY)
    const parsed = raw ? JSON.parse(raw) as unknown : []
    if (!Array.isArray(parsed)) return []
    return parsed.filter((entry): entry is CacheIndexEntry =>
      Boolean(entry) && typeof (entry as CacheIndexEntry).key === 'string')
  } catch {
    return []
  }
}

function writeCacheIndex(entries: CacheIndexEntry[]): void {
  try {
    localStorage.setItem(CACHE_INDEX_KEY, JSON.stringify(entries))
  } catch {
    // Storage quota or disabled: cache still works via Cache Storage; just skip index.
  }
}

export interface LocalMatchCacheSummary {
  count: number
  bytes: number
}

export function localMatchCacheSummary(): LocalMatchCacheSummary {
  const entries = readCacheIndex()
  return {
    count: entries.length,
    bytes: entries.reduce((sum, entry) => sum + (Number(entry.size) || 0), 0),
  }
}

export async function clearLocalMatchCache(): Promise<void> {
  const entries = readCacheIndex()
  try {
    if (cacheAvailable()) {
      const cache = await caches.open(CACHE_NAME)
      await Promise.all(entries.map(entry => cache.delete(cacheUrl(entry.key)).catch(() => undefined)))
    }
  } catch {
    // Cache Storage may be unavailable.
  }
  writeCacheIndex([])
}

async function pruneCache(cache: Cache): Promise<void> {
  const entries = readCacheIndex().sort((a, b) => b.at - a.at)
  let bytes = 0
  const kept: CacheIndexEntry[] = []
  for (const entry of entries) {
    const size = Number(entry.size) || 0
    if (kept.length >= MAX_CACHE_ENTRIES || bytes + size > MAX_CACHE_BYTES) {
      await cache.delete(cacheUrl(entry.key)).catch(() => undefined)
    } else {
      kept.push(entry)
      bytes += size
    }
  }
  writeCacheIndex(kept)
}

async function putCachedBlob(key: string, blob: Blob, candidate: BiliCandidate): Promise<void> {
  if (!cacheAvailable() || !(blob instanceof Blob) || blob.type !== 'audio/mpeg' || blob.size <= 1024) return
  try {
    const cache = await caches.open(CACHE_NAME)
    const headers = new Headers({
      'Content-Type': 'audio/mpeg',
      'X-Lyco-Bvid': candidate.id,
      'X-Lyco-Title': encodeURIComponent(candidate.title || ''),
      'X-Lyco-Author': encodeURIComponent(candidate.author || ''),
      'X-Lyco-Seconds': String(candidate.seconds || 0),
      'X-Lyco-Likes': String(candidate.likes || 0),
      'X-Lyco-Plays': String(candidate.plays || 0),
      'X-Lyco-Cached-At': String(Date.now()),
    })
    await cache.put(cacheUrl(key), new Response(blob, { status: 200, headers }))
    const entries = readCacheIndex().filter(entry => entry.key !== key)
    entries.push({ key, bvid: candidate.id, at: Date.now(), size: blob.size })
    writeCacheIndex(entries)
    await pruneCache(cache)
  } catch {
    // Cache Storage unavailable or quota exceeded: playback still works.
  }
}

function decodeHeader(value: string | null): string {
  try {
    return decodeURIComponent(value || '')
  } catch {
    return value || ''
  }
}

async function readCachedMatch(item: MusicItem, key: string): Promise<LocalMatch | null> {
  if (!cacheAvailable()) return null
  try {
    const cache = await caches.open(CACHE_NAME)
    const url = cacheUrl(key)
    const res = await cache.match(url)
    if (!res) return null
    const blob = await res.blob()
    if (blob.size <= 1024 || (blob.type && blob.type !== 'audio/mpeg')) {
      await cache.delete(url).catch(() => undefined)
      return null
    }
    const candidate: BiliCandidate = {
      id: res.headers.get('X-Lyco-Bvid') || '',
      title: decodeHeader(res.headers.get('X-Lyco-Title')) || String(item.name ?? ''),
      author: decodeHeader(res.headers.get('X-Lyco-Author')),
      seconds: Number(res.headers.get('X-Lyco-Seconds')) || intervalSeconds(item.interval),
      likes: Number(res.headers.get('X-Lyco-Likes')) || 0,
      plays: Number(res.headers.get('X-Lyco-Plays')) || 0,
    }
    return {
      candidate,
      blob: new Blob([blob], { type: 'audio/mpeg' }),
      cached: true,
    }
  } catch {
    return null
  }
}

async function cacheResponseBody(
  key: string,
  copy: Response,
  candidate: BiliCandidate,
  signal: AbortSignal,
): Promise<void> {
  try {
    const blob = await copy.blob()
    if (signal.aborted) return
    await putCachedBlob(key, blob, candidate)
  } catch {
    // Network aborted while streaming: do not cache a partial file.
  }
}

export async function matchRecording(item: MusicItem, signal: AbortSignal): Promise<LocalMatch | null> {
  const title = item.name.replace(/\s*[(（](?:feat\.?|ft\.?|featuring)\s+[^)）]+[)）]/gi, '').trim()
  const artist = String(item.singer ?? '').split(/[（(/、]/)[0]?.trim() || ''
  if (!title || !artist || item.source === 'local') return null

  const key = matchedSongKey(item)
  const cached = await readCachedMatch(item, key)
  if (cached) return cached

  const result = await biliPost('search', { keyword: title + ' ' + artist }, signal, 6000)
  if (!result.ok) throw new Error('未找到可播放的匹配版本')
  const { rows } = await result.json() as { rows?: unknown[] }
  const candidates = rank(rows ?? [], title, artist, intervalSeconds(item.interval)) as BiliCandidate[]
  for (const candidate of candidates.slice(0, 2)) {
    if (signal.aborted) throw abortError()
    try {
      const res = await biliPost('mp3', { id: candidate.id, authorized: true }, signal)
      if (!res.ok) throw new Error('未找到可播放的匹配版本')
      const copy = res.clone()
      const media = openMp3Stream(res, candidate.seconds, signal)
      if (media) {
        void cacheResponseBody(key, copy, candidate, signal)
        return { candidate, blob: media, cached: false }
      }
      await copy.body?.cancel().catch(() => undefined)
      const blob = await res.blob()
      if (blob.type !== 'audio/mpeg' || blob.size <= 0) throw new Error('匹配音频无效')
      void putCachedBlob(key, blob, candidate)
      return { candidate, blob, cached: false }
    } catch (error) {
      if (signal.aborted) throw error
      // Try the next ranked match.
    }
  }
  return null
}

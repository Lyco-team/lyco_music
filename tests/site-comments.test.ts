/**
 * 站内评论区稳定曲目 ID（防同名串歌）与前端同步客户端测试。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { canonicalCommentTrackId, isValidCommentTrackId, parseCommentTrackId, type MusicItem } from '@lxmn/core'
import {
  createCommentClientId,
  fetchSiteComments,
  mergeUniqueSiteComments,
  postSiteComment,
  siteCommentKey,
  type SiteCommentItem,
} from '../apps/desktop/src/lib/site-comments'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('canonicalCommentTrackId — 稳定曲目 ID 防同名串歌', () => {
  it('同名不同歌手或不同音源产出彼此隔离的稳定 ID', () => {
    const michitaKw: MusicItem = { id: '396482335', songmid: '396482335', name: 'Cry For Me (feat. Ami)', singer: 'Michita', source: 'kw' }
    const camilaKw: MusicItem = { id: '78361308', songmid: '78361308', name: 'Cry for Me', singer: 'Camila Cabello', source: 'kw' }
    const twiceWy: MusicItem = { id: 1805304924, songmid: 1805304924, name: 'CRY FOR ME', singer: 'TWICE', source: 'wy' }
    const k1 = canonicalCommentTrackId(michitaKw)
    const k2 = canonicalCommentTrackId(camilaKw)
    const k3 = canonicalCommentTrackId(twiceWy)
    expect(k1).toBe('kw:396482335')
    expect(k2).toBe('kw:78361308')
    expect(k3).toBe('wy:1805304924')
    expect(new Set([k1, k2, k3]).size).toBe(3)
  })

  it('归一化酷我 MUSIC_ 前缀与酷狗 32 位哈希大小写', () => {
    expect(canonicalCommentTrackId({ source: 'kw', songmid: 'MUSIC_396482335', id: '1' })).toBe('kw:396482335')
    expect(canonicalCommentTrackId({ source: 'kg', songmid: '38a6c13f5a1a4ac97ebae2185507715c', id: '1' }))
      .toBe('kg:38A6C13F5A1A4AC97EBAE2185507715C')
    expect(parseCommentTrackId('kw:MUSIC_396482335')?.key).toBe('kw:396482335')
  })

  it('拒绝本地文件与非法曲目 ID，避免按文件名或注入串评', () => {
    expect(canonicalCommentTrackId({ source: 'local', songmid: 'song.mp3', id: 'song.mp3' })).toBeNull()
    expect(isValidCommentTrackId('local:abc')).toBe(false)
    expect(isValidCommentTrackId('Cry For Me')).toBe(false)
    expect(isValidCommentTrackId('wy:123/../../etc')).toBe(false)
    expect(isValidCommentTrackId('')).toBe(false)
  })
})

describe('site-comments 前端同步与幂等去重', () => {
  it('mergeUniqueSiteComments 按 id 去重并保持时间倒序', () => {
    const a: SiteCommentItem[] = [
      { id: 1, nick: 'alpha', body: 'first', created_at: 100, mine: true },
      { id: 2, nick: 'beta', body: 'second', created_at: 200, mine: false },
    ]
    const b: SiteCommentItem[] = [
      { id: 2, nick: 'beta', body: 'second', created_at: 200, mine: false },
      { id: 3, nick: 'alpha', body: 'third', created_at: 300, mine: true },
    ]
    const merged = mergeUniqueSiteComments(a, b)
    expect(merged.map(c => c.id)).toEqual([3, 2, 1])
  })

  it('postSiteComment 携带 Idempotency-Key 与稳定曲目 ID，未登录返回 needLogin=true', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: false, error: '请先登录 Lyco 账号后再发表评论', needLogin: true }), { status: 401 }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const item: MusicItem = { id: '396482335', songmid: '396482335', name: 'Cry For Me', singer: 'Michita', source: 'kw', interval: '05:02' }
    const cid = createCommentClientId()
    expect(siteCommentKey(item)).toBe('kw:396482335')
    const res = await postSiteComment({ item, body: 'hello', clientId: cid })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.status).toBe(401)
      expect(res.needLogin).toBe(true)
    }
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/comments')
    expect(init.credentials).toBe('include')
    expect((init.headers as Record<string, string>)['idempotency-key']).toBe(cid)
  })

  it('fetchSiteComments 支持 after 增量拉取与 no-store', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({
        ok: true,
        key: 'kw:396482335',
        total: 2,
        latest_id: 2,
        list: [{ id: 2, nick: 'member_alpha', body: 'device B comment', created_at: 1700000002, mine: true }],
      }), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const page = await fetchSiteComments('kw:396482335', { after: 1 })
    expect(page.total).toBe(2)
    expect(page.latestId).toBe(2)
    expect(page.list[0]?.body).toBe('device B comment')
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toContain('after=1')
    expect(init.cache).toBe('no-store')
  })
})

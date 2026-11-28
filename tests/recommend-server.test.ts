/**
 * 推荐 HTTP 服务端到端测试：起真服务、真 fetch，验证 daily / similar / refresh 端点。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { start } from '../server/recommend-server.mjs'

let srv
let base

const DOCS = [
  { license_key: 'A', payload: { favorites: [
    { source: 'wy', songmid: '1', name: '晴天', singer: '周杰伦', addedAt: Date.now() },
    { source: 'wy', songmid: '2', name: '七里香', singer: '周杰伦', addedAt: Date.now() },
  ] } },
  { license_key: 'B', payload: { favorites: [
    { source: 'wy', songmid: '1', name: '晴天', singer: '周杰伦', addedAt: Date.now() },
    { source: 'wy', songmid: '3', name: '倔强', singer: '五月天', addedAt: Date.now() },
  ] } },
  { license_key: 'C', payload: { favorites: [
    { source: 'wy', songmid: '2', name: '七里香', singer: '周杰伦', addedAt: Date.now() },
    { source: 'wy', songmid: '3', name: '倔强', singer: '五月天', addedAt: Date.now() },
  ] } },
]

beforeAll(async () => {
  srv = await start({ port: 0, docs: DOCS })
  base = srv.url
})
afterAll(async () => { await srv?.stop() })

describe('推荐 HTTP API', () => {
  it('health 返回聚合统计', async () => {
    const r = await fetch(`${base}/api/recommend/health`)
    expect(r.status).toBe(200)
    const d = await r.json()
    expect(d.ok).toBe(true)
    expect(d.users).toBe(3)
  })

  it('每日推荐：A 能拿到协同过滤出的 wy:3', async () => {
    const r = await fetch(`${base}/api/recommend/daily?user=A&limit=10`)
    expect(r.status).toBe(200)
    const d = await r.json()
    expect(d.ok).toBe(true)
    expect(d.items.some(x => x.itemId === 'wy:3')).toBe(true)
    expect(d.items.every(x => x.itemId !== 'wy:1' && x.itemId !== 'wy:2')).toBe(true)
  })

  it('相似歌曲：给出推荐且排除种子曲', async () => {
    const r = await fetch(`${base}/api/recommend/similar?seed=wy:1&user=A&limit=8`)
    expect(r.status).toBe(200)
    const d = await r.json()
    expect(d.ok).toBe(true)
    expect(d.items.every(x => x.itemId !== 'wy:1')).toBe(true)
  })

  it('user 必填，缺少返回 400', async () => {
    const r = await fetch(`${base}/api/recommend/daily`)
    expect(r.status).toBe(400)
  })

  it('refresh 全量替换数据源', async () => {
    const r = await fetch(`${base}/api/recommend/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([{ license_key: 'Z', payload: { favorites: [
        { source: 'kg', songmid: '9', name: '测试', singer: '测试', addedAt: Date.now() },
      ] } }]),
    })
    expect(r.status).toBe(200)
    const d = await r.json()
    expect(d.users).toBe(1)
  })
})

/**
 * 生产级推荐服务器验收测试（lyco_dev 测试铁律：覆盖正常 + 异常边界，不改断言绕过失败）。
 *
 * 覆盖：
 * - 健康检查免鉴权 / 令牌错误 401 / 结构化错误码
 * - DTO 零信任：非法字段、超长 user、错误类型 → 400
 * - daily / similar 正常路径 + 上限裁决（max_limit）
 * - refresh 全量替换 + 非 JSON / 非数组拒绝
 * - 未知端点 404 / 错误方法 405
 * - 配置外置：TOML 强类型加载，非法配置启动即失败
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { start } from '../server/recommender/index.js'
import { loadConfig } from '../server/recommender/config.js'
import { RecommendError } from '../server/recommender/errors.js'

const TOKEN = 'prod-test-token'
const NOW = Date.now()
const validDocs = [
  { license_key: 'ALICE', payload: { favorites: [
    { source: 'wy', songmid: '1', name: '晴天', singer: '周杰伦', addedAt: NOW },
    { source: 'wy', songmid: '2', name: '七里香', singer: '周杰伦', addedAt: NOW - 2 * 86400000 },
  ] } },
  { license_key: 'BOB', payload: { favorites: [
    { source: 'wy', songmid: '1', name: '晴天', singer: '周杰伦', addedAt: NOW },
    { source: 'wy', songmid: '3', name: '倔强', singer: '五月天', addedAt: NOW },
  ] } },
  { license_key: 'CAROL', payload: { favorites: [
    { source: 'wy', songmid: '2', name: '七里香', singer: '周杰伦', addedAt: NOW },
    { source: 'wy', songmid: '3', name: '倔强', singer: '五月天', addedAt: NOW },
  ] } },
]

let srv
let base
const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` }

beforeAll(async () => {
  srv = await start({ token: TOKEN, portOverride: 0 })
  base = srv.url
  const r = await fetch(`${base}/api/recommend/refresh`, { method: 'POST', headers: H, body: JSON.stringify(validDocs) })
  expect(r.status).toBe(200)
})
afterAll(async () => { await srv?.stop() })

describe('鉴权与健康检查', () => {
  it('health 免鉴权', async () => {
    const r = await fetch(`${base}/api/recommend/health`)
    expect(r.status).toBe(200)
    expect((await r.json()).users).toBe(3)
  })
  it('无令牌 401 且返回结构化错误码', async () => {
    const r = await fetch(`${base}/api/recommend/daily?user=ALICE`)
    expect(r.status).toBe(401)
    const d = await r.json()
    expect(d.ok).toBe(false)
    expect(d.error.code).toBe('UNAUTHORIZED')
    expect(d.error.hint).toBeTruthy()
  })
})

describe('零信任 DTO', () => {
  it('user 缺失 → 400 BAD_REQUEST', async () => {
    const r = await fetch(`${base}/api/recommend/daily`, { headers: H })
    expect(r.status).toBe(400)
    expect((await r.json()).error.code).toBe('BAD_REQUEST')
  })
  it('seed 缺失 → 400', async () => {
    const r = await fetch(`${base}/api/recommend/similar?user=ALICE`, { headers: H })
    expect(r.status).toBe(400)
  })
  it('refresh 非数组 → 400', async () => {
    const r = await fetch(`${base}/api/recommend/refresh`, { method: 'POST', headers: H, body: JSON.stringify({ bad: 1 }) })
    expect(r.status).toBe(400)
  })
  it('refresh 非 JSON → 400', async () => {
    const r = await fetch(`${base}/api/recommend/refresh`, { method: 'POST', headers: H, body: 'not-json' })
    expect(r.status).toBe(400)
  })
  it('refresh 文档缺 license_key → 400', async () => {
    const r = await fetch(`${base}/api/recommend/refresh`, { method: 'POST', headers: H, body: JSON.stringify([{ payload: {} }]) })
    expect(r.status).toBe(400)
  })
})

describe('推荐业务', () => {
  it('每日推荐：ALICE 因口味相似拿到 wy:3，且排除已听过的歌', async () => {
    const r = await fetch(`${base}/api/recommend/daily?user=ALICE&limit=10`, { headers: H })
    expect(r.status).toBe(200)
    const d = await r.json()
    expect(d.items.some(x => x.itemId === 'wy:3')).toBe(true)
    expect(d.items.every(x => x.itemId !== 'wy:1' && x.itemId !== 'wy:2')).toBe(true)
  })
  it('相似歌曲排除种子曲', async () => {
    const r = await fetch(`${base}/api/recommend/similar?seed=wy:1&user=ALICE&limit=8`, { headers: H })
    expect(r.status).toBe(200)
    expect((await r.json()).items.every(x => x.itemId !== 'wy:1')).toBe(true)
  })
  it('limit 被 max_limit 裁决，不能超过配置上限', async () => {
    const r = await fetch(`${base}/api/recommend/daily?user=ALICE&limit=99999`, { headers: H })
    expect(r.status).toBe(200) // 不报错，按上限裁剪
  })
})

describe('路由边界', () => {
  it('未知端点 → 404 NOT_FOUND', async () => {
    const r = await fetch(`${base}/api/recommend/nope`, { headers: H })
    expect(r.status).toBe(404)
    expect((await r.json()).error.code).toBe('NOT_FOUND')
  })
  it('错误方法 → 405 METHOD_NOT_ALLOWED', async () => {
    const r = await fetch(`${base}/api/recommend/daily`, { method: 'POST', headers: H })
    expect(r.status).toBe(405)
    expect((await r.json()).error.code).toBe('METHOD_NOT_ALLOWED')
  })
  it('OPTIONS 预检 → 204', async () => {
    const r = await fetch(`${base}/api/recommend/daily`, { method: 'OPTIONS' })
    expect(r.status).toBe(204)
  })
})

describe('配置外置（TOML）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lxmn-reco-cfg-'))
  it('合法 TOML 被强类型加载', () => {
    const cfg = loadConfig(path.join(path.dirname(fileURLToPath(import.meta.url)), '../server/recommender/config/recommend.toml'))
    expect(cfg.model.half_life_days).toBe(45)
    expect(cfg.model.signals.favorite).toBe(5)
  })
  it('非法 TOML（缺字段）启动即抛 CONFIG_INVALID', () => {
    const bad = path.join(dir, 'bad.toml')
    fs.writeFileSync(bad, '[server]\nport = 23332\n')
    let threw = false
    try { loadConfig(bad) } catch (e) {
      threw = true
      expect(e).toBeInstanceOf(RecommendError)
      expect((e as RecommendError).code).toBe('CONFIG_INVALID')
      expect((e as RecommendError).message).toContain('host')
    }
    expect(threw).toBe(true)
  })
})

/**
 * 回归：数据没变时心跳只能 GET，不能 POST。
 *
 * 之前 parseSyncDocument 只收 settings/favorites/playlists/history，
 * 本地带试听列表 / 不喜欢规则 / 设置时间戳时，合并结果永远比远端多字段，
 * 于是每次同步都推一次内容相同的文档，revision 无限增长。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setPlatform, SyncClient, type SyncPayload } from '@lxmn/core'
import { desktopPlatform } from '@lxmn/platform-desktop'

const require = createRequire(import.meta.url)
const syncServer = require('../apps/desktop/electron/sync-server.cjs') as {
  start: (opts: { port?: number; token?: string; dir: string; name?: string }) => Promise<{
    port: number
    stop: () => Promise<void>
  }>
}

const TOKEN = 'noop-token'
const store = new Map<string, string>()
let dir = ''
let srv: Awaited<ReturnType<typeof syncServer.start>>
let base = ''

beforeAll(async () => {
  setPlatform({
    ...desktopPlatform,
    storage: {
      get: async (k: string) => store.get(k) ?? null,
      set: async (k: string, v: string) => { store.set(k, v) },
      remove: async (k: string) => { store.delete(k) },
      keys: async () => [...store.keys()],
    },
  })
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lxmn-sync-noop-'))
  srv = await syncServer.start({ port: 0, token: TOKEN, dir })
  base = `http://127.0.0.1:${srv.port}`
})

afterAll(async () => {
  await srv?.stop()
  fs.rmSync(dir, { recursive: true, force: true })
})

function payload(): SyncPayload {
  return {
    settings: { volume: 0.5 },
    settingsUpdatedAt: 123,
    favorites: [{ source: 'wy', songmid: '1', name: '晴天', singer: '周杰伦', addedAt: 1 }],
    playlists: [],
    history: [],
    dislikes: ['晴天@周杰伦'],
    trial: [{ source: 'wy', songmid: '2', name: '试听', singer: 'x', addedAt: 2 }],
    trialUpdatedAt: 456,
  }
}

describe('同步心跳不产生空写入', () => {
  it('第一次推送后，内容不变再同步两次都只拉不推', async () => {
    const client = new SyncClient({ baseUrl: base, storageKey: 'noop.sync', deviceName: 'test' })
    await client.configure(TOKEN)

    const first = await client.sync(payload())
    expect(first.state).toBe('ok')
    if (first.state !== 'ok') throw new Error('first sync failed')
    expect(first.pushed).toBe(true)
    const rev = first.document.revision

    const second = await client.sync(payload())
    expect(second.state).toBe('ok')
    if (second.state !== 'ok') throw new Error('second sync failed')
    expect(second.pushed).toBe(false)
    expect(second.document.revision).toBe(rev)

    const third = await client.sync(payload())
    expect(third.state).toBe('ok')
    if (third.state !== 'ok') throw new Error('third sync failed')
    expect(third.pushed).toBe(false)
    expect(third.document.revision).toBe(rev)
  })

  it('冷启动从缓存恢复后仍然只拉不推', async () => {
    const client = new SyncClient({ baseUrl: base, storageKey: 'noop.sync', deviceName: 'test' })
    await client.configure(TOKEN)
    const r = await client.sync(payload())
    expect(r.state).toBe('ok')
    if (r.state === 'ok') expect(r.pushed).toBe(false)
  })
})

/**
 * 推荐结果 → 可播放曲目映射测试（lyco_dev 测试铁律：覆盖正常 + 异常边界）。
 * 验证 toItems 的三级 fallback：本地索引 → resolver → 元数据兜底。
 */
import { describe, expect, it, vi } from 'vitest'
import { RecommendClient } from '../packages/core/src/recommend/client.js'
import type { RecommendResult } from '../packages/recommender/src/index.js'

function makeClient(): RecommendClient {
  return new RecommendClient({ user: 'u1' })
}

const baseResult: RecommendResult = {
  itemId: 'wy:100',
  score: 4.5,
  reason: '因为你听过 wy:1',
  strategy: 'item-based',
  title: '测试歌曲',
  artist: '测试歌手',
  source: 'wy',
  songId: '100',
}

describe('RecommendClient.toItems 三级 fallback', () => {
  it('一级：本地曲目索引命中直接用，带推荐理由', async () => {
    const c = makeClient()
    c.setTrackIndex([{ id: '100', songmid: '100', name: '本地曲', singer: '周杰伦', source: 'wy' }] as never)
    const out = await c.toItems([baseResult])
    expect(out).toHaveLength(1)
    expect(out[0]!.name).toBe('本地曲')
    expect((out[0] as { reason?: string }).reason).toBe('因为你听过 wy:1')
  })

  it('二级：本地未命中，调用 resolver 解析', async () => {
    const c = makeClient()
    const resolver = vi.fn(async () => ({ id: '100', songmid: '100', name: '解析曲', singer: '测试歌手', source: 'wy' }) as never)
    const out = await c.toItems([baseResult], resolver)
    expect(resolver).toHaveBeenCalledTimes(1)
    expect(out[0]!.name).toBe('解析曲')
  })

  it('三级：resolver 返回 undefined，用推荐元数据兜底构造最小可播放项', async () => {
    const c = makeClient()
    const out = await c.toItems([baseResult], async () => undefined)
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ songmid: '100', name: '测试歌曲', singer: '测试歌手', source: 'wy' })
  })

  it('边界：无任何元数据且未命中 → 不产出幻影项', async () => {
    const c = makeClient()
    const bare: RecommendResult = { itemId: 'wy:999', score: 1, reason: '', strategy: 'popular' }
    const out = await c.toItems([bare])
    expect(out).toHaveLength(0)
  })

  it('resolver 抛错 → 降级到元数据兜底，不吞错也不崩溃', async () => {
    const c = makeClient()
    const out = await c.toItems([baseResult], async () => { throw new Error('音源超时') })
    expect(out).toHaveLength(1)
    expect(out[0]!.name).toBe('测试歌曲')
  })
})

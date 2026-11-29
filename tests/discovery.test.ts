/**
 * 全网探索 / 新歌冷启动排序测试。
 *
 * 验证：内容池曲目能进入推荐候选（不再只依赖「有人听过」），
 * 且排序随用户口味变化（同歌手加权）、新歌/飙升榜有权重。
 */
import { describe, expect, it } from 'vitest'
import { rankDiscovery, type DiscoverySource } from '../packages/recommender/src/discovery.js'

function src(id: string, kind: DiscoverySource['kind'], tracks: [string, string][]): DiscoverySource {
  return {
    id, name: id, kind,
    tracks: tracks.map(([itemId, artist]) => ({ itemId, title: itemId, artist })),
  }
}

describe('全网探索内容池排序', () => {
  const sources = [
    src('new', 'new', [['wy:n1', '周杰伦'], ['wy:n2', '五月天']]),
    src('rising', 'rising', [['wy:r1', '周杰伦'], ['wy:r2', '赵雷']]),
    src('hot', 'hot', [['wy:h1', '未知歌手'], ['wy:h2', '五月天']]),
  ]

  it('无口味时按来源权重：新歌 > 飙升 > 热歌', () => {
    const out = rankDiscovery(sources, [], [], 10)
    expect(out.map(t => t.itemId)).toEqual(['wy:n1', 'wy:n2', 'wy:r1', 'wy:r2', 'wy:h1', 'wy:h2'])
  })

  it('口味契合时同歌手曲目排最前，且理由带歌手名', () => {
    const out = rankDiscovery(sources, ['周杰伦'], [], 10)
    expect(out[0].itemId).toBe('wy:n1')
    expect(out[0].score).toBeGreaterThan(out.find(t => t.itemId === 'wy:h1')!.score)
    expect(out.find(t => t.itemId === 'wy:r1')!.reason).toContain('周杰伦')
  })

  it('去重：同一首歌出现在多个榜单只保留一次', () => {
    const dup = [...sources, src('dup', 'hot', [['wy:n1', '周杰伦']])]
    const out = rankDiscovery(dup, [], [], 10)
    expect(out.filter(t => t.itemId === 'wy:n1').length).toBe(1)
  })

  it('limit 截断生效', () => {
    expect(rankDiscovery(sources, [], [], 2).length).toBe(2)
  })

  it('理由准确反映来源类型（热歌榜不会说成新歌）', () => {
    const out = rankDiscovery(sources, ['五月天'], [], 10)
    const hot = out.find(t => t.itemId === 'wy:h2')!
    expect(hot.reason).toContain('热歌')
    expect(hot.reason).not.toContain('新歌')
  })
})

import { DISCOVERY_BOARDS } from '../packages/core/src/recommend/discovery.js'
import { WY_BOARDS } from '../packages/core/src/sources/wy/playlist.js'

describe('探索榜单清单（单一事实来源）', () => {
  it('覆盖全部 18 个官方榜（与 WY_BOARDS 一一对应）', () => {
    expect(DISCOVERY_BOARDS.length).toBe(WY_BOARDS.length)
    const ids = new Set(DISCOVERY_BOARDS.map(b => b.id))
    for (const b of WY_BOARDS) expect(ids.has(b.id)).toBe(true)
  })

  it('榜单 id 无重复', () => {
    const ids = DISCOVERY_BOARDS.map(b => b.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('kind 只允许 new/rising/hot', () => {
    for (const b of DISCOVERY_BOARDS) expect(['new', 'rising', 'hot']).toContain(b.kind)
  })
})

import { discoverTracks } from '../packages/core/src/recommend/discovery.js'

describe('discoverTracks 并发抓取与失败隔离', () => {
  it('单个榜失败不影响其它榜（allSettled 语义 + 并发受限）', async () => {
    const boards = [
      { id: 'a', name: 'A', kind: 'new' as const },
      { id: 'b', name: 'B', kind: 'hot' as const },
      { id: 'c', name: 'C', kind: 'hot' as const },
    ]
    const fetcher = async (id: string) => {
      if (id === 'b') throw new Error('boom')
      return { name: id, tracks: [{ source: 'wy', songmid: id, name: '歌' + id, singer: '歌手' } as never] }
    }
    const out = await discoverTracks(boards, fetcher, [], { limit: 10 })
    const ids = out.map(t => t.itemId)
    expect(ids).toContain('wy:a')
    expect(ids).toContain('wy:c')
    expect(ids).not.toContain('wy:b')
  })
})

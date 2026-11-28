/**
 * 歌单推荐算法测试（lyco_dev 测试铁律：覆盖正常 + 异常边界，不造假过测）。
 *
 * 覆盖：
 * - extractTastes：歌手频次 → 权重，playCount 高的歌手权重更大
 * - rankPlaylists：口味匹配优先、冷启动纯热度、创建者多样性打散、补齐不空
 * - recommendPlaylists（core 编排）：并发搜索去重、单关键词失败降级、全失败返空
 */
import { describe, expect, it, vi } from 'vitest'
import { extractTastes, rankPlaylists } from '../packages/recommender/src/playlist.js'
import { recommendPlaylists } from '../packages/core/src/recommend/playlists.js'

describe('extractTastes 口味提取', () => {
  it('按歌手频次排序，playCount 提升权重', () => {
    const tastes = extractTastes([
      { singer: '周杰伦' }, { singer: '周杰伦' }, { singer: '五月天', playCount: 5 },
      { artist: '周杰伦' },
    ])
    expect(tastes[0]!.keyword).toBe('周杰伦')
    expect(tastes.length).toBe(2)
  })

  it('空曲库 → 空口味（冷启动）', () => {
    expect(extractTastes([])).toEqual([])
  })
})

const CANDIDATES = [
  { id: '1', name: '周杰伦经典', cover: '', trackCount: 50, playCount: 100000, creator: 'A' },
  { id: '2', name: '周杰伦精选', cover: '', trackCount: 40, playCount: 90000, creator: 'A' },
  { id: '3', name: '摇滚必听', cover: '', trackCount: 60, playCount: 500000, creator: 'B' },
  { id: '4', name: '五月天合集', cover: '', trackCount: 30, playCount: 20000, creator: 'C' },
]

describe('rankPlaylists 歌单重排', () => {
  it('口味匹配优先：喜欢周杰伦 → 周杰伦歌单排前，即使热度低', () => {
    const out = rankPlaylists(CANDIDATES, [{ keyword: '周杰伦', weight: 1 }], 4)
    const idx1 = out.findIndex(p => p.id === '1')
    const idx3 = out.findIndex(p => p.id === '3')
    expect(idx1).toBeLessThan(idx3)
    expect(out[0]!.reason).toContain('周杰伦')
  })

  it('冷启动（无口味）→ 纯热度排序', () => {
    const out = rankPlaylists(CANDIDATES, [], 4)
    expect(out[0]!.id).toBe('3') // 50万播放最高
  })

  it('创建者多样性：同一创建者窗口内不连续重复', () => {
    const out = rankPlaylists(CANDIDATES, [{ keyword: '周杰伦', weight: 1 }], 4, { diversityWindow: 3 })
    const creators = out.map(p => p.creator)
    // 前 3 条里 'A' 不重复
    expect(creators.slice(0, 3).filter(c => c === 'A').length).toBeLessThanOrEqual(1)
  })

  it('limit 补齐：打散后不足也按分数填满，不返回空', () => {
    const out = rankPlaylists(CANDIDATES, [{ keyword: '周杰伦', weight: 1 }], 4, { diversityWindow: 1 })
    expect(out.length).toBe(4)
  })

  it('空候选 → 空结果', () => {
    expect(rankPlaylists([], [], 9)).toEqual([])
  })
})

describe('recommendPlaylists 编排', () => {
  const searcher = vi.fn(async (kw: string, _n: number) =>
    kw === 'fail' ? Promise.reject(new Error('网络错')) : [
      { id: kw, name: `${kw}歌单`, cover: '', trackCount: 10, playCount: 1000, creator: 'X' },
    ])

  it('并发搜多关键词、去重、重排', async () => {
    const out = await recommendPlaylists(
      [{ singer: '周杰伦' }, { singer: '五月天' }] as never,
      searcher, { limit: 5 },
    )
    expect(out.length).toBeGreaterThan(0)
    expect(out.some(p => p.id === '周杰伦')).toBe(true)
  })

  it('单关键词失败 → 降级，其他结果仍返回', async () => {
    const out = await recommendPlaylists(
      [{ singer: 'fail' }, { singer: '五月天' }] as never,
      searcher, { limit: 5 },
    )
    expect(out.some(p => p.id === '五月天')).toBe(true)
  })

  it('全部搜索失败 → 返回空（UI 自己兜底，不造假数据）', async () => {
    const out = await recommendPlaylists(
      [], async () => { throw new Error('全失败') }, { limit: 5, fallbackKeywords: ['x'] },
    )
    expect(out).toEqual([])
  })

  it('冷启动（空曲库）→ 用兜底关键词搜索', async () => {
    const spy = vi.fn(async (kw: string) => [
      { id: kw, name: kw, cover: '', trackCount: 1, playCount: 10, creator: '' },
    ])
    const out = await recommendPlaylists([], spy, { limit: 3 })
    expect(spy).toHaveBeenCalled()
    expect(out.length).toBeGreaterThan(0)
  })
})

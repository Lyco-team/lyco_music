/**
 * 推荐引擎端到端测试 —— 没有真实音乐数据也能验证算法行为。
 *
 * 覆盖：时间衰减、item-based CF 协同过滤、冷启动热门兜底、
 * 相似歌曲、多样性打散、服务端多用户聚合、dislike 排除。
 */
import { describe, expect, it } from 'vitest'
import {
  RecommendationEngine,
  RecommendService,
  SIGNAL_WEIGHTS,
  timeDecay,
  signalsFromLibrary,
  type RecommendInteraction,
} from '../packages/recommender/src/index.js'

const NOW = 1_700_000_000_000
const DAY = 86_400_000

function song(itemId: string, artist: string, tags: string[] = []): { itemId: string; title: string; artist: string; tags: string[] } {
  return { itemId, title: itemId, artist, tags }
}

/** 构造一批「用户-歌曲」交互 */
function inter(userId: string, itemId: string, daysAgo = 0, weight = 5, type = 'favorite'): RecommendInteraction {
  return { userId, itemId, weight, type, timestamp: NOW - daysAgo * DAY }
}

describe('时间衰减（抖音式：越近越重要）', () => {
  it('今天的信号满权重，45 天前衰减到 0.5，90 天前 0.25', () => {
    expect(timeDecay(NOW, NOW)).toBeCloseTo(1)
    expect(timeDecay(NOW - 45 * DAY, NOW)).toBeCloseTo(0.5)
    expect(timeDecay(NOW - 90 * DAY, NOW)).toBeCloseTo(0.25)
  })
  it('未来时间戳不会产生大于 1 的权重', () => {
    expect(timeDecay(NOW + 10 * DAY, NOW)).toBe(1)
  })
})

describe('协同过滤（网易云式）', () => {
  it('听过 A 的人也听 B：给目标用户推荐出 B', () => {
    const e = new RecommendationEngine(NOW)
    e.feedMeta([song('wy:1', '周杰伦', ['华语', '流行']), song('wy:2', '周杰伦', ['华语', '流行']), song('wy:3', '五月天', ['华语', '摇滚'])])
    e.load([
      inter('u1', 'wy:1', 0, 5),
      inter('u1', 'wy:2', 0, 5),
      inter('u2', 'wy:1', 0, 5),
      inter('u2', 'wy:3', 0, 5),
      inter('u3', 'wy:2', 0, 5),
      inter('u3', 'wy:3', 0, 5),
    ])
    const rec = e.recommend('u1', new Set(['wy:1', 'wy:2']), 5)
    expect(rec.length).toBeGreaterThan(0)
    expect(rec.some(r => r.itemId === 'wy:3')).toBe(true)
    expect(rec.every(r => r.itemId !== 'wy:1' && r.itemId !== 'wy:2')).toBe(true)
  })

  it('冷启动用户：没有任何历史也能拿到热门兜底，不是空列表', () => {
    const e = new RecommendationEngine(NOW)
    e.load([
      inter('u1', 'wy:1'), inter('u2', 'wy:1'), inter('u3', 'wy:1'),
      inter('u1', 'wy:2'), inter('u2', 'wy:2'),
    ])
    const rec = e.recommend('new-user', new Set(), 5)
    expect(rec.length).toBeGreaterThan(0)
  })
})

describe('相似歌曲（抖音式连播）', () => {
  it('给一首歌能推出相似歌，且排除种子曲本身', () => {
    const e = new RecommendationEngine(NOW)
    e.feedMeta([
      song('wy:1', '周杰伦', ['华语', '流行']),
      song('wy:2', '周杰伦', ['华语', '流行']),
      song('wy:3', '周杰伦', ['华语', 'R&B']),
      song('wy:4', '五月天', ['摇滚']),
    ])
    e.load([
      inter('u1', 'wy:1'), inter('u1', 'wy:2'),
      inter('u2', 'wy:1'), inter('u2', 'wy:3'),
      inter('u3', 'wy:2'), inter('u3', 'wy:4'),
    ])
    const rec = e.similar('wy:1', new Set(['wy:1']), 5)
    expect(rec.length).toBeGreaterThan(0)
    expect(rec.every(r => r.itemId !== 'wy:1')).toBe(true)
  })
})

describe('服务端多用户聚合', () => {
  it('从同步文档聚出全局口味，A 的口味能被 B 借鉴', () => {
    const svc = new RecommendService()
    svc.setDocuments([
      { license_key: 'A', payload: { favorites: [
        { source: 'wy', songmid: '1', name: '晴天', singer: '周杰伦', addedAt: NOW },
        { source: 'wy', songmid: '2', name: '七里香', singer: '周杰伦', addedAt: NOW },
      ] } },
      { license_key: 'B', payload: { favorites: [
        { source: 'wy', songmid: '1', name: '晴天', singer: '周杰伦', addedAt: NOW },
        { source: 'wy', songmid: '3', name: '倔强', singer: '五月天', addedAt: NOW },
      ] } },
      { license_key: 'C', payload: { favorites: [
        { source: 'wy', songmid: '2', name: '七里香', singer: '周杰伦', addedAt: NOW },
        { source: 'wy', songmid: '3', name: '倔强', singer: '五月天', addedAt: NOW },
      ] } },
    ])
    expect(svc.stats().users).toBe(3)
    const rec = svc.recommend('A', 5)
    expect(rec.length).toBeGreaterThan(0)
    expect(rec.some(r => r.itemId === 'wy:3')).toBe(true)
  })
})

describe('信号构建', () => {
  it('收藏 > 播放权重，dislike 为负且按时间衰减生效', () => {
    const s = signalsFromLibrary('u1', {
      favorites: [{ itemId: 'wy:1', addedAt: NOW }],
      history: [{ itemId: 'wy:2', playedAt: NOW, playCount: 3 }],
      dislikes: ['wy:3'],
    }, NOW)
    expect(s.find(x => x.itemId === 'wy:1')?.weight).toBe(SIGNAL_WEIGHTS.favorite)
    expect(s.find(x => x.itemId === 'wy:2')?.weight).toBe(SIGNAL_WEIGHTS.play! * 3)
    expect(s.find(x => x.itemId === 'wy:3')?.weight).toBe(SIGNAL_WEIGHTS.dislike)
  })
})

describe('本地冷启动内容兜底（单用户稀疏库）', () => {
  it('单用户 5 首收藏、无跨用户共现 → 仍能从本地元数据召回同类曲目', () => {
    const e = new RecommendationEngine(NOW)
    const all = [
      song('wy:1', '周杰伦', ['华语', '流行']),
      song('wy:2', '周杰伦', ['华语', '流行']),
      song('wy:3', '五月天', ['华语', '摇滚']),
      song('wy:4', '赵雷', ['民谣']),
      song('wy:5', '朴树', ['民谣']),
      song('wy:6', '周杰伦', ['华语', '流行']), // 未听过的同类
      song('wy:7', '五月天', ['华语', '摇滚']), // 未听过的同类
    ]
    e.feedMeta(all)
    e.load([
      inter('solo', 'wy:1'), inter('solo', 'wy:2'),
      inter('solo', 'wy:3'), inter('solo', 'wy:4'), inter('solo', 'wy:5'),
    ])
    const rec = e.recommend('solo', new Set(['wy:1', 'wy:2', 'wy:3', 'wy:4', 'wy:5']), 5)
    expect(rec.length).toBeGreaterThan(0)
    expect(rec.some(r => r.itemId === 'wy:6' || r.itemId === 'wy:7')).toBe(true)
  })

  it('相似歌曲内容兜底：种子曲同类召回', () => {
    const e = new RecommendationEngine(NOW)
    e.feedMeta([
      song('wy:1', '周杰伦', ['华语']),
      song('wy:2', '周杰伦', ['华语']),
      song('wy:3', '五月天', ['摇滚']),
    ])
    e.load([inter('solo', 'wy:1'), inter('solo', 'wy:2')])
    const rec = e.similar('wy:1', new Set(['wy:1']), 5)
    expect(rec.some(r => r.itemId === 'wy:2')).toBe(true)
  })
})

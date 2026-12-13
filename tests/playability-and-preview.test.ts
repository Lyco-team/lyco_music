/**
 * 可播性、防串歌、合法试听可点播与标注、WY cloudsearch 兜底及 KG 频控短路测试（纯离线单测）。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  pickBestMatch,
  extractVariantTags,
  fallbackKeyword,
  resolveWithFallback,
  registerSource,
  resetSources,
  setPlatform,
  createPortablePlatform,
  wySource,
  kgSource,
  TRIAL_EXHAUSTED_MESSAGE,
  type MusicItem,
  type MusicSource,
  type SourceId,
  type HttpRequestOptions,
  type HttpResponse,
} from '@lxmn/core'
import { describePlayError } from '../apps/desktop/src/lib/play-error'

const MICHITA_KW: MusicItem = {
  id: '396482335',
  songmid: '396482335',
  name: 'Cry For Me (feat. Ami)',
  singer: 'Michita (ミチタ)',
  albumName: 'Pureness',
  source: 'kw',
  interval: '05:02',
}

describe('防串歌：版本修饰词、时长与歌手别名严格校验', () => {
  it('提取 DJ / 变速 / 无伴奏 / 降调 / Live 等版本标签', () => {
    expect(extractVariantTags('Cry For Me (feat. Ami)').size).toBe(0)
    expect(extractVariantTags('Cry For Me (feat. Ami)(DJ极速版)')).toEqual(new Set(['dj', 'speed']))
    expect(extractVariantTags('Cry For Me (Wwk变速版)')).toEqual(new Set(['speed']))
    expect(extractVariantTags('Cry For Me (无伴奏版)')).toEqual(new Set(['instrumental']))
    expect(extractVariantTags('Cry for me（Michita）-降调')).toEqual(new Set(['speed']))
  })

  it('Cry For Me (feat. Ami) 绝不误匹配 DJ极速版 / 变速版 / 无伴奏版 / 同名异曲 / 翻唱', () => {
    const wrongCandidates: MusicItem[] = [
      { id: 'a', songmid: 'a', name: 'Cry For Me (feat. Ami)(DJ极速版)', singer: 'Michita', source: 'kg', interval: '03:14' },
      { id: 'b', songmid: 'b', name: 'Cry For Me (Wwk变速版)', singer: 'Michita、Ami', source: 'kg', interval: '01:33' },
      { id: 'c', songmid: 'c', name: 'Cry For Me (无伴奏版)', singer: 'Michita', source: 'kg', interval: '04:09' },
      { id: 'd', songmid: 'd', name: 'Cry For Me (DJ Bo版)', singer: 'Michita', source: 'kg', interval: '04:05' },
      { id: 'e', songmid: 'e', name: 'Cry for Me', singer: 'Camila Cabello', source: 'wy', interval: '03:09' },
      { id: 'f', songmid: 'f', name: 'Cry For Me', singer: 'Echo艾歌', source: 'wy', interval: '05:02' },
      { id: 'g', songmid: 'g', name: 'CRY FOR ME', singer: 'TWICE', source: 'mg', interval: '03:24' },
    ]
    expect(pickBestMatch(MICHITA_KW, wrongCandidates)).toBeNull()
  })

  it('精确匹配跨源正主（支持 Michita (ミチタ) 括号别名与近似时长）', () => {
    const exactWy: MusicItem = {
      id: 27681762,
      songmid: 27681762,
      name: 'Cry For Me (feat. Ami)',
      singer: 'Michita',
      albumName: 'Pureness',
      source: 'wy',
      interval: '05:03',
    }
    const remixKg: MusicItem = {
      id: 'dj',
      songmid: 'dj',
      name: 'Cry For Me (feat. Ami)(DJ极速版)',
      singer: 'Michita',
      source: 'kg',
      interval: '03:14',
    }
    expect(pickBestMatch(MICHITA_KW, [remixKg, exactWy])?.id).toBe(27681762)
  })

  it('fallbackKeyword 去除 (feat. ...) 噪点提高跨源检索命中率', () => {
    expect(fallbackKeyword(MICHITA_KW)).toBe('Cry For Me michita')
  })
})

describe('试听与失败分类：绝不把占位/无权限误判为试听，合法试听可点播回落', () => {
  beforeEach(() => resetSources())
  afterEach(() => resetSources())

  it('excludeReason=failed 时不伪造「跳过仅提供试听片段」错误', async () => {
    registerSource('kw', {
      id: 'kw',
      name: 'kw',
      getMusicUrl: async () => { throw new Error('[lxmn/kw] 该歌曲暂无可播放地址（服务端仅返回占位音频）') },
      getLyric: async () => ({ lyric: '' }),
      getPic: async () => ({ url: '' }),
      musicSearch: async () => ({ list: [], total: 0, limit: 15, page: 1, source: 'kw' }),
    })
    registerSource('wy', {
      id: 'wy',
      name: 'wy',
      getMusicUrl: async () => { throw new Error('[lxmn/wy] 暂无') },
      getLyric: async () => ({ lyric: '' }),
      getPic: async () => ({ url: '' }),
      musicSearch: async () => ({ list: [], total: 0, limit: 15, page: 1, source: 'wy' }),
    })
    await expect(
      resolveWithFallback(MICHITA_KW, '320k', { exclude: 'kw', excludeReason: 'failed' }),
    ).rejects.not.toThrow(/试听/)
  })

  it('占位音频错误文案如实提示版权/占位限制，不误报 TRIAL_EXHAUSTED_MESSAGE', () => {
    const msg = describePlayError(new Error('[lxmn/kw] 该歌曲暂无可播放地址（服务端仅返回占位音频）'))
    expect(msg).not.toBe(TRIAL_EXHAUSTED_MESSAGE)
    expect(msg).toMatch(/占位|版权|会员/)
  })

  it('原源仅返回合法试听时：先跨源寻找完整版；若无完整版则返回合法试听供点播并标注', async () => {
    const makeSrc = (
      id: SourceId,
      opts: { url?: string; isPreview?: boolean; searchList?: MusicItem[] },
    ): MusicSource => ({
      id,
      name: id,
      async getMusicUrl() {
        if (!opts.url) throw new Error(`[lxmn/${id}] 暂无可播放地址`)
        return {
          url: opts.url,
          quality: '128k',
          isPreview: opts.isPreview,
          previewDuration: opts.isPreview ? 30 : undefined,
        }
      },
      async getLyric() { return { lyric: '' } },
      async getPic() { return { url: '' } },
      async musicSearch() {
        const list = opts.searchList ?? []
        return { list, total: list.length, limit: 15, page: 1, source: id }
      },
    })

    // Case 1: 只有 wy 有合法试听，其余平台无完整版 -> 返回 wy 合法试听
    registerSource('wy', makeSrc('wy', { url: 'https://cdn.example/trial-30s.mp3', isPreview: true }))
    registerSource('kg', makeSrc('kg', { searchList: [] }))
    const wyTrack: MusicItem = { id: 1, songmid: 1, name: 'Test Song', singer: 'Singer', source: 'wy', interval: '04:00' }
    const previewOut = await resolveWithFallback(wyTrack, '128k')
    expect(previewOut.info.isPreview).toBe(true)
    expect(previewOut.info.url).toBe('https://cdn.example/trial-30s.mp3')

    // Case 2: mg 有同曲完整版 -> 自动升级到完整版，不滞留试听
    resetSources()
    const mgMatch: MusicItem = { id: 'm1', songmid: 'm1', name: 'Test Song', singer: 'Singer', source: 'mg', interval: '04:01' }
    registerSource('wy', makeSrc('wy', { url: 'https://cdn.example/trial-30s.mp3', isPreview: true }))
    registerSource('mg', makeSrc('mg', { url: 'https://cdn.example/full.mp3', isPreview: false, searchList: [mgMatch] }))
    const fullOut = await resolveWithFallback(wyTrack, '128k')
    expect(fullOut.switched).toBe(true)
    expect(fullOut.item.source).toBe('mg')
    expect(fullOut.info.isPreview).toBeFalsy()
  })
})

describe('WY cloudsearch 兜底与 KG 频控短路', () => {
  it('wy.musicSearch 在 /api/search/song/list/page 返回 code:400 时自动回退 /api/cloudsearch/pc', async () => {
    let callCount = 0
    setPlatform(createPortablePlatform({
      name: 'web',
      http: {
        async request(_o: HttpRequestOptions): Promise<HttpResponse> {
          callCount += 1
          if (callCount === 1) {
            return {
              statusCode: 200,
              headers: {},
              body: JSON.stringify({ code: 400, message: '搜索结果空，请稍后重试' }),
              raw: new Uint8Array(),
            }
          }
          return {
            statusCode: 200,
            headers: {},
            body: JSON.stringify({
              code: 200,
              result: {
                songCount: 1,
                songs: [{
                  id: 27681762,
                  name: 'Cry For Me (feat. Ami)',
                  ar: [{ name: 'Michita' }],
                  al: { id: 2657564, name: 'Pureness', picUrl: 'https://p1.music.126.net/pic.jpg' },
                  dt: 303000,
                  privilege: { maxbr: 320000 },
                }],
              },
            }),
            raw: new Uint8Array(),
          }
        },
      },
      storage: { get: async () => null, set: async () => {}, remove: async () => {} },
      version: '0.2.62',
    }))

    const res = await wySource.musicSearch!('cry for me', 1, 10)
    expect(callCount).toBe(2)
    expect(res.list).toHaveLength(1)
    expect(res.list[0]?.id).toBe(27681762)
    expect(res.list[0]?.singer).toBe('Michita')
  })

  it('wy.getMusicUrl 收到 freeTrialInfo 时标注 isPreview=true', async () => {
    setPlatform(createPortablePlatform({
      name: 'web',
      http: {
        async request(): Promise<HttpResponse> {
          return {
            statusCode: 200,
            headers: {},
            body: JSON.stringify({
              code: 200,
              data: [{
                url: 'https://m801.music.126.net/trial.mp3',
                type: 'mp3',
                size: 480000,
                time: 30000,
                fee: 1,
                freeTrialInfo: { start: 30, end: 60 },
              }],
            }),
            raw: new Uint8Array(),
          }
        },
      },
      storage: { get: async () => null, set: async () => {}, remove: async () => {} },
      version: '0.2.62',
    }))

    const out = await wySource.getMusicUrl(
      { id: 1805304924, songmid: 1805304924, name: 'CRY FOR ME', singer: 'TWICE', source: 'wy' },
      '128k',
    )
    expect(out.isPreview).toBe(true)
    expect(out.previewDuration).toBe(30)
    expect(out.url).toBe('https://m801.music.126.net/trial.mp3')
  })

  it('kg.getMusicUrl 命中 errcode:1002 频控后立即短路，不再连发搜索与 playInfo', async () => {
    const urls: string[] = []
    setPlatform(createPortablePlatform({
      name: 'web',
      http: {
        async request(o: HttpRequestOptions): Promise<HttpResponse> {
          urls.push(o.url)
          return {
            statusCode: 200,
            headers: {},
            body: JSON.stringify({ errcode: 1002, status: 0, error: '您操作太频繁了，请稍后再试' }),
            raw: new Uint8Array(),
          }
        },
      },
      storage: { get: async () => null, set: async () => {}, remove: async () => {} },
      version: '0.2.62',
    }))

    await expect(
      kgSource.getMusicUrl(
        {
          id: '1',
          songmid: '1',
          hash: '38A6C13F5A1A4AC97EBAE2185507715C',
          name: 'Cry For Me',
          singer: 'Michita',
          source: 'kg',
          qualitys: { '128k': { hash: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB' } },
        },
        '128k',
      ),
    ).rejects.toThrow(/频控/)
    expect(urls).toHaveLength(1)
  })
})

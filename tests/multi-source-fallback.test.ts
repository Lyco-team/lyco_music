import { afterEach, describe, expect, it } from 'vitest'
import {
  FallbackError,
  LxScript,
  auSource,
  fallbackKeyword,
  handleAuSearchItem,
  handleItSearchItem,
  installAuSource,
  installItSource,
  installKgSource,
  installKwSource,
  installMgSource,
  itSource,
  normTitle,
  pickBestMatch,
  registerSource,
  resetKgRateLimit,
  resetSources,
  resolveWithFallback,
  setPlatform,
  type MusicItem,
  type MusicSource,
  type PlatformAdapter,
} from '@lxmn/core'
import { desktopPlatform } from '@lxmn/platform-desktop'

function mockHttpPlatform(
  handler: (o: { url: string; method?: string; headers?: Record<string, string> }) => Promise<{
    statusCode: number
    headers?: Record<string, string>
    body?: string
    raw?: Uint8Array
  }>,
): PlatformAdapter {
  return {
    ...desktopPlatform,
    http: {
      async request(o) {
        const res = await handler({ url: o.url, method: o.method, headers: o.headers })
        return {
          statusCode: res.statusCode,
          headers: res.headers ?? {},
          body: res.body ?? '',
          raw: res.raw ?? new Uint8Array(),
        }
      },
    },
  } as PlatformAdapter
}

afterEach(() => {
  resetSources()
  resetKgRateLimit()
  setPlatform(desktopPlatform)
})

describe('Multi-source matching, compliance & fallback diagnostics', () => {
  it('matches Michita (ミチタ) Cry For Me (feat. Ami) with iTunes CRY FOR ME featuring AMI and rejects remixes/covers', () => {
    const michita: MusicItem = {
      id: '396482335',
      songmid: '396482335',
      name: 'Cry For Me (feat. Ami)',
      singer: 'Michita (ミチタ)',
      albumName: 'Pureness',
      source: 'kw',
      interval: '05:02',
    }

    expect(normTitle('Cry For Me (feat. Ami)')).toBe('cryforme')
    expect(normTitle('CRY FOR ME featuring AMI')).toBe('cryforme')
    expect(fallbackKeyword(michita)).toBe('Cry For Me michita')

    const candidates: MusicItem[] = [
      { id: '1', songmid: '1', name: 'Cry For Me (feat. Ami) (DJ极速版)', singer: 'Michita', source: 'kg', interval: '03:14' },
      { id: '2', songmid: '2', name: 'Cry For Me (无伴奏版)', singer: 'Michita', source: 'kg', interval: '04:09' },
      { id: '3', songmid: '3', name: 'Cry For Me (Wwk变速版)', singer: 'Michita、Ami', source: 'kg', interval: '01:33' },
      { id: '4', songmid: '4', name: 'Cry For Me', singer: 'Echo艾歌', albumName: 'Cry For Me (feat. Ami)（Michita）', source: 'wy', interval: '05:02' },
      { id: '5', songmid: '5', name: 'CRY FOR ME', singer: 'TWICE', source: 'wy', interval: '03:24' },
      { id: '6', songmid: '6', name: 'Cry for Me', singer: 'Camila Cabello', source: 'it', interval: '03:09' },
      {
        id: '675919330',
        songmid: '675919330',
        name: 'CRY FOR ME featuring AMI',
        singer: 'Michita',
        albumName: 'Pureness',
        source: 'it',
        interval: '05:03',
        previewUrl: 'https://audio-ssl.itunes.apple.com/preview.m4a',
      },
    ]

    const picked = pickBestMatch(michita, candidates)
    expect(picked?.source).toBe('it')
    expect(picked?.songmid).toBe('675919330')
  })

  it('normalizes NFKC kana, traditional Chinese, and Japanese kanji variants without relaxing artist checks', () => {
    const hisaishi: MusicItem = {
      id: '443794',
      songmid: '443794',
      name: 'あの夏へ',
      singer: '久石譲',
      source: 'wy',
      interval: '03:10',
    }
    const kwHisaishi: MusicItem = {
      id: '44297344',
      songmid: '44297344',
      name: 'あの夏へ',
      singer: '久石让',
      source: 'kw',
      interval: '03:09',
    }
    expect(pickBestMatch(hisaishi, [kwHisaishi])?.songmid).toBe('44297344')

    // NFD decomposed たぶん vs NFC たぶん
    const nfdTrack: MusicItem = {
      id: '1459343252',
      songmid: '1459343252',
      name: 'たふ\u3099ん',
      singer: 'YOASOBI',
      source: 'wy',
      interval: '04:19',
    }
    const nfcTrack: MusicItem = {
      id: '75994103',
      songmid: '75994103',
      name: 'たぶん (大概)',
      singer: 'YOASOBI',
      source: 'kg',
      interval: '04:18',
    }
    expect(pickBestMatch(nfdTrack, [nfcTrack])?.songmid).toBe('75994103')

    // Traditional vs Simplified Chinese
    const trad: MusicItem = { id: '1', songmid: '1', name: '屋頂', singer: '周杰倫', source: 'it', interval: '05:19' }
    const simp: MusicItem = { id: '2', songmid: '2', name: '屋顶', singer: '周杰伦', source: 'wy', interval: '05:19' }
    expect(pickBestMatch(simp, [trad])?.songmid).toBe('1')
  })

  it('tries full sources before preview-only iTunes and records every per-source failure reason', async () => {
    const michita: MusicItem = {
      id: '396482335',
      songmid: '396482335',
      name: 'Cry For Me (feat. Ami)',
      singer: 'Michita (ミチタ)',
      albumName: 'Pureness',
      source: 'kw',
      interval: '05:02',
    }

    const mkSource = (id: 'kw' | 'wy' | 'kg' | 'mg', impl: Partial<MusicSource>): MusicSource => ({
      id,
      name: id,
      async getMusicUrl() {
        throw new Error(`[lxmn/${id}] 版权受限`)
      },
      async getLyric() {
        return { lyric: '' }
      },
      async getPic() {
        return { url: '' }
      },
      ...impl,
    })

    registerSource('kw', mkSource('kw', {
      async getMusicUrl() {
        throw new Error('[lxmn/kw] 该歌曲暂无可播放地址（服务端仅返回占位音频）')
      },
    }))
    registerSource('wy', mkSource('wy', {
      async musicSearch() {
        return { list: [], total: 0, limit: 15, page: 1, source: 'wy' }
      },
    }))
    registerSource('kg', mkSource('kg', {
      async musicSearch() {
        return {
          list: [{ id: '11638805', songmid: '11638805', name: 'Cry For Me (feat. Ami)', singer: 'Michita (ミチタ)', albumName: 'Pureness', source: 'kg', interval: '05:02' }],
          total: 1,
          limit: 15,
          page: 1,
          source: 'kg',
        }
      },
      async getMusicUrl() {
        throw new Error('[lxmn/kg] 该歌曲暂无可播放地址（版权受限或需要付费）')
      },
    }))
    registerSource('mg', mkSource('mg', {
      async musicSearch() {
        return { list: [], total: 0, limit: 15, page: 1, source: 'mg' }
      },
    }))
    registerSource('it', {
      ...itSource,
      async musicSearch() {
        return {
          list: [
            handleItSearchItem({
              trackId: 675919330,
              trackName: 'CRY FOR ME featuring AMI',
              artistName: 'Michita',
              collectionName: 'Pureness',
              trackTimeMillis: 302867,
              previewUrl: 'https://audio-ssl.itunes.apple.com/test/michita.m4a',
            })!,
          ],
          total: 1,
          limit: 15,
          page: 1,
          source: 'it',
        }
      },
    })

    const outcome = await resolveWithFallback(michita, '320k')
    expect(outcome.item.source).toBe('it')
    expect(outcome.switched).toBe(true)
    expect(outcome.info.isPreview).toBe(true)
    expect(outcome.info.previewDuration).toBe(30)
    expect(outcome.attempts.map(a => `${a.source}:${a.status}`)).toEqual([
      'kw:failed',
      'wy:failed',
      'mg:failed',
      'kg:failed',
      'it:preview',
    ])
    expect(outcome.attempts[0]?.reason).toContain('占位音频')
    expect(outcome.attempts[3]?.reason).toContain('需要付费')
  })

  it('rejects Kuwo mobi.s VIP placeholders while accepting genuinely free web mobi streams', async () => {
    setPlatform(mockHttpPlatform(async ({ url }) => {
      if (url.includes('mobi.kuwo.cn') && url.includes('rid=396482335')) {
        return {
          statusCode: 200,
          body: JSON.stringify({
            code: 200,
            data: { rid: 260839262, type: 1, bitrate: 1, duration: 11, url: 'http://other-er.kuwo.cn/notice.mp3' },
          }),
        }
      }
      if (url.includes('antiserver.kuwo.cn') && url.includes('396482335')) {
        return {
          statusCode: 200,
          body: JSON.stringify({ code: 200, url: 'https://kw-bj.kuwo.cn/nf/resource/588957081.mp3' }),
        }
      }
      if (url.includes('mobi.kuwo.cn') && url.includes('rid=51385699')) {
        return {
          statusCode: 200,
          body: JSON.stringify({
            code: 200,
            data: { rid: 51385699, type: 0, bitrate: 320, duration: 300, format: 'mp3', url: 'http://other-er.kuwo.cn/M800_free.mp3' },
          }),
        }
      }
      return { statusCode: 404 }
    }))
    installKwSource()

    await expect(
      resolveWithFallback(
        { id: '396482335', songmid: '396482335', name: 'Cry For Me', singer: 'Michita', source: 'kw' },
        '320k',
        { allowCrossSource: false },
      ),
    ).rejects.toThrow(FallbackError)

    const free = await resolveWithFallback(
      { id: '51385699', songmid: '51385699', name: '卡农', singer: 'dylanf', source: 'kw' },
      '320k',
      { allowCrossSource: false },
    )
    expect(free.info.url).toBe('https://other-er.kuwo.cn/M800_free.mp3')
    expect(free.info.quality).toBe('320k')
  })

  it('downgrades Migu toneFlag from HQ (320k) to PQ (128k) when HQ returns JSON error', async () => {
    const requestedFlags: string[] = []
    setPlatform(mockHttpPlatform(async ({ url }) => {
      const m = /toneFlag=([A-Z0-9]+)/.exec(url)
      if (m?.[1]) requestedFlags.push(m[1])
      if (m?.[1] === 'HQ') {
        const jsonBytes = new TextEncoder().encode('{"code":"999","info":"vip"}')
        return { statusCode: 200, headers: { 'content-type': 'application/json' }, raw: jsonBytes }
      }
      return {
        statusCode: 206,
        headers: { 'content-type': 'audio/mpeg' },
        raw: new Uint8Array([0x49, 0x44, 0x33, 0x03]),
      }
    }))
    installMgSource()

    const out = await resolveWithFallback(
      {
        id: '100',
        songmid: '100',
        name: 'Test',
        singer: 'Artist',
        source: 'mg',
        contentId: '60090001',
        copyrightId: '60050001',
      },
      '320k',
      { allowCrossSource: false },
    )
    expect(requestedFlags).toEqual(['HQ', 'PQ'])
    expect(out.info.quality).toBe('128k')
    expect(out.info.url).toContain('toneFlag=PQ')
  })

  it('short-circuits Kugou rate limit with cooldown instead of hammering upstream', async () => {
    let calls = 0
    setPlatform(mockHttpPlatform(async () => {
      calls += 1
      return { statusCode: 200, body: JSON.stringify({ status: 0, errcode: 1002, error: '请求过于频繁' }) }
    }))
    installKgSource()

    const item: MusicItem = { id: '1', songmid: '1', hash: 'ABCDEF1234', name: 'Test', singer: 'Singer', source: 'kg' }
    await expect(resolveWithFallback(item, '128k', { allowCrossSource: false })).rejects.toThrow(/频控/)
    await expect(resolveWithFallback(item, '128k', { allowCrossSource: false })).rejects.toThrow(/冷却中/)
    expect(calls).toBe(1)
  })

  it('filters gated Audius tracks and returns public stream URL for open tracks', async () => {
    expect(handleAuSearchItem({ id: 'g1', title: 'Locked', is_streamable: true, is_stream_gated: true })).toBeNull()
    const open = handleAuSearchItem({
      id: 'open1',
      title: 'Public Track',
      duration: 210,
      is_streamable: true,
      is_stream_gated: false,
      user: { name: 'Indie Artist' },
    })
    expect(open?.source).toBe('au')
    expect(open?.interval).toBe('03:30')

    installAuSource()
    const info = await auSource.getMusicUrl(open!, '320k')
    expect(info.url).toContain('/tracks/open1/stream?app_name=lyco_music')
    expect(info.isPreview).toBeUndefined()
  })

  it('supports official LX Music request cancel handle and statusMessage contract', async () => {
    setPlatform(mockHttpPlatform(async () => ({
      statusCode: 200,
      body: JSON.stringify({ url: 'https://cdn.example.com/ok.mp3' }),
    })))
    const script = new LxScript('official-contract', `
      const { EVENT_NAMES, request, on, send } = globalThis.lx
      on(EVENT_NAMES.request, ({ info }) => new Promise((resolve, reject) => {
        const cancel = request('https://api.example.com/track/' + info.musicInfo.songmid, { method: 'GET', response_timeout: 5000 }, (err, resp) => {
          if (err) return reject(err)
          if (resp.statusMessage !== 'OK') return reject(new Error('missing statusMessage'))
          resolve(resp.body.url)
        })
        if (typeof cancel !== 'function') reject(new Error('missing cancel'))
      }))
      send(EVENT_NAMES.inited, { status: true, sources: { wy: { type: 'music', actions: ['musicUrl'], qualitys: ['128k'] } } })
    `)
    expect(await script.load(5000)).toBe(true)
    const url = await script.getMusicUrl('wy', { songmid: '42' }, '128k')
    expect(url).toBe('https://cdn.example.com/ok.mp3')
  })
})

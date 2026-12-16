import { expect, it } from 'vitest'
import { secureMediaUrl, webProviderUrl } from '../apps/desktop/src/lib/web-media'

it.each(['search.kuwo.cn/r.s', 'songsearch.kugou.com/song_search_v2',
  'app.c.nf.migu.cn/MIGUM2.0/v1.0/content/search_all.do','interface.music.163.com/eapi/batch'])(
  'routes %s through the site and preserves escaped parameters', endpoint => {
    const url = 'http://' + endpoint + '?q=%E6%88%BB+%26&page=2'
    const local = new URL(webProviderUrl(url), 'https://music.lilyco42.top')
    expect(local.origin + local.pathname).toBe('https://music.lilyco42.top/api/px')
    expect(local.searchParams.get('url')).toBe(secureMediaUrl(url))
  })
it('leaves application URLs, existing routes and unrelated hosts alone', () => {
  for (const url of ['/api/px?url=x','blob:abc','./art/a.jpg','https://notkuwo.cn/x','https://kuwo.cn.example.com']) {
    expect(webProviderUrl(url)).toBe(url)
  }
  expect(secureMediaUrl('http://p1.music.126.net/a.jpg')).toBe('https://p1.music.126.net/a.jpg')
})

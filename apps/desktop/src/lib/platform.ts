import { webProviderUrl } from './web-media'
/**
 * 桌面端平台装配。
 *
 * 渲染进程没有 node:crypto / node:zlib（contextIsolation 且 nodeIntegration=false），
 * 所以这里用 @lxmn/core 的**纯 JS 平台**：
 *   - 加密：portableCrypto（MD5/SHA-1/AES/RSA 全手写，已与 node:crypto 逐字节比对通过）
 *   - 网络：优先走 preload 暴露的 lxmnNative.request（主进程 net.fetch，绕过 CORS），
 *           没有该桥时回落到标准 fetch
 *   - 存储：localStorage
 *
 * 结论：渲染进程不需要任何 Node 能力，同一份内核在 Electron 里直接跑。
 */
import {
  createPortablePlatform,
  createFetchHttp,
  createWebStorage,
  setPlatform,
  defaultGetMusicUrl,
  setMusicUrlProvider,
  installAuSource,
  installItSource,
  installKgSource,
  installKwSource,
  installLocalSource,
  installMgSource,
  installWySource,
  hasSource,
  listSources,
  getSource,
  type HttpAdapter,
  type HttpRequestOptions,
  type HttpResponse,
  type MusicItem,
  type MusicUrlInfo,
  type Quality,
  type SourceId,
  APP_VERSION,
} from '@lxmn/core'

/** preload 注入的原生桥 */
interface LxmnNative {
  request?: (options: {
    url: string
    method?: string
    headers?: Record<string, string>
    body?: string
    timeout?: number
  }) => Promise<{ statusCode: number; headers: Record<string, string>; body: string }>
}

function nativeBridge(): LxmnNative | undefined {
  return (globalThis as unknown as { lxmnNative?: LxmnNative }).lxmnNative
}

/** 优先主进程请求（无 CORS 限制），否则标准 fetch */
function createDesktopHttp(): HttpAdapter {
  const bridge = nativeBridge()
  const fallback = createFetchHttp()

  return {
    async request(o: HttpRequestOptions): Promise<HttpResponse> {
      if (bridge?.request) {
        const body = o.form
          ? Object.entries(o.form)
              .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
              .join('&')
          : typeof o.body === 'string'
            ? o.body
            : undefined
        const headers = { ...o.headers }
        if (o.form) headers['content-type'] = 'application/x-www-form-urlencoded'

        const res = await bridge.request({
          url: o.url,
          method: o.method ?? 'GET',
          headers,
          body,
          timeout: o.timeout,
        })
        const raw = new Uint8Array(0)
        return { statusCode: res.statusCode, headers: res.headers, body: res.body, raw }
      }
      if (typeof location !== 'undefined' && location.origin === 'https://music.lilyco42.top') {
        return fallback.request({ ...o, url: webProviderUrl(o.url) })
      }
      return fallback.request(o)
    },
  }
}

let done = false

/** 内核里已经移植完成的音源（含公开授权 Audius 与官方 30 秒 Apple 试听兜底） */
const BUILTIN: { id: SourceId; install: () => void }[] = [
  { id: 'wy', install: installWySource },
  { id: 'kw', install: installKwSource },
  { id: 'mg', install: installMgSource },
  { id: 'kg', install: installKgSource },
  { id: 'au', install: installAuSource },
  { id: 'it', install: installItSource },
  // 本地音乐：不发网络请求，但要走同一个 MusicSource 接口，
  // 这样播放器不需要为本地歌写分支
  { id: 'local', install: installLocalSource },
]

/**
 * 网页端网易云国内解析补救：
 * Cloudflare 边缘节点走 /api/px 访问网易云 eapi 时，部分国内正版免费曲目会因海外出口 IP
 * 返回 code:404（如《打上花火》《屋顶》）。此时回落到本站同源 /api/play?key=wy:<id>
 * （走国内官方 outer/url 节点，严格遵守网易云 VIP/版权边界，不绕过任何付费墙）。
 */
async function tryDomesticWyPlay(songInfo: MusicItem): Promise<MusicUrlInfo | null> {
  if (typeof fetch !== 'function' || typeof location === 'undefined') return null
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return null
  const id = String(songInfo.songmid ?? songInfo.id ?? '').trim()
  if (!/^\d+$/.test(id)) return null
  try {
    const res = await fetch(`/api/play?key=${encodeURIComponent('wy:' + id)}`, {
      signal: AbortSignal.timeout(15000),
      cache: 'no-store',
      credentials: 'same-origin',
    })
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean; url?: string; mime?: string }
    if (!data?.ok || typeof data.url !== 'string' || !/^https?:\/\//i.test(data.url)) return null
    return {
      url: data.url.replace(/^http:\/\//i, 'https://'),
      quality: '128k',
      type: data.mime?.includes('mp4') ? 'm4a' : 'mp3',
    }
  } catch {
    return null
  }
}

export function ensureDesktopPlatform(): void {
  if (done) return

  setPlatform(
    createPortablePlatform({
      name: 'web',
      http: createDesktopHttp(),
      storage: createWebStorage({ prefix: 'lxmn.' }),
      version: APP_VERSION,
    }),
  )

  for (const s of BUILTIN) {
    if (!hasSource(s.id)) s.install()
  }

  // 仅在网页环境（无 Electron 原生桥）注入同源国内网易云补救，防止海外边缘出口误判免费曲目不可播
  if (typeof location !== 'undefined' && location.origin === 'https://music.lilyco42.top') {
    const wy = getSource('wy')
    const search = wy.musicSearch?.bind(wy)
    if (search) wy.musicSearch = async (keyword, page, limit) => {
      const { webAccount } = await import('./web-account')
      if (webAccount.signedIn.value) return search(keyword, page, limit)
      const response = await fetch('/api/search?q=' + encodeURIComponent(keyword), {credentials:'omit'})
      const data = await response.json() as { list?: Array<{id:string;name:string;artist:string;album:string;pic:string;duration:number}> }
      const tracks = data.list ?? []
      return {source:'wy',total:tracks.length,allPage:Math.ceil(tracks.length/limit),page,limit,
        list:tracks.slice((page-1)*limit,page*limit).map(track=>({
          id:track.id,songmid:track.id,source:'wy' as const,name:track.name,singer:track.artist,
          albumName:track.album,picUrl:track.pic,interval:Math.floor(track.duration / 1000),
        }))}
    }
  }

  if (!nativeBridge()?.request) {
    setMusicUrlProvider(async (songInfo: MusicItem, quality: Quality): Promise<MusicUrlInfo> => {
      try {
        const direct = await defaultGetMusicUrl(songInfo, quality)
        if (!direct.isPreview) return direct
        const domestic = await tryDomesticWyPlay(songInfo)
        return domestic ?? direct
      } catch (err) {
        const domestic = await tryDomesticWyPlay(songInfo)
        if (domestic) return domestic
        throw err
      }
    })
  }

  // 诊断入口：音源报错以前会被 player.search 静默吞掉，界面只表现为「某个源没结果」。
  // 挂一个只读句柄，方便在 DevTools 里直接 __lxmn.probe('kw','起风了') 看真实错误。
  ;(globalThis as unknown as { __lxmn?: unknown }).__lxmn = {
    sources: () => listSources(),
    probe: async (id: SourceId, keyword: string) => {
      try {
        const src = getSource(id)
        const r = await src.musicSearch?.(keyword, 1, 3)
        return { ok: true, count: r?.list.length ?? 0, first: r?.list[0]?.name ?? null }
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) }
      }
    },
  }

  done = true
}

export { BUILTIN }

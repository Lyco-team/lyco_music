/**
 * Web Audio 与原生 <audio> 播放降级策略（纯函数，可独立单测）。
 *
 * 背景：
 *   1. Chromium 在无用户手势时创建 AudioContext 会保持 suspended，
 *      若此时对 <audio> 调用 createMediaElementSource()，会导致播放进度卡在 00:00。
 *   2. 酷我/网易云/酷狗等音频 CDN 不返回 Access-Control-Allow-Origin，
 *      Chrome 对未启用 CORS 的跨域媒体接入 MediaElementAudioSourceNode 会强制输出全零静音。
 *
 * 原则：不绕过任何鉴权或代理受限流；跨域无 CORS 音频一律走原生 <audio> 直出播放。
 */

export interface WebAudioPolicyInput {
  url: string
  pageOrigin?: string
  isElectron?: boolean
  crossOriginAttr?: string | null
}

/** 判断媒体地址相对当前页面是否属于跨域 HTTP(S) 资源 */
export function isCrossOriginMediaUrl(url: string, pageOrigin = ''): boolean {
  const raw = String(url ?? '').trim()
  if (!raw) return false
  if (/^(blob:|data:|file:)/i.test(raw)) return false
  const origin = String(pageOrigin ?? '').trim()
  if (!origin || origin === 'null') return false
  try {
    const parsed = new URL(raw, origin)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    return parsed.origin !== origin
  } catch {
    return false
  }
}

/**
 * 是否必须绕过 Web Audio 图、使用原生 <audio> 播放。
 *
 * 浏览器环境下，只要音频 URL 是跨域且 <audio> 未声明 crossOrigin（CDN 无 CORS 头时
 * 也不能声明 crossOrigin，否则直接加载失败），接入 MediaElementAudioSource 必然输出静音，
 * 必须降级为原生 <audio>。
 */
export function shouldBypassWebAudio(input: WebAudioPolicyInput): boolean {
  if (input.isElectron) return false
  if (!isCrossOriginMediaUrl(input.url, input.pageOrigin)) return false
  const cors = String(input.crossOriginAttr ?? '').trim().toLowerCase()
  return cors !== 'anonymous' && cors !== 'use-credentials'
}

// Keep this list aligned with the music worker's /api/px provider list.
const providers = ['163cn.tv', 'music.163.com', 'kuwo.cn', 'kugou.com', 'migu.cn']

export function secureMediaUrl(raw: string): string {
  return raw.replace(/^http:\/\//i, 'https://')
}

export function webProviderUrl(raw: string): string {
  if (!/^https?:\/\//i.test(raw)) return raw
  const url = new URL(secureMediaUrl(raw))
  if (url.port || url.username || url.password ||
      !providers.some(host => url.hostname === host || url.hostname.endsWith('.' + host))) {
    return secureMediaUrl(raw)
  }
  return '/api/px?url=' + encodeURIComponent(url.href)
}

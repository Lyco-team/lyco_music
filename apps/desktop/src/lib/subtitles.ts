export type SubtitleMode = 'original' | 'translation' | 'bilingual'
type Line = { time: number; text: string; translation?: string }

function clock(ms: number): string {
  const pair = (n: number) => String(Math.floor(n)).padStart(2, '0')
  return pair(ms / 3600000) + ':' + pair(ms / 60000 % 60) + ':' + pair(ms / 1000 % 60)
    + ',' + String(ms % 1000).padStart(3, '0')
}

// Keep blank lines as end markers. Never stretch a translated line across a missing translation.
export function buildSrt(lines: readonly Line[], mode: SubtitleMode, duration = 0): string {
  const clean = (text?: string) => (text || '').replace(/[\r\n\u0000]+/g, ' ').trim()
  const cues = new Map<number, Set<string>>()
  const limit = duration > 0 ? Math.round(duration * 1000) : Infinity
  for (const line of lines) {
    if (!Number.isFinite(line.time)) continue
    const start = Math.max(0, Math.round(line.time * 1000))
    if (start >= limit) continue
    const text = cues.get(start) ?? new Set<string>()
    if (mode !== 'translation' && clean(line.text)) text.add(clean(line.text))
    if (mode !== 'original' && clean(line.translation)) text.add(clean(line.translation))
    cues.set(start, text)
  }
  const times = [...cues.keys()].sort((a, b) => a - b)
  const blocks: string[] = []
  times.forEach((start, i) => {
    const lines = cues.get(start)!
    if (!lines.size) return
    const end = Math.min(times[i + 1] ?? start + 5000, limit)
    blocks.push([String(blocks.length + 1), clock(start) + ' --> ' + clock(end), ...lines].join('\r\n'))
  })
  return blocks.length ? blocks.join('\r\n\r\n') + '\r\n' : ''
}

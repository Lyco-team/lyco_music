import { afterEach, expect, it, vi } from 'vitest'
import { saveUrl } from '../apps/desktop/src/lib/download'

afterEach(() => vi.unstubAllGlobals())
it('rejects HTTP errors, partial files and disguised text before initiating a download', async () => {
  vi.stubGlobal('location',{ href:'https://example.org/' })
  for (const status of [200, 206, 403]) {
    vi.stubGlobal('fetch',async()=>new Response('<html>'.repeat(100),{status,headers:{'Content-Type':'audio/mpeg'}}))
    expect((await saveUrl('test.mp3','https://example.org/audio')).ok).toBe(false)
  }
})
it('uses the actual file format and a local blob URL for cross-origin downloads', async () => {
  const anchor = {click:vi.fn(), remove:vi.fn(), href:'',download:''}
  vi.stubGlobal('location',{href:'https://example.org/'})
  vi.stubGlobal('document',{createElement:()=>anchor,body:{appendChild:vi.fn()}})
  const fetchAudio=vi.fn(async()=>new Response('fLaC'+'x'.repeat(400),{headers:{'Content-Type':'application/octet-stream'}}))
  vi.stubGlobal('fetch',fetchAudio)
  const result=await saveUrl('sample.mp3','https://audio.example.org/data')
  expect(result.size).toBe(404)
  expect(anchor.download).toBe('sample.flac')
  expect(anchor.href).toMatch(/^blob:/)
  expect(anchor.click).toHaveBeenCalledOnce()
  URL.revokeObjectURL(anchor.href)
})

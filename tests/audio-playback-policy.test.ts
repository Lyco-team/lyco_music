import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isCrossOriginMediaUrl, shouldBypassWebAudio } from '../apps/desktop/src/lib/audio-playback-policy'

describe('P1 audio playback policy', () => {
  it('detects cross-origin CDN audio URLs vs same-origin and local schemes', () => {
    const origin = 'https://music.lilyco42.top'
    expect(isCrossOriginMediaUrl('https://kw-lw.kuwo.cn/abc/track.mp3', origin)).toBe(true)
    expect(isCrossOriginMediaUrl('https://m701.music.126.net/song.mp3', origin)).toBe(true)
    expect(isCrossOriginMediaUrl('https://music.lilyco42.top/api/px?url=x', origin)).toBe(false)
    expect(isCrossOriginMediaUrl('/api/px?url=x', origin)).toBe(false)
    expect(isCrossOriginMediaUrl('blob:https://music.lilyco42.top/123', origin)).toBe(false)
    expect(isCrossOriginMediaUrl('data:audio/mpeg;base64,AAAA', origin)).toBe(false)
    expect(isCrossOriginMediaUrl('file:///tmp/a.mp3', origin)).toBe(false)
  })

  it('bypasses Web Audio for cross-origin browser streams without CORS and keeps Electron/same-origin enabled', () => {
    const origin = 'https://music.lilyco42.top'
    // Cross-origin Kuwo stream in web browser -> must degrade to native <audio>
    expect(shouldBypassWebAudio({
      url: 'https://kw-lw.kuwo.cn/0427/trackmedia/M5000042xMJj25gZVa.mp3',
      pageOrigin: origin,
      isElectron: false,
      crossOriginAttr: null,
    })).toBe(true)

    // Same-origin stream -> Web Audio allowed
    expect(shouldBypassWebAudio({
      url: 'https://music.lilyco42.top/media/local.mp3',
      pageOrigin: origin,
      isElectron: false,
      crossOriginAttr: null,
    })).toBe(false)

    // Electron desktop -> preserves Web Audio
    expect(shouldBypassWebAudio({
      url: 'https://kw-lw.kuwo.cn/0427/trackmedia/M5000042xMJj25gZVa.mp3',
      pageOrigin: origin,
      isElectron: true,
      crossOriginAttr: null,
    })).toBe(false)
  })
})

describe('P1 audio-graph gesture gating & lazy creation', () => {
  let ctxCount = 0

  beforeEach(() => {
    vi.resetModules()
    ctxCount = 0

    const FakeNode = () => ({
      connect: vi.fn(),
      disconnect: vi.fn(),
      gain: { value: 1, setTargetAtTime: vi.fn() },
      pan: { setTargetAtTime: vi.fn() },
      frequency: { value: 0, setTargetAtTime: vi.fn() },
      Q: { value: 1 },
      type: 'peaking',
    })

    class FakeAudioContext {
      state = 'running'
      currentTime = 0
      sampleRate = 44100
      destination = { channelCount: 2, maxChannelCount: 2, channelCountMode: 'explicit' }
      constructor() { ctxCount++ }
      createMediaElementSource = vi.fn(() => FakeNode())
      createBiquadFilter = vi.fn(() => FakeNode())
      createGain = vi.fn(() => FakeNode())
      createStereoPanner = vi.fn(() => FakeNode())
      createAnalyser = vi.fn(() => ({ ...FakeNode(), fftSize: 512, smoothingTimeConstant: 0.75 }))
      resume = vi.fn(async () => { this.state = 'running' })
      close = vi.fn(async () => { this.state = 'closed' })
    }

    vi.stubGlobal('window', {
      AudioContext: FakeAudioContext,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
    vi.stubGlobal('location', { origin: 'https://music.lilyco42.top' })
    vi.stubGlobal('navigator', { userActivation: { isActive: false, hasBeenActive: false } })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('never creates AudioContext on setMaxChannels(false), setReverb(0), setPanner(0), or before gesture', async () => {
    const graphMod = await import('../apps/desktop/src/lib/audio-graph')
    const fakeAudio = {
      src: 'https://music.lilyco42.top/test.mp3',
      currentSrc: 'https://music.lilyco42.top/test.mp3',
      crossOrigin: null,
    } as unknown as HTMLAudioElement

    graphMod.bindAudioElement(fakeAudio)
    expect(graphMod.setMaxChannels(false)).toBe(true)
    expect(graphMod.setReverb(0)).toBe(true)
    expect(graphMod.setPanner(0, 0.12)).toBe(true)
    expect(ctxCount).toBe(0)

    // Before user gesture, ensureGraph refuses to create suspended AudioContext
    expect(graphMod.ensureGraph()).toBeNull()
    expect(ctxCount).toBe(0)

    // After user gesture, same-origin audio CAN build graph
    graphMod.markAudioGestureUnlocked()
    const g = graphMod.ensureGraph()
    expect(g).not.toBeNull()
    expect(ctxCount).toBe(1)
    expect(graphMod.isElementAttachedToGraph(fakeAudio)).toBe(true)

    // Detach cleanly releases context
    graphMod.detachAudioGraph()
    expect(graphMod.graphReady()).toBe(false)
    expect(graphMod.isElementAttachedToGraph(fakeAudio)).toBe(false)
  })

  it('refuses to attach MediaElementAudioSource to cross-origin Kuwo audio even after gesture', async () => {
    const graphMod = await import('../apps/desktop/src/lib/audio-graph')
    const kuwoAudio = {
      src: 'https://kw-lw.kuwo.cn/0427/trackmedia/M5000042xMJj25gZVa.mp3',
      currentSrc: 'https://kw-lw.kuwo.cn/0427/trackmedia/M5000042xMJj25gZVa.mp3',
      crossOrigin: null,
    } as unknown as HTMLAudioElement

    graphMod.bindAudioElement(kuwoAudio)
    graphMod.markAudioGestureUnlocked()
    expect(graphMod.ensureGraph()).toBeNull()
    expect(ctxCount).toBe(0)
    expect(graphMod.graphFailure()).toContain('原生播放')
  })
})

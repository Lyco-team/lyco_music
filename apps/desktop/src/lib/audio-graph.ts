/**
 * Web Audio 图（桌面端/网页端）—— 均衡器 / 混响 / 环绕 / 频谱共用这一张图。
 *
 *   <audio> → 10 段 peaking → ┬→ dry ────────────┬→ panner → analyser → 扬声器
 *                            └→ convolver → wet ─┘
 *
 * 关键约束：
 *   1. 一个 <audio> 只能 createMediaElementSource 一次，且图一旦建立就无法拆回原元素；
 *   2. 用户未开启任何音效时绝不建图（含关闭 maxOutputChannels / reverb=0 / panner=0）；
 *   3. 浏览器里绝不在无用户手势前创建 AudioContext，避免 suspended 卡死 00:00；
 *   4. 跨域无 CORS 的音频（如酷我 CDN）严禁接入 MediaElementAudioSource，
 *      否则 Chrome 会输出全零静音 —— 必须降级为原生 <audio> 播放。
 */
import { ref } from 'vue'
import { shouldBypassWebAudio } from './audio-playback-policy'

export const EQ_BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const

export interface AudioGraph {
  ctx: AudioContext
  source: MediaElementAudioSourceNode
  filters: BiquadFilterNode[]
  /** 均衡器之后、混响之前 */
  eqTail: GainNode
  dry: GainNode
  wet: GainNode
  /** 混响支路上的卷积器，开启混响时才创建 */
  convolver: ConvolverNode | null
  panner: StereoPannerNode
  /** 环绕的自动摆动（LFO） */
  lfo: OscillatorNode | null
  lfoDepth: GainNode | null
  analyser: AnalyserNode
  /** 建图时 destination 的原始声道数，关掉「最大声道数」时要还原回去（2.6） */
  defaultChannelCount: number
}

let graph: AudioGraph | null = null
let failed = false
let boundEl: HTMLAudioElement | null = null
let attachedEl: HTMLAudioElement | null = null
let gestureUnlocked = false
let gestureHooksInstalled = false

let wantMaxChannels = false
let wantSinkId = ''

/** 建图失败或跨域降级原因（界面上如实显示，而不是假装开着） */
const failure = ref('')

function isElectronEnv(): boolean {
  return typeof window !== 'undefined' && Boolean((window as unknown as { lxmnNative?: unknown }).lxmnNative)
}

function browserHasActivation(): boolean {
  try {
    const ua = (navigator as Navigator & { userActivation?: { isActive?: boolean; hasBeenActive?: boolean } }).userActivation
    return Boolean(ua?.isActive || ua?.hasBeenActive)
  } catch {
    return false
  }
}

export function isAudioGestureUnlocked(): boolean {
  return isElectronEnv() || gestureUnlocked || browserHasActivation()
}

export function markAudioGestureUnlocked(): void {
  gestureUnlocked = true
  if (graph && graph.ctx.state === 'suspended') {
    void graph.ctx.resume().catch(() => undefined)
  }
}

/** 安装一次性手势解锁监听：浏览器里收到真实点击/按键后才允许激活 AudioContext */
export function installAudioGestureUnlock(): void {
  if (gestureHooksInstalled || typeof window === 'undefined') return
  gestureHooksInstalled = true
  const onGesture = (): void => {
    markAudioGestureUnlocked()
    if (!graph || graph.ctx.state === 'running') {
      window.removeEventListener('pointerdown', onGesture, true)
      window.removeEventListener('keydown', onGesture, true)
      window.removeEventListener('touchstart', onGesture, true)
    }
  }
  window.addEventListener('pointerdown', onGesture, { capture: true, passive: true })
  window.addEventListener('keydown', onGesture, { capture: true, passive: true })
  window.addEventListener('touchstart', onGesture, { capture: true, passive: true })
}

export function bindAudioElement(el: HTMLAudioElement | null): void {
  boundEl = el
}

export function isElementAttachedToGraph(el: HTMLAudioElement | null): boolean {
  return Boolean(el && graph && attachedEl === el)
}

/**
 * 释放当前 Web Audio 图（配合 AudioHost 重新挂载干净的原生 <audio> 使用）。
 * 跨域音频降级或 AudioContext 被策略挂起时调用，确保播放立即恢复且有声。
 */
export function detachAudioGraph(): void {
  const prev = graph
  graph = null
  attachedEl = null
  failed = false
  if (prev) {
    try { prev.lfo?.stop() } catch { /* ignore */ }
    try { prev.source.disconnect() } catch { /* ignore */ }
    void prev.ctx.close().catch(() => undefined)
  }
}

function isContextRunning(ctx: AudioContext): boolean {
  return ctx.state === 'running'
}

/** 播放前尝试恢复 AudioContext；返回 true 表示可正常出声，false 表示仍被策略挂起需降级原生 */
export async function resumeAudioGraph(): Promise<boolean> {
  if (!graph) return true
  if (isContextRunning(graph.ctx)) return true
  try {
    await Promise.race([
      graph.ctx.resume(),
      new Promise<void>((resolve) => setTimeout(resolve, 600)),
    ])
  } catch {
    return false
  }
  return graph ? isContextRunning(graph.ctx) : true
}

export function graphFailure(): string {
  return failure.value
}

export function graphReady(): boolean {
  return Boolean(graph)
}

export function ensureGraph(): AudioGraph | null {
  if (graph) return graph
  if (failed || !boundEl) return null

  const activeUrl = boundEl.currentSrc || boundEl.src || ''
  const pageOrigin = typeof location !== 'undefined' ? location.origin : ''
  if (shouldBypassWebAudio({
    url: activeUrl,
    pageOrigin,
    isElectron: isElectronEnv(),
    crossOriginAttr: boundEl.crossOrigin,
  })) {
    failure.value = '当前跨域音频使用原生播放以保证正常出声，暂不启用音效'
    return null
  }

  if (!isAudioGestureUnlocked()) {
    // 浏览器无用户手势时不提前建图，避免创建 suspended AudioContext 导致播放卡在 00:00
    return null
  }

  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) throw new Error('当前环境不支持 Web Audio')
    const ctx = new Ctor()
    const source = ctx.createMediaElementSource(boundEl)

    const filters = EQ_BANDS.map((freq, i) => {
      const f = ctx.createBiquadFilter()
      f.type = 'peaking'
      f.frequency.value = freq
      // 31/62Hz 用宽一点的 Q，否则低音会「嗡嗡」；高频收窄更精确
      f.Q.value = i < 2 ? 0.7 : 1.0
      f.gain.value = 0
      return f
    })
    const eqTail = ctx.createGain()
    const dry = ctx.createGain()
    const wet = ctx.createGain()
    const panner = ctx.createStereoPanner()
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 512
    analyser.smoothingTimeConstant = 0.75

    // source → 滤波器链 → eqTail
    let chain: AudioNode = source
    for (const f of filters) {
      chain.connect(f)
      chain = f
    }
    chain.connect(eqTail)

    // eqTail → dry → panner；混响支路稍后接（convolver 懒建）
    eqTail.connect(dry)
    dry.connect(panner)
    wet.gain.value = 0
    wet.connect(panner)
    panner.connect(analyser)
    analyser.connect(ctx.destination)

    graph = {
      ctx,
      source,
      filters,
      eqTail,
      dry,
      wet,
      convolver: null,
      panner,
      lfo: null,
      lfoDepth: null,
      analyser,
      defaultChannelCount: ctx.destination.channelCount,
    }
    attachedEl = boundEl
    failure.value = ''
    void ctx.resume().catch(() => undefined)
    // 建图之前就设过的意愿，现在补上
    applyChannelMode(graph)
    if (wantSinkId) applyGraphSink(graph, wantSinkId)
    return graph
  } catch (e) {
    failed = true
    failure.value = e instanceof Error ? e.message : String(e)
    console.warn('[lxmn] 音效不可用，已回退到直通播放：', e)
    graph = null
    attachedEl = null
    return null
  }
}

/** 频谱数据（3.20）。没建图时返回 null，调用方据此不画 */
export function getAnalyser(): AnalyserNode | null {
  return graph?.analyser ?? null
}

function buildImpulse(ctx: AudioContext, seconds: number): AudioBuffer {
  const rate = ctx.sampleRate
  const length = Math.max(1, Math.floor(rate * seconds))
  const buffer = ctx.createBuffer(2, length, rate)
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch)
    for (let i = 0; i < length; i++) {
      const t = i / length
      const decay = Math.pow(1 - t, 2.6)
      const jitter = ch === 0 ? 1 : 0.92
      data[i] = (Math.random() * 2 - 1) * decay * jitter
    }
  }
  return buffer
}

/** 混响强度 0..1（0 = 关闭）。未建图且关闭时不触发建图 */
export function setReverb(amount: number): boolean {
  const v = Math.max(0, Math.min(1, amount))
  if (v <= 0 && !graph) return true
  const g = ensureGraph()
  if (!g) return false
  if (v <= 0) {
    g.wet.gain.setTargetAtTime(0, g.ctx.currentTime, 0.05)
    if (g.convolver) {
      try { g.eqTail.disconnect(g.convolver) } catch { /* 已经断开 */ }
      g.convolver = null
    }
    g.dry.gain.setTargetAtTime(1, g.ctx.currentTime, 0.05)
    return true
  }
  if (!g.convolver) {
    const conv = g.ctx.createConvolver()
    conv.buffer = buildImpulse(g.ctx, 0.8 + v * 2.4)
    g.eqTail.connect(conv)
    conv.connect(g.wet)
    g.convolver = conv
  }
  g.wet.gain.setTargetAtTime(v * 0.75, g.ctx.currentTime, 0.05)
  g.dry.gain.setTargetAtTime(1 - v * 0.25, g.ctx.currentTime, 0.05)
  return true
}

/** 3D 环绕。未建图且关闭时不触发建图 */
export function setPanner(amount: number, speed: number): boolean {
  const depth = Math.max(0, Math.min(1, amount))
  const hz = Math.max(0.02, Math.min(2, speed))
  if (depth <= 0 && !graph) return true
  const g = ensureGraph()
  if (!g) return false
  if (depth <= 0) {
    if (g.lfo) {
      try { g.lfo.stop() } catch { /* 已停 */ }
      try { g.lfo.disconnect() } catch { /* 已断开 */ }
      g.lfo = null
      g.lfoDepth = null
    }
    g.panner.pan.setTargetAtTime(0, g.ctx.currentTime, 0.1)
    return true
  }
  if (!g.lfo) {
    const lfo = g.ctx.createOscillator()
    lfo.type = 'sine'
    const gain = g.ctx.createGain()
    lfo.connect(gain)
    gain.connect(g.panner.pan)
    lfo.start()
    g.lfo = lfo
    g.lfoDepth = gain
  }
  g.lfo.frequency.setTargetAtTime(hz, g.ctx.currentTime, 0.1)
  g.lfoDepth?.gain.setTargetAtTime(depth, g.ctx.currentTime, 0.1)
  return true
}

/* ---------------- 最大声道数输出（2.6） ---------------- */

function applyChannelMode(g: AudioGraph): boolean {
  const dest = g.ctx.destination
  const max = Math.max(1, dest.maxChannelCount || 2)
  try {
    if (wantMaxChannels) {
      dest.channelCount = max
      try { dest.channelCountMode = 'max' } catch { /* 固定 explicit 的实现 */ }
    } else {
      try { dest.channelCountMode = 'explicit' } catch { /* 同上 */ }
      dest.channelCount = Math.min(2, max)
    }
    return true
  } catch (e) {
    failure.value = e instanceof Error ? e.message : String(e)
    return false
  }
}

/**
 * 开关「最大声道数输出」。
 * 关闭且尚未建图时只记录意愿，绝不提前创建 AudioContext 劫持原生 <audio>。
 */
export function setMaxChannels(enable: boolean): boolean {
  wantMaxChannels = enable
  if (!enable && !graph) return true
  const g = ensureGraph()
  if (!g) return false
  return applyChannelMode(g)
}

/** 当前 destination 的声道情况，界面上如实显示 */
export function outputChannelInfo(): { max: number; current: number } | null {
  if (!graph) return null
  const dest = graph.ctx.destination
  return { max: Math.max(1, dest.maxChannelCount || 2), current: dest.channelCount }
}

/* ---------------- 输出设备（2.5 与上面的图共存） ---------------- */

function applyGraphSink(g: AudioGraph, deviceId: string): void {
  const ctx = g.ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> }
  if (typeof ctx.setSinkId !== 'function') return
  void ctx.setSinkId(deviceId || '').catch(() => { /* 设备失效，回落系统默认 */ })
}

/** 记录并应用输出设备；图还没建时只记录，等建图时补上 */
export function setOutputDevice(deviceId: string): void {
  wantSinkId = deviceId || ''
  if (graph) applyGraphSink(graph, wantSinkId)
}

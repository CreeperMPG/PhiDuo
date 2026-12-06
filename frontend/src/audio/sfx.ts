export type SfxKind = 'tap' | 'drag' | 'flick' | 'pause' | 'pauseBack' | 'resultAction'

const URLS: Record<SfxKind, string> = {
  tap: 'assets/sfx/tap_and_hold.ogg',
  drag: 'assets/sfx/drag.ogg',
  flick: 'assets/sfx/flick.ogg',
  pause: 'assets/sfx/pause.ogg',
  pauseBack: 'assets/result/sfx/pause-back.ogg',
  resultAction: 'assets/result/sfx/result-action.ogg',
}

type ResultTrack = 'EZ' | 'HD' | 'IN' | 'AT'
const RESULT_FADE_SECONDS = 0.35

/** 同一帧内重复触发同一音效的去重窗口（秒）。60fps 一帧 ≈ 16.7ms，取 8ms 只吃掉同帧重复 */
const DEDUP_WINDOW = 0.008

/**
 * 打击音效。AudioContext 必须在用户手势后创建，
 * 因此由“开始”按钮触发 unlock()；加载失败时静默降级。
 */
export class Sfx {
  muted = false
  private ctx: AudioContext | null = null
  /** 打击音专用总线：受「打击音效大小」设置控制（暂停音不跟着变） */
  private hitBus: GainNode | null = null
  private readonly buffers = new Map<SfxKind, AudioBuffer>()
  private readonly lastPlayed = new Map<SfxKind, number>()
  private readonly resultTracks = new Map<ResultTrack, Promise<AudioBuffer | null>>()
  private resultLoop: { source: AudioBufferSourceNode; gain: GainNode } | null = null
  private resultRequest = 0
  private baseUrl: string
  private loading: Promise<void> | null = null
  /** 打击音增益 0–2（设置面板里的「打击音效大小」，默认 100%） */
  private volumeValue = 1

  constructor(baseUrl = import.meta.env.BASE_URL) {
    this.baseUrl = baseUrl
  }

  get volume(): number {
    return this.volumeValue
  }

  set volume(value: number) {
    this.volumeValue = Math.max(0, Math.min(2, value))
    if (this.hitBus) this.hitBus.gain.value = this.volumeValue
  }

  /**
   * 估计的音频输出延迟（秒）：AudioContext 的渲染缓冲 + 设备输出缓冲。
   *
   * 自动演示会按这个值把打击音提前排进去，让声音在「听到的时刻」正好落在
   * 音符判定时刻，而不是再晚一个设备缓冲。没有音频上下文时返回 0。
   */
  get latency(): number {
    const ctx = this.ctx as (AudioContext & { outputLatency?: number }) | null
    if (!ctx) return 0
    const base = Number.isFinite(ctx.baseLatency) ? ctx.baseLatency : 0
    const out = Number.isFinite(ctx.outputLatency) ? Number(ctx.outputLatency) : 0
    return Math.max(0, Math.min(0.08, base + out))
  }

  async unlock(): Promise<void> {
    try {
      if (this.ctx) {
        if (this.ctx.state === 'suspended') await this.ctx.resume()
        return
      }
      const Ctor = window.AudioContext
      if (!Ctor) return
      const ctx = new Ctor()
      this.ctx = ctx

      const hitBus = ctx.createGain()
      hitBus.gain.value = this.volumeValue
      hitBus.connect(ctx.destination)
      this.hitBus = hitBus

      this.loading = this.loadBuffers(ctx)
      await this.loading
    } catch {
      // 没有音频设备（如无头浏览器）时静默降级
      this.ctx = null
      this.hitBus = null
    }
  }

  connectBlockMusicFilter(audio: HTMLAudioElement): { setBlocked: (blocked: boolean) => void; disconnect: () => void } | null {
    const ctx = this.ctx
    if (!ctx) return null
    const filter = ctx.createBiquadFilter()
    filter.type = 'lowpass'
    const dry = Math.min(22000, ctx.sampleRate / 2)
    filter.frequency.value = dry
    filter.Q.value = 0
    const source = ctx.createMediaElementSource(audio)
    const dryGain = ctx.createGain()
    const filteredGain = ctx.createGain()
    filteredGain.gain.value = 0
    source.connect(dryGain).connect(ctx.destination)
    source.connect(filter).connect(filteredGain).connect(ctx.destination)
    let enabled = false
    return {
      setBlocked: blocked => {
        if (blocked === enabled) return
        enabled = blocked
        const now = ctx.currentTime
        if (typeof filter.frequency.cancelAndHoldAtTime === 'function') {
          filter.frequency.cancelAndHoldAtTime(now)
        } else {
          const current = filter.frequency.value
          filter.frequency.cancelScheduledValues(now)
          filter.frequency.setValueAtTime(current, now)
        }
        dryGain.gain.cancelScheduledValues(now)
        filteredGain.gain.cancelScheduledValues(now)
        if (blocked) {
          dryGain.gain.setValueAtTime(0, now)
          filteredGain.gain.setValueAtTime(1, now)
          filter.frequency.linearRampToValueAtTime(1500, now + 0.1)
        } else {
          filter.frequency.linearRampToValueAtTime(dry, now + 0.1)
          dryGain.gain.setValueAtTime(1, now + 0.1)
          filteredGain.gain.setValueAtTime(0, now + 0.1)
        }
      },
      disconnect: () => {
        source.disconnect()
        filter.disconnect()
        dryGain.disconnect()
        filteredGain.disconnect()
      },
    }
  }

  private async loadBuffers(ctx: AudioContext): Promise<void> {
    await Promise.all(
      (Object.keys(URLS) as SfxKind[]).map(async (kind) => {
        const buffer = await this.decode(ctx, URLS[kind])
        if (buffer) this.buffers.set(kind, buffer)
      }),
    ).catch(() => undefined)
  }

  private async decode(ctx: AudioContext, path: string): Promise<AudioBuffer | null> {
    try {
      const response = await fetch(this.baseUrl + path)
      if (!response.ok) return null
      return await ctx.decodeAudioData(await response.arrayBuffer())
    } catch {
      return null
    }
  }

  prepareResultMusic(difficulty?: string): Promise<AudioBuffer | null> {
    const ctx = this.ctx
    if (!ctx) return Promise.resolve(null)
    const code = difficulty?.trim().toUpperCase()
    const track = code === 'EZ' || code === 'HD' || code === 'AT' ? code : 'IN'
    const cached = this.resultTracks.get(track)
    if (cached) return cached
    const load = this.decode(ctx, `assets/result/music/${track}.ogg`).then((buffer) => {
      if (!buffer) this.resultTracks.delete(track)
      return buffer
    })
    this.resultTracks.set(track, load)
    return load
  }

  async playResultMusic(difficulty?: string): Promise<void> {
    this.stopResultMusic()
    const request = this.resultRequest
    const ctx = this.ctx
    if (!ctx || this.muted) return
    const buffer = await this.prepareResultMusic(difficulty)
    if (!buffer || request !== this.resultRequest || ctx !== this.ctx) return
    const source = ctx.createBufferSource()
    const gain = ctx.createGain()
    source.buffer = buffer
    source.loop = true
    source.connect(gain)
    gain.connect(ctx.destination)
    source.onended = () => {
      source.disconnect()
      gain.disconnect()
    }
    source.start()
    this.resultLoop = { source, gain }
  }

  stopResultMusic(): void {
    this.resultRequest++
    const ctx = this.ctx
    const loop = this.resultLoop
    this.resultLoop = null
    if (!ctx || !loop) return
    const now = ctx.currentTime
    const end = ctx.state === 'running' ? now + RESULT_FADE_SECONDS : now
    loop.gain.gain.setValueAtTime(loop.gain.gain.value, now)
    loop.gain.gain.linearRampToValueAtTime(0, end)
    loop.source.stop(end)
  }

  play(kind: SfxKind): void {
    if (this.muted) return
    const ctx = this.ctx
    const buffer = this.buffers.get(kind)
    if (!ctx || !this.hitBus || !buffer) return

    // 上下文被挂起时（切后台、iOS 中断）先恢复，这一声直接跳过，
    // 否则声源会在挂起的时间轴上排队，恢复时一起炸开。
    if (ctx.state !== 'running') {
      void ctx.resume()
      return
    }

    // 同一帧里多个音符命中会重复触发同一个样本：
    // 叠加会削顶失真，错开一两毫秒又会相位干涉（听起来忽大忽小），所以去重。
    const now = ctx.currentTime
    const last = this.lastPlayed.get(kind) ?? -Infinity
    if (now - last < DEDUP_WINDOW) return
    this.lastPlayed.set(kind, now)

    const source = ctx.createBufferSource()
    source.buffer = buffer
    const gameplay = kind === 'tap' || kind === 'drag' || kind === 'flick'
    source.connect(gameplay ? this.hitBus : ctx.destination)
    source.start()
  }
}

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
  private readonly offsets = new Map<SfxKind, number>()
  // BufferSource is single-use. Keep ready-to-start voices off the input path.
  private readonly voices = new Map<SfxKind, AudioBufferSourceNode[]>()
  private readonly pendingHits = new Map<AudioBufferSourceNode, number>()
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
      const ctx = new Ctor({ latencyHint: 'interactive' })
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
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

  // Build one short repeating buffer up front. Seeking a media element every
  // 32 ms can starve its decoder, especially on mobile browsers.
  async prepareDestruction(url: string, at: number) {
    const ctx = this.ctx
    if (!ctx) return null
    try {
      const response = await fetch(url)
      if (!response.ok) return null
      const music = await ctx.decodeAudioData(await response.arrayBuffer())
      const rate = music.sampleRate
      const pitch = .75
      // The recorded repeats fall on 256-sample boundaries at 48 kHz.
      const lengths = [6, 6, 6, 7, 5, 7, 6, 7].map(blocks => Math.round(blocks * 256 * rate * pitch / 48000))
      const start = Math.round(at * rate)
      if (start < 0 || start + Math.max(...lengths) > music.length) return null
      const buffer = ctx.createBuffer(music.numberOfChannels, lengths.reduce((a, b) => a + b), rate)
      for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
        const samples = music.getChannelData(ch)
        const output = buffer.getChannelData(ch)
        let cursor = 0
        for (const length of lengths) {
          output.set(samples.subarray(start, start + length), cursor)
          cursor += length
        }
      }
      return buffer
    } catch {
      return null
    }
  }

  playDestruction(buffer: AudioBuffer, volume: number) {
    const ctx = this.ctx
    if (!ctx || ctx.state !== 'running') return null
    const source = ctx.createBufferSource()
    const gain = ctx.createGain()
    gain.gain.value = volume
    source.buffer = buffer
    source.loop = true
    source.playbackRate.value = .75
    source.connect(gain).connect(ctx.destination)
    source.start()
    return {
      gain,
      stop() {
        source.stop()
        source.disconnect()
        gain.disconnect()
      },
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
        if (!buffer) return
        this.buffers.set(kind, buffer)
        if (kind === 'tap' || kind === 'drag' || kind === 'flick') {
          const voices: AudioBufferSourceNode[] = []
          this.voices.set(kind, voices)
          for (let i = 0; i < 4; i++) voices.push(this.prepareVoice(ctx, buffer, voices))
          // 只跳过起音前的弱信号，保留 0.5ms 余量。更换素材后按实际采样率重算。
          let onset = Math.min(buffer.length, Math.floor(buffer.sampleRate * 0.012))
          for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
            const pcm = buffer.getChannelData(channel)
            for (let i = 0; i < onset; i++) {
              if (Math.abs(pcm[i]) >= 0.01) {
                onset = i
                break
              }
            }
          }
          if (onset < Math.floor(buffer.sampleRate * 0.012) && onset < buffer.length) {
            this.offsets.set(kind, Math.max(0, onset / buffer.sampleRate - 0.0005))
          }
        }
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

  cancelPendingHits(): void {
    if (!this.ctx) return
    const now = this.ctx.currentTime
    for (const [source, when] of this.pendingHits) {
      if (when > now) source.stop()
      this.pendingHits.delete(source)
    }
  }

  private prepareVoice(ctx: AudioContext, buffer: AudioBuffer, voices: AudioBufferSourceNode[]) {
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(this.hitBus!)
    source.onended = () => {
      this.pendingHits.delete(source)
      source.disconnect()
      if (voices.length < 4 && ctx === this.ctx && ctx.state !== 'closed') {
        voices.push(this.prepareVoice(ctx, buffer, voices))
      }
    }
    return source
  }

  play(kind: SfxKind, delay = 0): boolean {
    const ctx = this.ctx
    const buffer = this.buffers.get(kind)
    if (this.muted || !ctx || !this.hitBus || !buffer) return false
    if (ctx.state !== 'running') {
      void ctx.resume().catch(() => {})
      return false
    }

    const when = delay > 0 ? ctx.currentTime + delay : 0
    const voices = this.voices.get(kind)
    let source: AudioBufferSourceNode
    if (voices) {
      source = voices.pop() ?? this.prepareVoice(ctx, buffer, voices)
    } else {
      source = ctx.createBufferSource()
      source.buffer = buffer
      source.connect(ctx.destination)
      source.onended = () => {
        this.pendingHits.delete(source)
        source.disconnect()
      }
    }
    source.start(when, this.offsets.get(kind) ?? 0)
    if (delay > 0) this.pendingHits.set(source, when)
    return true
  }
}

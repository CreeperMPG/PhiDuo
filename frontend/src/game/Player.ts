import { TIMING } from '../core/constants.ts'
import { isBlockedByAreas } from '../core/blockArea.ts'
import { AutoplaySampler, JudgementSystem, createFrameSamples, resetFrameSamples } from '../core/judge.ts'
import type { JudgeResult, JudgeSample } from '../core/judge.ts'
import { Scene, type NoteState } from '../core/scene.ts'
import { LevelEvent } from './LevelEvent.ts'
import { Stats } from '../core/stats.ts'
import type { Chart } from '../core/types.ts'
import type { CanvasStage } from '../render/CanvasStage.ts'
import type { GameRenderer, HitFx, HitParticle } from '../render/GameRenderer.ts'
import type { PointerInput } from '../input/pointerInput.ts'
import type { Sfx } from '../audio/sfx.ts'

export type PlayState = 'intro' | 'playing' | 'outro' | 'ended'

const MAX_FX = 48
const MAX_PARTICLES = 320
/** 判定子步长：掉帧时按这个粒度补算（1/120 秒） */
const SUBSTEP = 1 / 120
/** 单帧最多补算多少个子步（防止长时间卡死后一次性算几千步） */
const MAX_SUBSTEPS = 16

/**
 * 播放器：时间推进 → 场景求值 → 判定 → 绘制。
 * 自动演示通过合成输入样本走同一条判定路径（技术总结 §8.9）。
 */
export class Player {
  private readonly stage: CanvasStage
  private readonly renderer: GameRenderer
  private readonly chart: Chart
  private readonly scene: Scene
  private event?: LevelEvent
  private deathAt = -1
  private resetEvent() {
    this.deathAt = -1
    const pack = this.renderer.effects
    const local = pack?.local
    this.event = local?.event?.kind === 'survival' ? new LevelEvent(local, local.event, this.chart.difficulty ?? 'IN', !!pack?.secondPhase) : undefined
    this.event?.update(0, this.stats)
  }
  private readonly stats: Stats
  private readonly sfx: Sfx | null
  private readonly input: PointerInput | null
  private readonly judge: JudgementSystem
  private readonly sampler = new AutoplaySampler()
  private readonly samples = createFrameSamples()
  private readonly results: JudgeResult[] = []

  /** true = 自动演示；false = 游玩模式，样本来自真实指针 */
  private auto = true
  get autoplay(): boolean { return this.auto }
  set autoplay(value: boolean) {
    if (this.auto === value) return
    this.cancelScheduledHits()
    this.auto = value
  }
  /** 暂停中（谱面钟冻结，仍继续绘制） */
  paused = false

  private fx: HitFx[] = []
  private particles: HitParticle[] = []
  private raf = 0
  private running = false
  private state: PlayState = 'intro'
  private startedAt = 0
  private pausedAt = 0
  private outbreakAt = 0
  private destructStart = -1
  private destructBuffer: AudioBuffer | null = null
  private destructLoop: ReturnType<Sfx['playDestruction']> = null

  private stopDestruction(): void {
    this.destructLoop?.stop()
    this.destructLoop = null
  }
  /** BGM：有音频时谱面钟以音频时间为准，避免长期漂移 */
  private bgm: HTMLAudioElement | null = null
  private bgmFilter: ReturnType<Sfx['connectBlockMusicFilter']> = null
  private bgmStarted = false
  /** 谱面相对音频的延迟（秒） */
  private delaySeconds = 0
  private playbackSpeed: number
  private musicVolume = 1
  private judgeDelaySeconds = 0
  /** 音频总时长（秒）；0 = 未知/不可用。用来把结束时间延伸到音乐末尾 */
  private audioDuration = 0
  /** 音乐比谱面先结束时的续播锚点：谱面钟（-1 = 还没结束） */
  private audioEndedClock = -1
  /** 音频结束那一刻的墙钟，用来继续推进谱面钟 */
  private audioEndedAt = 0
  private lastNow = 0
  private clock = 0
  /** 已判定到的谱面钟（子步推进用） */
  private judgedClock = 0
  private fps = 60
  private readonly scheduledHits = new Set<NoteState>()
  private sfxCursor = 0
  /** 恢复倒计时剩余秒数（0 = 没有倒计时） */
  private resumeCountdown = 0
  /** 倒计时开始时刻（墙钟毫秒） */
  private resumeStartedAt = 0
  private resumeTarget: number | null = null
  private resumeAudioPending = false

  onEnd: ((player: Player) => void) | null = null
  /** 播放状态变化回调（intro → playing → outro → ended），用于刷新依赖状态的界面 */
  onStateChange: ((player: Player) => void) | null = null

  constructor(
    stage: CanvasStage,
    renderer: GameRenderer,
    chart: Chart,
    sfx: Sfx | null,
    input: PointerInput | null = null,
    playbackSpeed = 1,
    fixedScrollSpeed = false,
  ) {
    this.stage = stage
    this.renderer = renderer
    this.chart = chart
    this.sfx = sfx
    this.input = input
    this.playbackSpeed = playbackSpeed
    this.judge = new JudgementSystem(playbackSpeed)
    this.scene = new Scene(chart, fixedScrollSpeed ? 1 / playbackSpeed : 1)
    this.stats = new Stats(chart.totalNotes)
    this.scene.setViewport(stage.width, stage.height)
  }

  get speed(): number { return this.playbackSpeed }

  changeSpeed(speed: number): void {
    if (speed === this.playbackSpeed || this.state === 'ended' || this.state === 'outro') return
    const now = this.paused ? this.pausedAt : performance.now()
    if (this.state === 'playing') {
      const elapsed = now - this.startedAt - TIMING.intro * 1000
      this.startedAt += elapsed * (1 - this.playbackSpeed / speed)
      if (this.audioEndedClock >= 0) {
        this.audioEndedClock += (now - this.audioEndedAt) / 1000 * this.playbackSpeed
        this.audioEndedAt = now
      }
    }
    this.cancelScheduledHits()
    this.playbackSpeed = this.judge.playbackSpeed = speed
    if (this.bgm) {
      this.bgm.defaultPlaybackRate = speed
      this.bgm.playbackRate = speed
    }
  }

  get playState(): PlayState {
    return this.state
  }

  /** 播放状态只经这里修改，保证状态变化能被外部同步（如顶栏按钮可用性） */
  private setState(next: PlayState): void {
    if (this.state === next) return
    this.state = next
    this.onStateChange?.(this)
  }

  press(sample: JudgeSample, time: number): boolean {
    if (!this.running || this.autoplay || this.paused || this.state !== 'playing'
      || this.resumeTarget !== null || this.resumeCountdown > 0) return false

    // 正延迟已由输入队列等待，负延迟沿用判定钟偏移。扣除事件排队时间，
    // 不再把等到下一帧的时间算作玩家的 Late。
    const now = performance.now()
    const bgm = this.bgm
    const hasClock = bgm && this.bgmStarted && !bgm.ended && !bgm.seeking
      && bgm.readyState >= 2 && this.audioEndedClock < 0
    const queueTime = time > 0 && time <= now && now - time < 1000 ? now - time : 0
    const clock = hasClock
      ? bgm.currentTime - this.delaySeconds - this.chart.offset
      : this.clock + (now - this.lastNow) / 1000 * this.playbackSpeed
    const at = clock + (Math.min(0, this.judgeDelaySeconds) - queueTime / 1000) * this.playbackSpeed
    this.results.length = 0
    this.judge.press(this.scene, at, sample, this.stats, this.results)
    if (this.results.length) this.consumeResults(now)
    return true
  }

  blocksPointer(x: number, y: number): boolean {
    return !this.autoplay && this.state === 'playing' && !this.paused && this.resumeTarget === null
      && isBlockedByAreas(this.scene.blockAreas, x, y, this.stage.height)
  }

  get statsView(): Stats {
    return this.stats
  }

  /** 当前是否挂着 BGM */
  get hasAudio(): boolean {
    return this.bgm !== null
  }

  /**
   * 设置 BGM 与谱面延迟。
   * @param url 音频地址（null = 无声播放）
   * @param delayMs 谱面相对音频的延迟（毫秒，正数表示谱面比音频晚出现）
   */
  setAudio(url: string | null, delayMs = 0): void {
    this.stopBgm()
    this.delaySeconds = delayMs / 1000
    this.audioDuration = 0
    this.audioEndedClock = -1
    this.audioEndedAt = 0
    if (!url) {
      this.bgm = null
      return
    }
    const audio = new Audio()
    audio.preservesPitch = false
    // Media resource selection can reset playbackRate to defaultPlaybackRate.
    audio.defaultPlaybackRate = this.playbackSpeed
    audio.volume = this.musicVolume
    audio.src = url
    audio.preload = 'auto'
    audio.addEventListener('error', () => {
      // 音频坏了就退化成纯谱面播放，不影响判定
      if (this.bgm === audio) this.bgm = null
    })
    const captureDuration = (): void => {
      if (this.bgm !== audio) return
      this.audioDuration =
        Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0
    }
    audio.addEventListener('loadedmetadata', captureDuration)
    audio.addEventListener('durationchange', captureDuration)
    this.bgm = audio
    const destructAt = this.renderer.effects?.local?.hud?.destructAt
    if (destructAt !== undefined && this.sfx) {
      // The recorded crash repeats the music roughly one beat pair before the freeze.
      void this.sfx.prepareDestruction(url, destructAt - .375).then(buffer => {
        if (this.bgm === audio) this.destructBuffer = buffer
      })
    }
    this.bgmFilter = this.chart.blockAreas?.length ? this.sfx?.connectBlockMusicFilter(audio) ?? null : null
  }

  /** 本局实际结束时间（谱面钟口径）：谱面最后一个要素与音乐末尾取较晚者 */
  get endTime(): number {
    const musicEnd = this.audioDuration - this.delaySeconds - this.chart.offset
    return Math.max(this.chart.duration, musicEnd)
  }

  /**
   * 运行中调整音频延迟（设置面板里改）。
   * 谱面钟保持连续：改完立刻把音频拖到「当前谱面位置 + 新延迟」，
   * 这样暂停中调整不会让判定/画面跳变。
   */
  setDelayMs(delayMs: number): void {
    const seconds = delayMs / 1000
    if (Math.abs(seconds - this.delaySeconds) < 1e-9) return
    this.delaySeconds = seconds
    if (this.bgm && this.bgmStarted && this.state === 'playing') {
      this.bgm.currentTime = Math.max(0, this.clock + seconds + this.chart.offset)
    }
  }

  setMusicVolume(volume: number): void {
    if (volume === this.musicVolume) return
    this.musicVolume = volume
    if (this.destructLoop) this.destructLoop.gain.gain.value = volume
    if (this.bgm && this.resumeCountdown <= 0) this.bgm.volume = volume
  }

  setJudgeDelayMs(delayMs: number): void {
    const seconds = delayMs / 1000
    if (seconds === this.judgeDelaySeconds) return
    this.cancelScheduledHits()
    this.judgeDelaySeconds = seconds
    if (this.input) {
      this.input.reset()
      this.input.delayMs = Math.max(0, delayMs)
    }
  }

  private stopBgm(): void {
    this.stopDestruction()
    this.destructBuffer = null
    this.bgmFilter?.disconnect()
    this.bgmFilter = null
    if (!this.bgm) return
    this.bgm.pause()
    this.bgm.currentTime = 0
    this.bgm = null
    this.bgmStarted = false
  }

  /** 进入 playing 时启动音频（浏览器要求用户手势后才能播，这里由「开始」按钮触发） */
  private startBgm(time = Math.max(0, this.delaySeconds + this.chart.offset), volume = this.musicVolume): void {
    if (!this.bgm || this.bgmStarted) return
    this.bgmStarted = true
    this.bgm.playbackRate = this.playbackSpeed
    this.bgm.volume = volume
    this.bgm.currentTime = time
    void this.bgm.play().catch(() => {
      // 自动播放被拦或解码失败：退化成无声
      this.bgmStarted = false
    })
  }

  /** 调试用：当前谱面钟 */
  get debugClock(): number {
    return this.clock
  }

  /** 调试用：读取当前场景状态 */
  get debugScene(): Scene {
    return this.scene
  }

  /**
   * 调试用：只把场景求值到指定谱面钟并重绘一帧，**不跑判定**。
   * 用于几何审计（长条三段位置、音符可见性等），比 debugSeek 快两个数量级。
   */
  debugRender(clock: number): void {
    this.stop()
    this.clock = clock
    this.setState('playing')
    this.scene.evaluate(clock)
    this.scene.evaluateBlockAreas(clock)
    this.render(performance.now())
    this.stage.present()
  }

  /**
   * 调试用：快进到指定谱面钟并渲染一帧（用于和参考录像逐帧比对）。
   * 会用固定步长把 0→clock 的判定跑一遍，因此 HUD/已结算状态和真实播放一致。
   */
  debugSeek(clock: number): void {
    this.stop()
    this.scene.reset()
    this.stats.reset()
    this.resetEvent()
    this.judge.reset()
    this.sampler.reset()
    this.results.length = 0
    this.fx = []

    const step = 1 / 120
    for (let t = 0; t < clock; t += step) {
      this.scene.evaluate(t)
      resetFrameSamples(this.samples)
      this.sampler.collect(this.scene, t, 0.02, this.samples)
      this.results.length = 0
      this.judge.update(this.scene, t, this.stats, this.results, this.samples)
      this.event?.update(t, this.stats)
    }

    this.clock = clock
    this.setState('playing')
    this.scene.evaluate(clock)
    this.scene.evaluateBlockAreas(clock)
    this.render(performance.now())
    this.stage.present()
  }

  start(): void {
    this.stop()
    this.scene.reset()
    this.scene.setViewport(this.stage.width, this.stage.height)
    this.stats.reset()
    this.resetEvent()
    this.judge.reset()
    this.sampler.reset()
    this.input?.reset()
    this.results.length = 0
    this.fx = []
    this.particles = []
    this.clock = 0
    this.fps = 60
    this.destructStart = -1
    this.setState('intro')
    this.bgmStarted = false
    this.judgedClock = 0
    this.audioEndedClock = -1
    this.audioEndedAt = 0
    this.resumeCountdown = 0
    this.resumeTarget = null
    this.resumeAudioPending = false
    this.sfxCursor = 0
    if (this.bgm) {
      this.bgm.pause()
      this.bgm.currentTime = 0
      this.bgm.volume = this.musicVolume
    }
    const now = performance.now()
    this.startedAt = now
    this.lastNow = now
    this.running = true
    this.raf = requestAnimationFrame(this.loop)
  }

  /** 停止主循环；同时暂停 BGM（退出/换谱/重开都不能让音乐继续放） */
  stop(): void {
    this.cancelScheduledHits()
    this.running = false
    if (this.raf !== 0) cancelAnimationFrame(this.raf)
    this.raf = 0
    this.stopDestruction()
    this.bgm?.pause()
    this.bgmFilter?.setBlocked(false)
  }

  /** 暂停：谱面钟冻结，画面继续绘制（便于显示暂停遮罩） */
  pause(): void {
    if (this.deathAt >= 0) return
    if (this.paused || this.state === 'ended') return
    this.cancelScheduledHits()
    this.paused = true
    if (this.judgeDelaySeconds > 0) this.input?.reset()
    this.pausedAt = performance.now()
    this.stopDestruction()
    this.bgm?.pause()
    this.bgmFilter?.setBlocked(false)
    this.sfx?.play('pause')
  }

  /**
   * 继续：谱面与音乐回退 resumeRewind 秒，随后播放 resumeCountdown 秒倒计时。
   * 倒计时期间画面保持压暗、音乐从 0 渐入；最后 1 秒压暗渐隐。
   */
  resume(): void {
    if (!this.paused) return
    const now = performance.now()
    const pausedFor = now - this.pausedAt
    this.pausedAt = 0
    this.paused = false

    if (this.state === 'playing') {
      this.rewindForResume(now)
    } else {
      // 开场和结尾在倒计时期间保持暂停位置。
      const deferred = pausedFor + (TIMING.resumeCountdown - this.resumeCountdown) * 1000
      this.startedAt += deferred
      if (this.audioEndedClock >= 0) this.audioEndedAt += deferred
    }
    this.resumeStartedAt = now
    this.resumeCountdown = TIMING.resumeCountdown
  }

  /**
   * 保留暂停时的谱面位置，倒计时从该位置之前三秒开始。
   * 回退跨过音频零点时，由墙钟推进到音频可以开始的位置。
   */
  private rewindForResume(now: number): void {
    this.resumeTarget ??= this.clock
    const target = this.resumeTarget - TIMING.resumeRewind * this.playbackSpeed
    this.destructStart = -1
    this.clock = target
    this.audioEndedClock = -1
    this.resumeAudioPending = false
    const bgm = this.bgm
    if (bgm) {
      const audioTarget = target + this.delaySeconds + this.chart.offset
      this.bgmStarted = false
      bgm.volume = 0
      if (audioTarget < 0) {
        bgm.currentTime = 0
        this.resumeAudioPending = true
      } else if (!Number.isFinite(bgm.duration) || audioTarget < bgm.duration) {
        this.startBgm(audioTarget, 0)
      }
    }
    // 无音频时靠墙钟推进：把起始时间对齐到新的谱面钟
    this.startedAt = now - (TIMING.intro + (target + this.chart.offset) / this.playbackSpeed) * 1000
  }

  /** 倒计时推进：前 2 秒音乐从 0 渐入到 100%，最后 1 秒压暗渐隐 */
  private updateResumeCountdown(now: number): void {
    if (this.resumeCountdown <= 0) return
    // rAF 的时间戳可能略早于本帧点击事件读取的 performance.now()。
    const elapsed = Math.max(0, (now - this.resumeStartedAt) / 1000)
    this.resumeCountdown = Math.max(0, TIMING.resumeCountdown - elapsed)
    if (this.bgm) {
      this.bgm.volume =
        this.musicVolume * (this.resumeCountdown <= 0 ? 1 : Math.min(1, elapsed / TIMING.resumeFadeIn))
    }
  }

  /** 恢复倒计时剩余秒数（0 = 无倒计时） */
  get resumeRemaining(): number {
    return this.resumeCountdown
  }

  /** 倒计时期间的压暗系数：剩余 > 1 秒时全暗，最后一秒线性恢复到 0 */
  get resumeDim(): number {
    return Math.min(1, this.resumeCountdown)
  }

  togglePause(): void {
    if (this.paused) this.resume()
    else this.pause()
  }

  resize(): void {
    this.scene.setViewport(this.stage.width, this.stage.height)
    this.scene.evaluateBlockAreas(this.clock)
    // 播放结束后主循环已停止，尺寸变化需要手动重绘最后一帧
    if (!this.running) {
      this.scene.evaluate(this.clock)
      this.render(performance.now())
      this.stage.present()
    }
  }

  private readonly loop = (now: number): void => {
    if (!this.running) return
    const dt = Math.max(1e-4, Math.min(0.25, (now - this.lastNow) / 1000))
    this.lastNow = now
    this.fps = this.fps * 0.92 + (1 / dt) * 0.08

    this.update(now)
    this.render(now)
    this.stage.present()

    if (this.running && this.state !== 'ended') {
      this.raf = requestAnimationFrame(this.loop)
    } else {
      this.running = false
      this.raf = 0
    }
  }

  private update(now: number): void {
    if (this.deathAt >= 0) {
      const age = (now - this.deathAt) / 1000
      if (this.bgm) this.bgm.volume = this.musicVolume * Math.max(0, 1 - age)
      if (age >= 1.5) {
        this.bgm?.pause()
        this.setState('ended')
        this.onEnd?.(this)
      }
      return
    }
    // 暂停：谱面钟、判定、特效计时全部冻结
    if (this.paused) {
      this.lastNow = now
      return
    }
    this.updateResumeCountdown(now)
    if (this.resumeCountdown > 0 && this.resumeTarget === null) return
    const elapsed = (now - this.startedAt) / 1000

    if (this.state === 'intro') {
      this.clock = 0
      if (elapsed >= TIMING.intro) {
        this.setState('playing')
        this.startBgm()
      }
    }

    if (this.state === 'playing') {
      // 有音频时以音频时间为准（长期不漂移）；音频没加载好就退回墙钟
      let audioTime: number | null = null
      const bgm = this.bgm
      const wallClock = (elapsed - TIMING.intro) * this.playbackSpeed - this.chart.offset
      const wallAudioTime = wallClock + this.delaySeconds + this.chart.offset
      if (bgm && this.resumeAudioPending && wallAudioTime >= 0) {
        this.resumeAudioPending = false
        if (!Number.isFinite(bgm.duration) || wallAudioTime < bgm.duration) {
          this.startBgm(wallAudioTime, bgm.volume)
        }
      }
      if (bgm && this.bgmStarted && bgm.readyState >= 2 && !bgm.seeking) {
        if (bgm.ended || this.audioEndedClock >= 0) {
          // 音乐比谱面短：音频播完后由墙钟把谱面钟继续推到结尾
          if (this.audioEndedClock < 0) {
            this.audioEndedClock = bgm.duration - this.delaySeconds - this.chart.offset
            this.audioEndedAt = now
          }
          audioTime = this.audioEndedClock + this.delaySeconds + this.chart.offset + (now - this.audioEndedAt) / 1000 * this.playbackSpeed
        } else {
          audioTime = bgm.currentTime
        }
      }
      this.clock =
        audioTime !== null
          ? audioTime - this.delaySeconds - this.chart.offset
          : wallClock
      // 结束时间 = max(谱面最后一个要素, 音乐末尾)：音乐还没放完就不能提前结算
      const hud = this.renderer.effects?.local?.hud
      if (hud?.endAlert && hud.destructAt !== undefined && (this.destructStart >= 0 || this.clock >= hud.destructAt)) {
        if (this.destructStart < 0) {
          this.destructStart = elapsed
          if (this.destructBuffer) {
            this.destructLoop = this.sfx?.playDestruction(this.destructBuffer, this.musicVolume) ?? null
          }
          if (this.destructLoop) bgm?.pause()
          else if (bgm) bgm.playbackRate = .75
        }
        this.clock = hud.destructAt
        if (elapsed - this.destructStart >= 2.85) {
          this.stopDestruction()
          bgm?.pause()
          this.setState('ended')
          window.alert(hud.endAlert)
          this.onEnd?.(this)
          return
        }
      } else if (this.clock >= this.endTime) {
        this.clock = this.endTime
        this.setState('outro')
        this.outbreakAt = elapsed
      }
    }

    if (this.state === 'outro' && elapsed - this.outbreakAt >= TIMING.outro) {
      this.setState('ended')
      this.bgm?.pause()
      this.onEnd?.(this)
    }

    const target = this.clock
    this.scene.evaluateBlockAreas(target)
    if (this.state !== 'playing' && this.state !== 'outro') {
      if (this.judgeDelaySeconds > 0) this.input?.reset()
      this.scene.evaluate(target)
      this.judgedClock = target
      this.pruneFx(now)
      this.pruneParticles(now)
      return
    }

    // 恢复倒计时：只预览画面（音符照常按时间摆位），不判定、不改任何状态；
    // 已经被判定过的音符保持 settled，因此不会重新出现。
    if (this.resumeTarget !== null) {
      if (this.resumeCountdown > 0 || target < this.resumeTarget) {
        if (this.judgeDelaySeconds > 0) this.input?.reset()
        this.scene.evaluate(target, false)
        this.pruneFx(now)
        this.pruneParticles(now)
        return
      }
      this.resumeTarget = null
    }

    // 自动播放按固定时间步长推进：掉帧（一帧跨了上百毫秒）时拆成多个子步，
    // 保证每个音符最多只差 1/120 秒被判到。
    // 否则自动演示会因单帧跨度过大而把音符判成 Good / Miss。
    // A negative input offset uses an earlier chart time. Keep the
    // judgement cursor behind the visual cursor so misses use that time too.
    const advance = this.autoplay ? 0 : Math.min(0, this.judgeDelaySeconds)
    const outroElapsed = this.state === 'outro' ? elapsed - this.outbreakAt : 0
    const judgeTarget = Math.min(target, target + (advance + outroElapsed) * this.playbackSpeed)
    const span = judgeTarget - this.judgedClock
    const steps = !this.autoplay ? 1 : Math.min(MAX_SUBSTEPS, Math.max(1, Math.ceil(Math.abs(span) / (SUBSTEP * this.playbackSpeed))))
    const stepSeconds = span / steps
    if (!this.autoplay) {
      resetFrameSamples(this.samples)
      this.input?.collect(this.samples, now, performance.now())
    }
    this.bgmFilter?.setBlocked(this.state === 'playing' && !this.autoplay && (this.input?.hasBlockedTouch ?? false))
    for (let i = 1; i <= steps; i++) {
      const c = this.judgedClock + stepSeconds * i
      this.scene.evaluate(c)
      if (this.autoplay) {
        resetFrameSamples(this.samples)
        // 自动演示：每个子步都合成一次输入样本
        const lead = Math.min(0.04, Math.max(0.004, Math.abs(stepSeconds) * 0.5))
        this.sampler.collect(this.scene, c, lead, this.samples)
      }
      this.results.length = 0
      // 手动输入每个画面帧匹配、评分一次，只有自动演示使用子步。
      this.judge.update(this.scene, c, this.stats, this.results, this.samples)
      this.event?.update(c, this.stats)
      if (this.event?.failed) {
        this.deathAt = now
        this.cancelScheduledHits()
        this.input?.reset()
        this.setState('outro')
        return
      }
      if (this.results.length > 0) this.consumeResults(now)
    }
    this.scheduleHits(judgeTarget)
    this.judgedClock = judgeTarget
    if (judgeTarget !== target) this.scene.evaluate(target, false)

    this.pruneFx(now)
    this.pruneParticles(now)
  }

  private cancelScheduledHits(): void {
    this.sfx?.cancelPendingHits()
    this.scheduledHits.clear()
  }

  // 手动只预排已经锁定的 Drag/Flick，不预测点击。额外预留约两帧给音频线程精确定时。
  private scheduleHits(clock: number): void {
    if (!this.sfx) return
    const latency = this.sfx.latency
    const notes = this.scene.notes
    while (this.sfxCursor < notes.length && notes[this.sfxCursor].time < clock) this.sfxCursor++
    for (let i = this.sfxCursor; i < notes.length; i++) {
      const note = notes[i]
      const delay = (note.time - clock) / this.playbackSpeed - latency
      if (delay > 2 / 60) break
      if (note.settled || note.holding || this.scheduledHits.has(note)) continue
      if (!this.autoplay && !note.locked) continue
      const kind = note.kind === 'hold' ? 'tap' : note.kind
      if (this.sfx.play(kind, delay)) this.scheduledHits.add(note)
    }
  }

  private consumeResults(now: number): void {
    for (const result of this.results) {
      const scheduled = this.scheduledHits.delete(result.note)
      // Bad / Miss 既没有命中特效，也没有打击音效（只有真正击中 P/G 才有声音）
      if (result.grade === 'bad' || result.grade === 'miss') continue

      // 判定成功立即提交音频，随后再分配特效和粒子。
      if (!scheduled && !result.pulse && (result.note.kind !== 'hold' || result.head)) {
        this.sfx?.play(result.note.kind === 'hold' ? 'tap' : result.note.kind)
      }

      const tint = result.grade === 'perfect' ? 'perfect' : 'good'
      if (this.fx.length >= MAX_FX) this.fx.shift()
      this.fx.push({
        // 用判定结果里记下的位置：提前命中时就是点击那一刻音符的位置
        x: result.x,
        y: result.y,
        tint,
        start: now,
        duration: TIMING.hitFxDuration,
      })

      // 所有命中特效（含 Hold 按住脉冲）走同一套渲染：默认都带粒子
      this.spawnParticles(result.x, result.y, tint, now)
    }
  }

  private pruneFx(now: number): void {
    if (this.fx.length === 0) return
    let write = 0
    for (let read = 0; read < this.fx.length; read++) {
      const item = this.fx[read]
      if (now - item.start < item.duration * 1000) {
        this.fx[write++] = item
      }
    }
    this.fx.length = write
  }

  /** 命中时喷出小方块粒子 */
  private spawnParticles(x: number, y: number, tint: HitFx['tint'], now: number): void {
    const count = tint === 'perfect' ? 4 : 3
    for (let i = 0; i < count; i++) {
      if (this.particles.length >= MAX_PARTICLES) this.particles.shift()
      const angle = Math.random() * Math.PI * 2
      const distance = 185 + Math.random() * 80
      this.particles.push({
        x,
        y,
        offsetX: Math.cos(angle) * distance,
        offsetY: Math.sin(angle) * distance,
        tint,
        start: now,
      })
    }
  }

  private pruneParticles(now: number): void {
    if (this.particles.length === 0) return
    let write = 0
    for (let read = 0; read < this.particles.length; read++) {
      const item = this.particles[read]
      if (now - item.start < TIMING.hitFxDuration * 1000) {
        this.particles[write++] = item
      }
    }
    this.particles.length = write
  }

  private render(now: number): void {
    this.stage.beginFrame()
    // 暂停时冻结开场动画的时间轴
    const resumeDelay = this.resumeTarget === null ? this.resumeCountdown : 0
    const elapsed = ((this.paused ? this.pausedAt : performance.now()) - this.startedAt) / 1000 + resumeDelay
    this.renderer.draw(this.stage, {
      scene: this.scene,
      stats: this.stats,
      chart: this.chart,
      clock: this.clock,
      effectElapsed: this.destructStart < 0 ? 0 : Math.max(0, elapsed - this.destructStart),
      duration: this.endTime,
      introTime: elapsed,
      deathTime: this.deathAt < 0 ? undefined : (now - this.deathAt) / 1000,
      survival: this.event,
      outroTime: this.state === 'outro' && this.deathAt < 0 ? Math.max(0, elapsed - this.outbreakAt) : 0,
      realtime: now,
      fx: this.fx,
      particles: this.particles,
      blockedTouches: this.input?.activePointers && !this.renderer.weakenBlockArea
        ? this.input?.getBlockedTouches() ?? []
        : [],
      fps: this.fps,
      state: this.state,
      autoplay: this.autoplay,
      finished: this.state === 'ended',
      paused: this.paused,
      resumeCountdown: this.resumeCountdown,
      resumeDim: this.resumeDim,
    })
  }
}

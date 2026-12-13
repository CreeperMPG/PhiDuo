import { Fireworks } from './Fireworks.ts'
import { blockAppearance, sampleTrack, type EffectPack, type LocalEffects } from '../core/effectPack.ts'
import { LevelEffects } from './LevelEffects.ts'
import { DEFAULT_DIFFICULTY_LABEL, LAYOUT, TIMING } from '../core/constants.ts'
import type { Scene, NoteState } from '../core/scene.ts'
import type { Stats } from '../core/stats.ts'
import type { Chart } from '../core/types.ts'
import type { BlockAreaPose } from '../core/blockArea.ts'
import { BlockAreaEffect, traceBlockArea } from './BlockAreaEffect.ts'
import type { CanvasStage } from './CanvasStage.ts'
import type { Assets, SimpleNoteKind, HitFxTint, Texture } from './assets.ts'
import { COLORS, FONT_STACK } from './theme.ts'

/** 身体贴图单次 drawImage 允许的最大目标高度；再大浏览器会静默丢弃这次绘制 */
const MAX_BODY_PX = 12000
const BLOCK_HUD_OVERLAY_ALPHA = 0.25

/** 左上角暂停按钮的二次确认窗口（毫秒） */
export const PAUSE_ARM_MS = 1600

export interface HitFx {
  x: number
  y: number
  /** 按判定结果染色：Perfect 金 / Good 蓝 */
  tint: HitFxTint
  /** 生成时刻（performance.now 毫秒） */
  start: number
  duration: number
}

/** 命中粒子：正放的小方块沿随机方向飞出，尺寸先增后减、透明度线性衰减 */
export interface HitParticle {
  x: number
  y: number
  /** 终点相对命中点的位移，以特效素材像素为单位。 */
  offsetX: number
  offsetY: number
  tint: HitFxTint
  start: number
}

export interface FrameView {
  scene: Scene
  stats: Stats
  chart: Chart
  /** 谱面钟（秒） */
  clock: number
  /** 本局结束时间（秒）：谱面末尾与音乐末尾取较晚者 */
  duration: number
  /** 播放开始后经过的秒数（开场动画用） */
  introTime: number
  /** 曲终后经过的秒数。 */
  effectElapsed?: number
  outroTime: number
  deathTime?: number
  survival?: import('../game/LevelEvent.ts').LevelEvent
  /** 墙钟毫秒，用于特效动画 */
  realtime: number
  fx: readonly HitFx[]
  particles: readonly HitParticle[]
  blockedTouches: ReadonlyArray<{ id: number; x: number; y: number }>
  fps: number
  state: string
  autoplay: boolean
  /** 已播放完毕，绘制结算覆盖层 */
  finished: boolean
  /** 暂停中 */
  paused: boolean
  /** 暂停恢复倒计时剩余秒数（0 = 不显示） */
  resumeCountdown: number
  /** 倒计时期间的压暗系数 0..1 */
  resumeDim: number
}

/** Hold 三段贴图：头 / 身体 / 尾 */

/** 把绘制限制在给定矩形内（避免贴图透明留白/抗锯齿溢出到相邻段） */
function drawClipped(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  draw: () => void,
): void {
  if (w <= 0 || h <= 0) return
  ctx.save()
  ctx.beginPath()
  ctx.rect(x, y, w, h)
  ctx.clip()
  draw()
  ctx.restore()
}

/** 缓动：easeOutSine / easeInSine（输入自动夹到 0–1） */
function easeOutSine(t: number): number {
  const x = t < 0 ? 0 : t > 1 ? 1 : t
  return Math.sin((x * Math.PI) / 2)
}

function easeInSine(t: number): number {
  const x = t < 0 ? 0 : t > 1 ? 1 : t
  return 1 - Math.cos((x * Math.PI) / 2)
}

/**
 * 表现层：只读场景状态与统计结果画到逻辑画布上。
 * 不修改判定结果，也不认识“时间”。
 */
export class GameRenderer {
  backgroundDim = 0.75
  weakenBlockArea = false
  private blockMask: HTMLCanvasElement | null = null
  effects?: EffectPack
  private levelEffects: LevelEffects | null | undefined
  private blockEffect: BlockAreaEffect | null | undefined
  private readonly assets: Assets
  private gradient: CanvasGradient | null = null
  private gradientKey = ''
  /** 预渲染好的模糊背景（低分辨率，每帧拉伸绘制） */
  private background: HTMLCanvasElement | null = null
  private backgroundUrl = ''
  private backgroundRequest = 0
  /** 左上角暂停按钮的“二次确认”截止时间（墙钟毫秒，0 = 未激活） */
  private pauseArmUntil = 0
  /** 左上角暂停按钮的命中圆（逻辑坐标） */
  private pauseButton = { x: 0, y: 0, radius: 0, active: false }

  constructor(assets: Assets) {
    this.assets = assets
  }

  invalidate(): void {
    this.gradient = null
    this.gradientKey = ''
  }

  draw(stage: CanvasStage, view: FrameView): void {
    const ctx = stage.layerCtx
    const W = stage.width
    const H = stage.height
    const intro = view.state === 'intro'

    const local = this.prepareEffects(stage)
    const showArt = local?.scene?.showIllustration !== false
      && !(local?.hideBackground !== undefined && view.clock >= local.hideBackground)
    this.drawBackground(ctx, W, H, showArt)
    if (view.finished) return
    const mask = view.survival?.backgroundShade ?? this.levelEffects?.backgroundMask(this.effects, view.clock)
    if (mask && !intro) {
      ctx.fillStyle = `rgba(0,0,0,${mask})`
      ctx.fillRect(0, 0, W, H)
    }
    if (view.survival) this.drawSurvival(ctx, W, H, view.survival)
    if (local) this.levelEffects?.drawParticles(ctx, W, H, view.clock)
    const appearance = blockAppearance(local?.scene, this.weakenBlockArea || !stage.gl)
    if (local?.hud?.explosion !== undefined && !intro) this.drawChapterBackdrop(ctx, W, H, view.clock, local)
    let overlay = ctx
    if (view.outroTime < TIMING.outroHud) {
      if (!intro && appearance.reduced && appearance.opacity > 0) {
        this.drawBlockAreas(ctx, W, H, view, appearance.opacity)
      }
      this.drawLines(ctx, H, view)
      if (!intro) {
        this.drawNotes(ctx, W, H, view)
        this.drawHitFx(ctx, W, view)
        this.drawParticles(ctx, W, view)
      }
      const foregroundHud = local?.scene?.foregroundHud && stage.hudCtx
      if (!foregroundHud) this.drawHud(ctx, W, H, view)
      const blocks = !intro && !appearance.reduced && appearance.opacity > 0 && this.drawFullBlockAreas(ctx, W, H, view, stage)
      if (this.effects && stage.gl && !intro) {
        if (this.levelEffects?.draw(stage, this.effects, view.clock, blocks, appearance.opacity, view.effectElapsed) && stage.hudCtx) overlay = stage.hudCtx
      }
      if (foregroundHud) {
        overlay = foregroundHud
        this.drawHud(overlay, W, H, view)
      } else if (blocks && stage.hudCtx) {
        overlay = stage.hudCtx
        overlay.save()
        overlay.globalAlpha = BLOCK_HUD_OVERLAY_ALPHA
        this.drawHud(overlay, W, H, view)
        overlay.restore()
      }
    }
    if (view.survival?.flash) {
      overlay.save()
      overlay.fillStyle = `rgba(146,248,255,${view.survival.flash})`
      overlay.fillRect(0, 0, W, H)
      overlay.restore()
    }
    if (view.deathTime !== undefined) {
      const age = view.deathTime
      overlay.save()
      overlay.fillStyle = '#ff1010'
      overlay.globalAlpha = Math.min(1, age * 18) * Math.max(0, 1 - age / .85)
      overlay.fillRect(0, 0, W, H)
      overlay.fillStyle = '#000'
      overlay.globalAlpha = Math.max(0, Math.min(1, (age - .12) / .88))
      overlay.fillRect(0, 0, W, H)
      overlay.restore()
    }
    if (view.paused) this.drawPaused(overlay, W, H)
    if (!view.paused && view.resumeCountdown > 0) this.drawResume(overlay, W, H, view)
  }

  private drawFullBlockAreas(ctx: CanvasRenderingContext2D, W: number, H: number, view: FrameView, stage: CanvasStage): boolean {
    if (this.weakenBlockArea || !stage.gl) return false
    if (this.blockEffect === undefined && !view.scene.blockAreas.length && !view.blockedTouches.length) return false
    if (this.blockEffect === undefined) this.blockEffect = BlockAreaEffect.create(stage.gl)
    return this.blockEffect?.draw(
      ctx, W, H, view.scene.blockAreas, view.clock, view.blockedTouches,
      stage.offsetX, stage.offsetY, () => stage.beginEffect(),
      view.realtime,
    ) ?? false
  }

  private drawBlockAreas(ctx: CanvasRenderingContext2D, W: number, H: number, view: FrameView, opacity: number): void {
    const areas = view.scene.blockAreas
    if (!areas.length) return
    const active = areas.filter(area => area.active)
    if (active.length === areas.length) {
      this.drawBlockAreaMask(ctx, W, H, active, 0.5632 * opacity)
    } else {
      this.drawBlockAreaMask(ctx, W, H, areas, 0.16 * opacity)
      if (active.length) this.drawBlockAreaMask(ctx, W, H, active, 0.48 * opacity)
    }
  }

  private drawBlockAreaMask(
    ctx: CanvasRenderingContext2D,
    W: number,
    H: number,
    areas: readonly BlockAreaPose[],
    alpha: number,
    color = '#e43943',
  ): void {
    const normal = new Path2D()
    const inverted: Path2D[] = []
    for (const area of areas) {
      if (area.subtract) {
        const path = new Path2D()
        traceBlockArea(path, area)
        inverted.push(path)
      } else {
        traceBlockArea(normal, area)
      }
    }

    ctx.save()
    ctx.globalAlpha = alpha
    if (inverted.length === 0) {
      ctx.fillStyle = color
      ctx.fill(normal)
    } else {
      const scale = Math.min(1, 768 / Math.max(W, H))
      const canvas = this.blockMask ??= document.createElement('canvas')
      const width = Math.ceil(W * scale)
      const height = Math.ceil(H * scale)
      if (canvas.width !== width) canvas.width = width
      if (canvas.height !== height) canvas.height = height
      const mask = canvas.getContext('2d')!
      mask.setTransform(width / W, 0, 0, height / H, 0, 0)
      mask.clearRect(0, 0, W, H)
      mask.globalCompositeOperation = 'source-over'
      mask.fillStyle = '#fff'
      mask.fill(normal)
      mask.globalCompositeOperation = 'xor'
      for (const path of inverted) mask.fill(path)

      mask.globalCompositeOperation = 'source-in'
      mask.fillStyle = color
      mask.fillRect(0, 0, W, H)
      ctx.drawImage(canvas, 0, 0, W, H)
    }
    ctx.restore()
  }

  /** 恢复倒计时：压暗画面（最后一秒渐隐）+ 中间只显示数字 */
  private drawResume(
    ctx: CanvasRenderingContext2D,
    W: number,
    H: number,
    view: FrameView,
  ): void {
    const L = H / LAYOUT.lineUnitDivisor
    ctx.save()
    ctx.fillStyle = `rgba(4, 5, 12, ${0.62 * view.resumeDim})`
    ctx.fillRect(0, 0, W, H)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = COLORS.hud
    ctx.font = `700 ${2.4 * L}px ${FONT_STACK}`
    ctx.fillText(String(Math.max(1, Math.ceil(view.resumeCountdown))), W / 2, H / 2)
    ctx.restore()
  }

  private drawSurvival(ctx: CanvasRenderingContext2D, w: number, h: number, gauge: NonNullable<FrameView['survival']>) {
    if (gauge.progress <= 0 && !gauge.locked) return
    const hp = gauge.displayed ** 2
    const half = hp * w * (w/h >= 1.7778 ? 1.1115 : .96593 + .25882*h/w) / 2
    // The source tile spans 1920 units across 27 repeats at 1080 units high.
    // The mask is rotated, but its children are counter-rotated.
    const pitch = 1920 / 27 * h / 1080
    const offset = (gauge.stripes * h) % pitch
    const p = gauge.progress
    const color = gauge.locked ? '#40f3ff' : `rgb(${255*(1-p*(1-gauge.red))},${255*(1-p)},${255*(1-p)})`
    ctx.save()
    ctx.translate(w/2, h/2)
    ctx.rotate(Math.PI/12)
    const height = w+h
    ctx.fillStyle = color
    ctx.globalAlpha = gauge.locked ? .5 : .1 + .5*(1-hp)**2
    ctx.save()
    ctx.beginPath()
    ctx.rect(-half,-height/2,2*half,height)
    ctx.clip()
    ctx.fillRect(-half,-height/2,2*half,height)
    ctx.rotate(-Math.PI/12)
    ctx.transform(1, 0, -Math.tan(Math.PI/12), 1, offset, 0)
    ctx.fillStyle = '#000'
    ctx.globalAlpha *= 128 / 255
    const span = Math.ceil((w/2 + h*.15) / pitch) + 1
    ctx.beginPath()
    for (let i = -span; i <= span; i++) ctx.rect(i*pitch,-h/2,pitch/3,h)
    ctx.fill()
    ctx.restore()
    for (const side of [-1,1]) {
      const edge = side*half
      const extent = side * 100 * h / 1080
      const glow = ctx.createLinearGradient(edge,0,edge+extent,0)
      glow.addColorStop(0,color)
      glow.addColorStop(.5,'rgba(108,108,108,.76)')
      glow.addColorStop(1,'transparent')
      ctx.fillStyle = glow
      ctx.globalAlpha = .3*Math.min(49*hp,1-hp)
      ctx.fillRect(edge,-height/2,extent,height)
    }
    ctx.restore()
    if (gauge.coverAlpha > 0) {
      ctx.save()
      ctx.globalAlpha = gauge.coverAlpha
      ctx.fillStyle = '#000'
      ctx.fillRect(0,0,w,h)
      ctx.restore()
    }
  }

  private drawPaused(ctx: CanvasRenderingContext2D, W: number, H: number): void {
    ctx.save()
    ctx.fillStyle = 'rgba(4, 5, 12, 0.62)'
    ctx.fillRect(0, 0, W, H)
    ctx.restore()
  }

  /** 左上角暂停按钮：开启二次确认窗口 */
  armPause(durationMs: number): void {
    this.pauseArmUntil = performance.now() + durationMs
  }

  /** 取消二次确认窗口 */
  clearPauseArm(): void {
    this.pauseArmUntil = 0
  }

  /** 二次确认窗口是否还开着 */
  get pauseArmed(): boolean {
    return this.pauseArmUntil > 0 && performance.now() < this.pauseArmUntil
  }

  /** 左上角暂停按钮的命中测试（逻辑画布坐标） */
  pauseButtonAt(x: number, y: number): boolean {
    const button = this.pauseButton
    if (!button.active) return false
    const dx = x - button.x
    const dy = y - button.y
    return dx * dx + dy * dy <= button.radius * button.radius
  }

  private fireworks?: Fireworks

  private drawChapterBackdrop(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, fx: LocalEffects) {
    const hud = fx.hud!
    const flash = hud.explosion!
    this.fireworks ??= new Fireworks()
    this.fireworks.draw(ctx, w, h, t, hud.closeCornerUITime, flash, hud.stop ?? flash + 16)
  }

  private prepareEffects(stage: CanvasStage) {
    if (!this.effects || !stage.gl) return undefined
    if (this.levelEffects === undefined) this.levelEffects = LevelEffects.create(stage.gl)
    this.levelEffects?.prepare(this.effects)
    return this.levelEffects?.hasLocal(this.effects) ? this.effects.local : undefined
  }

  /** 未载入谱面时的静态画面 */
  drawStageBackground(stage: CanvasStage): void {
    const local = this.effects?.local?.scene ? this.prepareEffects(stage) : undefined
    this.drawBackground(stage.layerCtx, stage.width, stage.height, local?.scene?.showIllustration !== false)
  }

  /**
   * 设置背景曲绘：预渲染一张低分辨率的模糊底图，
   * 每帧只做一次拉伸贴图（实时 filter:blur 在这个尺寸上太贵）。
   */
  async setBackground(url: string | null): Promise<void> {
    if (url === this.backgroundUrl && this.background) return
    const request = ++this.backgroundRequest
    this.backgroundUrl = url ?? ''
    this.background = null
    if (!url) return

    try {
      const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image()
        img.onload = () => resolve(img)
        img.onerror = () => reject(new Error('曲绘加载失败'))
        img.src = url
      })
      if (this.backgroundRequest !== request) return

      const width = 360
      const height = Math.max(1, Math.round((width * image.naturalHeight) / image.naturalWidth))
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      // 原版加载预模糊曲绘。导入原图时，在缓存尺寸上近似其模糊程度。
      const blurRadius = 10
      const bleed = blurRadius * 3
      const coverScale = Math.max((width + 2 * bleed) / image.naturalWidth, (height + 2 * bleed) / image.naturalHeight)
      const drawWidth = image.naturalWidth * coverScale
      const drawHeight = image.naturalHeight * coverScale
      ctx.filter = `blur(${blurRadius}px)`
      ctx.drawImage(image, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight)
      this.background = canvas
    } catch {
      // 曲绘不可用时使用默认背景。
    }
  }

  private drawBackground(ctx: CanvasRenderingContext2D, W: number, H: number, showArt = true): void {
    if (!showArt) {
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, W, H)
      return
    }
    const key = `${W}x${H}`
    if (!this.gradient || this.gradientKey !== key) {
      const gradient = ctx.createLinearGradient(0, 0, W * 0.35, H)
      gradient.addColorStop(0, COLORS.bgTop)
      gradient.addColorStop(1, COLORS.bgBottom)
      this.gradient = gradient
      this.gradientKey = key
    }
    ctx.fillStyle = this.gradient
    ctx.fillRect(0, 0, W, H)

    if (this.background) {
      // 曲绘铺满画面后，按设置叠加黑色遮罩。
      const bg = this.background
      const canvasAspect = W / H
      const bgAspect = bg.width / bg.height
      let dw = W
      let dh = H
      let dx = 0
      let dy = 0
      if (bgAspect > canvasAspect) {
        dw = H * bgAspect
        dx = (W - dw) / 2
      } else {
        dh = W / bgAspect
        dy = (H - dh) / 2
      }
      ctx.save()
      ctx.imageSmoothingEnabled = true
      ctx.drawImage(bg, dx, dy, dw, dh)
      ctx.fillStyle = `rgba(0, 0, 0, ${this.backgroundDim})`
      ctx.fillRect(0, 0, W, H)
      ctx.restore()
      return
    }

    const glow = ctx.createRadialGradient(W / 2, H * 0.5, 0, W / 2, H * 0.5, H * 0.7)
    glow.addColorStop(0, COLORS.bgGlow)
    glow.addColorStop(1, 'rgba(0,0,0,0)')
    ctx.fillStyle = glow
    ctx.fillRect(0, 0, W, H)
  }

  private drawLines(ctx: CanvasRenderingContext2D, H: number, view: FrameView): void {
    // 线长 5.76H、线宽 0.0075H（真机参数）
    const length = H * LAYOUT.lineLength
    const intro = view.state === 'intro'
    const progress = intro
      ? easeInSine(view.introTime / TIMING.intro)
      : 1 - easeInSine(view.outroTime / TIMING.outroHud)
    const visibleLength = length * progress
    const thickness = H * LAYOUT.lineThickness
    const color =
      view.stats.lineState === 'ap'
        ? COLORS.lineAp
        : view.stats.lineState === 'fc'
          ? COLORS.lineFc
          : COLORS.lineNormal

    if (intro && view.scene.lines.every(line => line.alpha <= 0.002)) {
      // 谱面第一帧的线可能全透明，开场仍用中线提示即将开始。
      ctx.save()
      ctx.translate(view.scene.width / 2, H / 2)
      ctx.fillStyle = color
      ctx.fillRect(-visibleLength / 2, -thickness / 2, visibleLength, thickness)
      ctx.restore()
      return
    }

    for (const line of view.scene.lines) {
      if (line.alpha <= 0.002) continue
      ctx.save()
      ctx.globalAlpha = line.alpha
      ctx.translate(line.x, line.y)
      ctx.rotate(line.angle)
      // 真机的判定线就是一条干净的实线，没有光晕
      ctx.fillStyle = color
      ctx.fillRect(-visibleLength / 2, -thickness / 2, visibleLength, thickness)
      ctx.restore()
    }
  }

  private drawNotes(ctx: CanvasRenderingContext2D, W: number, H: number, view: FrameView): void {
    const notes = view.scene.notes

    // Hold 正序：后出现的盖住先出现的
    for (let i = 0; i < notes.length; i++) {
      const note = notes[i]
      if (note.kind !== 'hold') continue
      if (!this.isDrawable(note)) continue
      this.drawHold(ctx, note, W, H, view.clock)
    }

    // 其余逆序：靠近判定线的盖在上面
    for (const kind of ['drag', 'tap', 'flick']) {
      for (let i = notes.length - 1; i >= 0; i--) {
        const note = notes[i]
        if (note.kind !== kind || !this.isDrawable(note)) continue
        this.drawSimpleNote(ctx, note, W)
      }
    }
  }

  private isDrawable(note: NoteState): boolean {
    if (!note.visible || note.alpha <= 0.004) return false
    // 已结算但仍要显示的两种情况：Miss 的 Hold（变暗）、Bad 的 Tap（暗红闪烁）
    if (note.settled) {
      if (note.kind === 'hold') return note.grade === 'miss'
      if (note.kind === 'tap') return note.grade === 'bad'
      return false
    }
    return true
  }

  private drawSimpleNote(ctx: CanvasRenderingContext2D, note: NoteState, W: number): void {
    const pair = this.assets.notes[note.kind as SimpleNoteKind]
    const tex = note.multi ? pair.mh : pair.normal
    // _mh 贴图带外扩留白：按实体宽度归一，保证两种形态一样大
    const width = (W * LAYOUT.noteSize) / tex.bodyRatioX
    const height = (width * tex.height) / tex.width

    // Tap 判 Bad：换成暗红贴图（位置已由场景冻结）
    const badTap = note.kind === 'tap' && note.grade === 'bad'

    ctx.save()
    ctx.translate(note.x, note.y)
    ctx.rotate(note.angle)
    ctx.globalAlpha = note.alpha
    if (badTap) {
      const bad = this.assets.tapBad
      const badHeight = (width * bad.height) / bad.width
      ctx.drawImage(bad.canvas, -width / 2, -badHeight / 2, width, badHeight)
      ctx.restore()
      return
    }
    ctx.drawImage(tex.image, -width / 2, -height / 2, width, height)
    ctx.restore()
  }

  private drawHold(ctx: CanvasRenderingContext2D, note: NoteState, W: number, H: number, clock: number): void {
    const parts = this.assets.hold
    const head = note.multi ? parts.headMh : parts.head
    const body = note.multi ? parts.bodyMh : parts.body
    const end = parts.end

    const baseWidth = W * LAYOUT.noteSize
    // 头判定点到尾判定点的距离：η × holdSeconds（官方公式 d = η·t_H·1.875/BPM）。
    // 注意不是线速积分：Hold 的 speed 字段就是尾判时刻的速度倍率。
    const total = note.holdFloorLength * LAYOUT.scrollUnit * H
    // 判定线速度为 0 的段落里，Hold 的首尾滚动位置相同（holdFloorLength = 0），
    // 整条会被压成一个点、并且正好停在判定线上。真机这里不画东西，
    // 硬画头部/尾部会变成压在判定线上的一条细线，所以直接跳过。
    if (total <= 1) return

    // 三段按各自的“实体宽度”归一，保证头/身/尾一样宽
    const headWidth = baseWidth / head.bodyRatioX
    const bodyWidth = baseWidth / body.bodyRatioX
    const endWidth = baseWidth / end.bodyRatioX
    // 贴图整图高度（可能带透明留白，_mh 的头部下面就有 35% 空白）
    const headImageH = (headWidth * head.height) / head.width
    const endImageH = (endWidth * end.height) / end.width
    // 可见部分的实际高度
    const headHeight = headImageH * head.visibleHeight
    const endHeight = endImageH * end.visibleHeight
    // 可见部分顶部在整图中的偏移
    const headTopInset = headImageH * head.visibleTop
    const endTopInset = endImageH * end.visibleTop
    // 绘制时让“可见部分”正好以判定点/尾判定点为中心
    const headDrawY = -headTopInset - headHeight / 2
    const endDrawY = -total - endTopInset - endHeight / 2

    // 判定线在本音符局部坐标里的纵坐标（正 = 音符还在线前方）。
    // 头部越过判定线后 d 变负，尾巴会逐渐靠向判定线：
    // 剩余长度 = total + d，body 贴图按这个长度重新拉伸（而不是固定长度被裁掉），
    // 这样渐变永远是从尾巴（半透明）到判定线（实心）。
    const lineY = note.distance
    const approaching = clock < note.time
    const headBehindLine = lineY < -LAYOUT.floorPositionEpsilon * LAYOUT.scrollUnit * H
    const showHead = approaching && !headBehindLine
    if (clock >= note.time + note.holdSeconds) return

    ctx.save()
    ctx.translate(note.x, note.y)
    ctx.rotate(note.angle)
    ctx.globalAlpha = note.alpha
    if (approaching && headBehindLine) {
      const tailTop = endDrawY + endTopInset
      const visibleHeight = lineY - tailTop
      if (visibleHeight <= 0) {
        ctx.restore()
        return
      }
      const width = Math.max(bodyWidth, endWidth)
      ctx.beginPath()
      ctx.rect(-width / 2, tailTop, width, visibleHeight)
      ctx.clip()
    }

    const bodyTop = -total + endHeight / 2
    const bodyBottom = showHead ? -headHeight / 2 : lineY
    this.drawHoldBody(ctx, body, bodyWidth, bodyTop, bodyBottom, note, W, H)

    // 2. 头：可见部分以判定点为中心
    const headBoxY = headDrawY + headTopInset
    if (showHead) {
      drawClipped(ctx, -headWidth / 2, headBoxY, headWidth, headHeight, () => {
        ctx.drawImage(head.image, -headWidth / 2, headDrawY, headWidth, headImageH)
      })
    }

    // 3. 尾：可见部分以尾判定点为中心
    const endBoxY = endDrawY + endTopInset
    drawClipped(ctx, -endWidth / 2, endBoxY, endWidth, endHeight, () => {
      ctx.drawImage(end.image, -endWidth / 2, endDrawY, endWidth, endImageH)
    })

    // 审计钩子：记录三段实际绘制区间，供 scripts/audit-holds.mjs 校验“首尾相接”
    const audit = (window as unknown as Record<string, unknown>).__holdAudit as
      | Array<Record<string, unknown>>
      | undefined
    if (audit) {
      audit.push({
        id: note.id,
        multi: note.multi,
        above: note.above,
        total: +total.toFixed(3),
        lineY: +lineY.toFixed(3),
        showHead,
        showEnd: true,
        headTop: +(headDrawY + headTopInset).toFixed(3),
        headBottom: +(headDrawY + headTopInset + headHeight).toFixed(3),
        headW: +headWidth.toFixed(3),
        bodyTop: +bodyTop.toFixed(3),
        bodyBottom: +bodyBottom.toFixed(3),
        bodyW: +bodyWidth.toFixed(3),
        endTop: +endBoxY.toFixed(3),
        endBottom: +(endBoxY + endHeight).toFixed(3),
        endW: +endWidth.toFixed(3),
        headImgH: +headImageH.toFixed(3),
        headRatioX: +head.bodyRatioX.toFixed(4),
        bodyRatioX: +body.bodyRatioX.toFixed(4),
        endRatioX: +end.bodyRatioX.toFixed(4),
        visibleTopH: +head.visibleTop.toFixed(4),
        visibleHeightH: +head.visibleHeight.toFixed(4),
      })
    }

    // 调试：把三段各自的实际区域框出来（window.__debugHold = true）
    if ((window as unknown as Record<string, unknown>).__debugHold) {
      ctx.globalAlpha = 1
      ctx.lineWidth = 1.2
      // 头
      ctx.strokeStyle = '#ff3b30'
      ctx.strokeRect(-headWidth / 2, headDrawY + headTopInset, headWidth, headHeight)
      // 身体
      ctx.strokeStyle = '#34c759'
      ctx.strokeRect(-bodyWidth / 2, bodyTop, bodyWidth, bodyBottom - bodyTop)
      // 尾
      ctx.strokeStyle = '#0a84ff'
      {
        ctx.strokeRect(-endWidth / 2, endDrawY + endTopInset, endWidth, endHeight)
      }
    }

    ctx.restore()
  }

  /**
   * 身体贴图。
   * - 普通长度：整段一次拉伸（渐变完整，也最便宜）；
   * - 超长（η 极大的 gimmick 条，长度可能上百万像素）：浏览器会静默丢弃那么大的
   *   drawImage，所以只画「屏幕实际覆盖到的那一段」，源图按同样比例取子区间，
   *   视觉上和整段拉伸一致。
   */
  private drawHoldBody(
    ctx: CanvasRenderingContext2D,
    body: Texture,
    width: number,
    bodyTop: number,
    bodyBottom: number,
    note: NoteState,
    W: number,
    H: number,
  ): void {
    const bodyHeight = bodyBottom - bodyTop
    if (bodyHeight <= 0.5) return

    if (bodyHeight <= MAX_BODY_PX) {
      drawClipped(ctx, -width / 2, bodyTop, width, bodyHeight, () => {
        ctx.drawImage(body.image, -width / 2, bodyTop, width, bodyHeight)
      })
      return
    }

    // 画布四角反变换到音符局部坐标 → 屏幕在局部坐标系里覆盖的 y 区间。
    // 注意不能拿「头部」当锚：长条过线后头部会掉到屏幕外很远，可见的身体贴着判定线。
    const cos = Math.cos(note.angle)
    const sin = Math.sin(note.angle)
    let minY = Infinity
    let maxY = -Infinity
    const corners: Array<[number, number]> = [
      [0, 0],
      [W, 0],
      [0, H],
      [W, H],
    ]
    for (const [sx, sy] of corners) {
      const dx = sx - note.x
      const dy = sy - note.y
      const ly = -dx * sin + dy * cos
      if (ly < minY) minY = ly
      if (ly > maxY) maxY = ly
    }

    const pad = H * 0.5
    const sliceTop = Math.max(bodyTop, minY - pad)
    const sliceBottom = Math.min(bodyBottom, maxY + pad)
    const sliceHeight = sliceBottom - sliceTop
    if (sliceHeight <= 0.5) return

    const srcY = ((sliceTop - bodyTop) / bodyHeight) * body.height
    const srcHeight = (sliceHeight / bodyHeight) * body.height
    drawClipped(ctx, -width / 2, sliceTop, width, sliceHeight, () => {
      // 先平移到切片上端再画：身体总长可能是上百万像素，过大的局部坐标同样会被丢弃
      ctx.translate(0, sliceTop)
      ctx.drawImage(body.image, 0, srcY, body.width, srcHeight, -width / 2, 0, width, sliceHeight)
      ctx.translate(0, -sliceTop)
    })
  }

  private drawHitFx(ctx: CanvasRenderingContext2D, W: number, view: FrameView): void {
    if (view.fx.length === 0) return
    const tex = this.assets.hitFx
    const frameW = tex.width / this.assets.hitFxCols
    const frameH = tex.height / this.assets.hitFxRows
    const totalFrames = this.assets.hitFxCols * this.assets.hitFxRows
    const scale = W * LAYOUT.hitFxUnit
    const width = frameW * scale
    const height = frameH * scale

    ctx.save()
    // 用 source-over 而不是 lighter：叠加发光会把颜色加白（#feffa9 → 纯白），
    // 这样多帧/多个特效重叠时也能保持染色。
    ctx.globalCompositeOperation = 'source-over'
    for (const fx of view.fx) {
      const progress = (view.realtime - fx.start) / 1000 / fx.duration
      if (progress < 0 || progress >= 1) continue
      const frame = Math.min(totalFrames - 1, Math.floor(progress * totalFrames))
      const col = frame % this.assets.hitFxCols
      const row = Math.floor(frame / this.assets.hitFxCols)
      // 按判定结果取染色版本（白色原图 + source-in，alpha 保持不变）
      const sheet = this.assets.hitFxTinted[fx.tint]

      ctx.save()
      ctx.translate(fx.x, fx.y)
      // 真机的打击特效是屏幕对齐的（不跟随判定线旋转），这里不加 rotate
      ctx.globalAlpha = 0.7 * (1 - progress * 0.85)
      ctx.drawImage(
        sheet,
        col * frameW,
        row * frameH,
        frameW,
        frameH,
        -width / 2,
        -height / 2,
        width,
        height,
      )
      ctx.restore()
    }
    ctx.restore()
  }

  /** 命中粒子：正放的小方块沿随机方向飞出 */
  private drawParticles(ctx: CanvasRenderingContext2D, W: number, view: FrameView): void {
    if (view.particles.length === 0) return
    const scale = W * LAYOUT.hitFxUnit
    for (const particle of view.particles) {
      const progress = (view.realtime - particle.start) / (TIMING.hitFxDuration * 1000)
      if (progress < 0 || progress >= 1) continue

      // 距离缓动 9t/(8t+1)：起步极快、之后迅速收尾（与参考实现一致）
      const eased = (9 * progress) / (8 * progress + 1)
      const x = particle.x + particle.offsetX * eased * scale
      const y = particle.y + particle.offsetY * eased * scale
      // 方块先变大，再缩小。
      const curve =
        ((0.2078 * progress - 1.6524) * progress + 1.6399) * progress + 0.4988
      const size = 30 * curve * scale

      ctx.save()
      ctx.globalAlpha = 1 - progress
      ctx.fillStyle = particle.tint === 'perfect' ? '#ffeca0' : '#b4e1ff'
      // 正放：不旋转
      ctx.fillRect(x - size / 2, y - size / 2, size, size)
      ctx.restore()
    }
  }

  /** 左上角无边框暂停按钮：点一次亮圈，圈还在时再点一次才暂停 */
  private drawPauseButton(ctx: CanvasRenderingContext2D, L: number, view: FrameView): void {
    // 与 HUD 的其它元素（右上角分数等）保持同一可见性：暂停遮罩下、恢复倒计时、
    // 结尾转场都照常绘制，HUD 整体滑入滑出时图标也跟着走。
    // 是否可点单独控制：暂停界面和结尾转场不再接受点击。
    const interactive = !view.paused && view.state !== 'outro'

    const iconH = 0.66 * L
    const barW = 0.184 * L
    const barGap = 0.194 * L
    const iconW = barW * 2 + barGap
    const cx = 0.63 * L + iconW / 2
    const cy = 0.70 * L + iconH / 2

    // 二次确认窗口：透明圆包裹按钮，出现时淡入、最后 220ms 淡出
    const remaining = this.pauseArmUntil - view.realtime
    if (!view.paused && remaining > 0) {
      const elapsed = PAUSE_ARM_MS - remaining
      const alpha = Math.min(1, elapsed / 120, remaining / 220)
      const scale = 0.92 + 0.08 * Math.min(1, elapsed / 120)
      ctx.save()
      ctx.globalAlpha *= Math.max(0, alpha)
      ctx.beginPath()
      ctx.arc(cx, cy, 0.66 * L * scale, 0, Math.PI * 2)
      ctx.fillStyle = 'rgba(255, 255, 255, 0.14)'
      ctx.fill()
      ctx.lineWidth = Math.max(1, 0.035 * L)
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.34)'
      ctx.stroke()
      ctx.restore()
    }

    // 图标：两条圆角竖条
    const x = cx - iconW / 2
    const y = cy - iconH / 2
    ctx.save()
    ctx.fillStyle = COLORS.hud
    ctx.beginPath()
    ctx.roundRect(x, y, barW, iconH, barW * 0.12)
    ctx.roundRect(x + barW + barGap, y, barW, iconH, barW * 0.12)
    ctx.fill()
    ctx.restore()

    this.pauseButton = { x: cx, y: cy, radius: 0.85 * L, active: interactive }
  }

  private drawHud(ctx: CanvasRenderingContext2D, W: number, H: number, view: FrameView): void {
    const L = H / LAYOUT.lineUnitDivisor
    const local = this.levelEffects?.hasLocal(this.effects) ? this.effects?.local : undefined
    const hud = local?.hud
    const fireworks = hud?.explosion !== undefined
    const hudAlpha = fireworks && !view.paused ? Math.max(0, Math.min(1, 1 - (view.clock - hud.closeCornerUITime) / .75)) : 1
    const cornersHidden = !fireworks && hud && view.clock >= hud.closeCornerUITime && !view.paused
    if (local && !view.survival && !view.paused && (hud ? view.clock >= hud.closeAllUITime : !local.scene?.foregroundHud)) {
      // Keep the pause hit target usable even while the chart hides the HUD.
      ctx.save()
      ctx.globalAlpha = 0
      this.drawPauseButton(ctx, L, view)
      ctx.restore()
      return
    }
    if (view.survival || fireworks) {
      ctx.save()
      ctx.globalAlpha *= view.survival?.uiAlpha ?? hudAlpha
    }
    const stats = view.stats
    const enter = 1 - easeOutSine(view.introTime / TIMING.intro)
    const exit = easeInSine(view.outroTime / TIMING.outroHud)
    const slide = -(view.state === 'intro' ? enter : exit) * 2.35 * L
    // 用基线对齐（和参考实现一致）：y 是文字底边，这样连击数字与下方标签不会叠在一起
    ctx.textBaseline = 'alphabetic'

    // ── 顶部：分数 / 准确率（右上）与连击（中央）
    ctx.save()
    ctx.translate(0, slide)
    if (cornersHidden) ctx.globalAlpha = 0
    ctx.textAlign = 'right'
    ctx.fillStyle = COLORS.hud
    ctx.font = `500 ${0.95 * L}px ${FONT_STACK}`
    ctx.fillText(String(stats.score).padStart(7, '0'), W - 0.78 * L, 1.38 * L)

    ctx.fillStyle = COLORS.hudDim
    ctx.font = `500 ${0.51 * L}px ${FONT_STACK}`
    ctx.fillText(`${(stats.accuracy * 100).toFixed(2)}%`, W - 0.78 * L, 2.02 * L)

    if (cornersHidden) ctx.globalAlpha = 1
    const countdown = hud?.openCountDownTime !== undefined && view.clock >= hud.openCountDownTime
      && view.clock < hud.closeAllUITime && local?.tracks.countDownTime
    if (countdown) {
      const remaining = Math.max(0, sampleTrack(countdown, view.clock))
      const label = remaining >= 10 ? '00:' + Math.floor(remaining)
        : (Math.floor(remaining * 100) / 100).toFixed(2).padStart(5, '0')
      ctx.textAlign = 'center'
      ctx.fillStyle = '#fff'
      ctx.fillRect(W / 2 - 2.18 * L, .18 * L, 4.36 * L, 2.05 * L)
      ctx.fillStyle = '#121212'
      ctx.font = `500 ${1.32 * L}px ${FONT_STACK}`
      ctx.fillText(label, W / 2, 1.42 * L, 3.9 * L)
      ctx.font = `500 ${.45 * L}px ${FONT_STACK}`
      ctx.fillText('COUNTDOWN', W / 2, 1.96 * L)
    } else if (stats.combo > 2) {
      ctx.textAlign = 'center'
      ctx.fillStyle = COLORS.hud
      ctx.font = `500 ${1.32 * L}px ${FONT_STACK}`
      ctx.fillText(String(stats.combo), W / 2, 1.42 * L)
      // AUTOPLAY / COMBO：白色、比连击数字小一号
      ctx.fillStyle = '#ffffff'
      ctx.font = `500 ${0.45 * L}px ${FONT_STACK}`
      ctx.fillText(view.autoplay ? 'AUTOPLAY' : 'COMBO', W / 2, 1.96 * L)
    }

    // ── 左上：暂停按钮（点一次亮圈 1.6s，圈还在时再点一次才暂停）
    if (cornersHidden) ctx.globalAlpha = 0
    this.drawPauseButton(ctx, L, view)
    ctx.restore()
    if (cornersHidden) {
      if (view.survival) ctx.restore()
      return
    }

    // ── 底部：曲名（左）/ 难度（右）
    ctx.save()
    ctx.translate(0, -slide)
    ctx.fillStyle = '#ffffff'
    ctx.font = `500 ${0.65 * L}px ${FONT_STACK}`
    const difficulty = view.chart.difficultyLabel ?? DEFAULT_DIFFICULTY_LABEL
    const bottom = H - 0.67 * L
    const difficultyWidth = Math.min(ctx.measureText(difficulty).width, W * 0.4)
    const titleWidth = Math.max(1, W - 1.9 * L - difficultyWidth)
    ctx.textAlign = 'left'
    ctx.fillText(view.chart.name, 0.80 * L, bottom, titleWidth)

    ctx.textAlign = 'right'
    ctx.fillText(difficulty, W - 0.80 * L, bottom, difficultyWidth)
    ctx.restore()

    // ── 进度条：直接用进度条贴图，按 progress 整体滑入（与参考实现一致）
    //    贴图 1919×11：灰条 + 右端 3px 白色前沿；
    //    画在 1920 宽的坐标系里、左移 (1 - progress) 个屏宽，
    //    所以白边永远落在当前进度处，左侧是已播放的灰条。
    const progress =
      view.duration <= 0 ? 0 : Math.max(0, Math.min(1, view.clock / view.duration))
    const bar = this.assets.progressBar
    const barScale = W / 1920
    ctx.save()
    ctx.translate(0, slide)
    ctx.drawImage(
      bar.image,
      (progress * 1920 - 1920) * barScale,
      0,
      bar.width * barScale,
      bar.height * barScale,
    )
    ctx.restore()
    if (view.survival || fireworks) ctx.restore()
  }
}

import type { CanvasStage } from '../render/CanvasStage.ts'
import type { FrameSamples, JudgeSample } from '../core/judge.ts'

// 参考 DPI 固定为 320。真实帧位移换算成 60Hz 下的世界单位，1 单位 = H / 10。
const FLICK_BASE = 0.06 * 320 / 380

interface TrackedPointer {
  id: number
  x: number
  y: number
  downX: number
  downY: number
  lastX: number
  lastY: number
  flipped: boolean
  held: boolean
  justPressed: boolean
  pressHandled: boolean
  pressAt: number
  blocked: boolean
  deltaX: number
  deltaY: number
  gestureActive: boolean
  gestureConsumed: boolean
}

function stepFlickGesture(p: TrackedPointer, scale: number): void {
  const dx = (p.x - p.lastX) * scale
  const dy = (p.y - p.lastY) * scale
  const prev = Math.hypot(p.deltaX, p.deltaY)
  const projected = prev > 0.1 ? (dx * p.deltaX + dy * p.deltaY) / prev : 0
  // 折返可在同一帧重新触发；同方向延续时保留已消费状态。
  if (!p.gestureActive || projected < FLICK_BASE) {
    p.gestureActive = Math.hypot(dx, dy) >= 5 * FLICK_BASE
    p.gestureConsumed = false
  }
  p.deltaX = dx
  p.deltaY = dy
  p.lastX = p.x
  p.lastY = p.y
}

/**
 * 指针输入层：把鼠标 / 触摸事件归并成「每帧一份」的判定样本。
 *
 * 判定是帧驱动的，同一帧里可能到达多个 move 事件，
 * 所以这里只维护指针状态，采集统一发生在 collect()（每帧一次）。
 * 坐标全部换算到逻辑画布像素（和音符坐标同一套）。
 */
export class PointerInput {
  private readonly stage: CanvasStage
  private readonly target: HTMLElement
  private readonly isBlocked: (x: number, y: number) => boolean
  private readonly pointers = new Map<number, TrackedPointer>()
  private readonly pending: Array<{ due: number; apply: () => void }> = []
  private readonly queuedPointers = new Set<number>()
  private lastFrame: number | null = null
  delayMs = 0
  onPress?: (sample: JudgeSample, time: number) => boolean

  constructor(stage: CanvasStage, target: HTMLElement, isBlocked: (x: number, y: number) => boolean = () => false) {
    this.stage = stage
    this.target = target
    this.isBlocked = isBlocked
    target.addEventListener('pointerdown', this.onDown)
    window.addEventListener('pointermove', this.onMove)
    window.addEventListener('pointerup', this.onUp)
    window.addEventListener('pointercancel', this.onUp)
  }

  dispose(): void {
    this.target.removeEventListener('pointerdown', this.onDown)
    window.removeEventListener('pointermove', this.onMove)
    window.removeEventListener('pointerup', this.onUp)
    window.removeEventListener('pointercancel', this.onUp)
    this.reset()
  }

  /** 重开一局时清空所有指针状态 */
  reset(): void {
    this.lastFrame = null
    this.pointers.clear()
    this.pending.length = 0
    this.queuedPointers.clear()
  }

  get activePointers(): number {
    return this.pointers.size
  }

  get hasBlockedTouch(): boolean {
    for (const pointer of this.pointers.values()) {
      if (pointer.held && pointer.blocked) return true
    }
    return false
  }

  getBlockedTouches(): ReadonlyArray<{ id: number; x: number; y: number }> {
    return Array.from(this.pointers.values()).filter(pointer => pointer.held && pointer.blocked).slice(0, 10)
  }

  /** 每帧调用一次：生成 Tap / Contact / Move 样本 */
  collect(out: FrameSamples, now = performance.now(), dueNow = now): void {
    const dt = this.lastFrame === null ? 1000 / 60 : Math.max(1, now - this.lastFrame)
    this.lastFrame = now
    const scale = 10 * 1000 / (60 * dt * Math.max(1, this.stage.height))
    let count = 0
    while (count < this.pending.length && this.pending[count].due <= dueNow) {
      this.pending[count++].apply()
    }
    if (count) this.pending.splice(0, count)
    let stale: number[] | null = null
    for (const p of this.pointers.values()) {
      this.syncOrientation(p)
      stepFlickGesture(p, scale)
      if (p.held || p.justPressed || p.gestureActive) p.blocked ||= this.isBlocked(p.x, p.y)
      if (p.blocked) {
        if (!p.held) this.pointers.delete(p.id)
        continue
      }
      if (p.justPressed) {
        // 帧内移动不能覆盖落指坐标，划动仍用本帧终点。
        const down = { x: p.downX, y: p.downY, pointer: p }
        if (p.pressHandled || !this.isBlocked(down.x, down.y)) {
          if (!p.pressHandled && !this.onPress?.(down, p.pressAt)) out.taps.push(down)
          if (!p.held) out.contacts.push(down)
        }
        p.justPressed = false
      }
      if (p.held) out.contacts.push(this.makeSample(p))
      // 一次手势只产生一个 Move 样本，消费掉之前不再给
      if (p.gestureActive && !p.gestureConsumed) out.moves.push(this.makeSample(p))

      if (!p.held) {
        stale ??= []
        stale.push(p.id)
      }
    }
    // 抬起的指针在采集完之后再删，保证最后一帧的 Tap 样本不丢
    if (stale) for (const id of stale) this.pointers.delete(id)
  }

  private makeSample(p: TrackedPointer): JudgeSample {
    return { x: p.x, y: p.y, pointer: p }
  }

  private readonly onDown = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const pos = this.stage.toLogical(event.clientX, event.clientY)
    if (!this.stage.acceptsPointer(pos.x, pos.y)) return
    const flipped = this.stage.flipped
    event.preventDefault()
    if (this.delayMs > 0) this.queuedPointers.add(event.pointerId)
    const pressAt = event.timeStamp + this.delayMs
    const blocked = this.delayMs <= 0 && this.isBlocked(pos.x, pos.y)
    const pressHandled = this.delayMs <= 0 && !blocked && !!this.onPress?.(pos, pressAt)
    this.schedule(event, () => this.pointers.set(event.pointerId, {
      id: event.pointerId,
      x: pos.x,
      y: pos.y,
      held: true,
      blocked,
      pressAt,
      pressHandled,
      justPressed: true,
      downX: pos.x,
      downY: pos.y,
      lastX: pos.x,
      lastY: pos.y,
      deltaX: 0,
      deltaY: 0,
      flipped,
      gestureActive: false,
      gestureConsumed: false,
    }))
  }

  private readonly onMove = (event: PointerEvent): void => {
    if (this.delayMs > 0 && !this.queuedPointers.has(event.pointerId)) return
    this.schedule(event, () => this.move(event))
  }

  // 转板时同时镜像当前点与上一帧端点，避免静止手指产生跨屏位移。
  private syncOrientation(p: TrackedPointer): void {
    if (p.flipped === this.stage.flipped) return
    p.x = this.stage.width - p.x
    p.y = this.stage.height - p.y
    p.downX = this.stage.width - p.downX
    p.downY = this.stage.height - p.downY
    p.lastX = this.stage.width - p.lastX
    p.lastY = this.stage.height - p.lastY
    p.deltaX *= -1
    p.deltaY *= -1
    p.flipped = this.stage.flipped
  }

  private move(event: PointerEvent): void {
    const pointer = this.pointers.get(event.pointerId)
    if (!pointer || !pointer.held) return
    this.syncOrientation(pointer)
    const pos = this.stage.toLogical(event.clientX, event.clientY)
    pointer.x = pos.x
    pointer.y = pos.y
  }

  private readonly onUp = (event: PointerEvent): void => {
    if (this.delayMs > 0 && !this.queuedPointers.delete(event.pointerId)) return
    this.schedule(event, () => {
      if (event.type === 'pointercancel') {
        this.pointers.delete(event.pointerId)
        return
      }
      const pointer = this.pointers.get(event.pointerId)
      if (!pointer) return
      // 同一画面帧内完成轻扫也保留终点，采样后才移除。
      this.move(event)
      pointer.held = false
    })
  }

  private schedule(event: PointerEvent, apply: () => void): void {
    if (this.delayMs <= 0) apply()
    else this.pending.push({ due: event.timeStamp + this.delayMs, apply })
  }
}

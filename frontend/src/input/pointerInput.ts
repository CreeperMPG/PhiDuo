import type { CanvasStage } from '../render/CanvasStage.ts'
import type { FrameSamples, JudgeSample } from '../core/judge.ts'

/** Flick 手势的进入 / 退出速度阈值（逻辑像素 / 毫秒） */
const FLICK_ENTER = 1.0
const FLICK_EXIT = 0.5

interface TrackedPointer {
  id: number
  x: number
  y: number
  held: boolean
  blocked: boolean
  /** 本帧刚按下（每帧最多产生一个 Tap 样本） */
  justPressed: boolean
  lastX: number
  lastY: number
  /** 上一段位移，用于判断滑动方向是否一致 */
  deltaX: number
  deltaY: number
  moveAt: number
  gestureActive: boolean
 /** 本手势是否已经消费过一个 Flick */
  gestureConsumed: boolean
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
  delayMs = 0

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
  collect(out: FrameSamples): void {
    const now = performance.now()
    let count = 0
    while (count < this.pending.length && this.pending[count].due <= now) {
      this.pending[count++].apply()
    }
    if (count) this.pending.splice(0, count)
    let stale: number[] | null = null
    for (const p of this.pointers.values()) {
      if (p.held) p.blocked ||= this.isBlocked(p.x, p.y)
      if (p.blocked) {
        if (!p.held) this.pointers.delete(p.id)
        continue
      }
      if (p.justPressed) {
        out.taps.push(this.makeSample(p))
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
    return { x: p.x, y: p.y, used: false, suppressBad: false, pointer: p }
  }

  private readonly onDown = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const pos = this.stage.toLogical(event.clientX, event.clientY)
    if (!this.stage.acceptsPointer(pos.x, pos.y)) return
    event.preventDefault()
    if (this.delayMs > 0) this.queuedPointers.add(event.pointerId)
    this.schedule(event, () => this.pointers.set(event.pointerId, {
      id: event.pointerId,
      x: pos.x,
      y: pos.y,
      held: true,
      blocked: false,
      justPressed: true,
      lastX: pos.x,
      lastY: pos.y,
      deltaX: 0,
      deltaY: 0,
      moveAt: event.timeStamp,
      gestureActive: false,
      gestureConsumed: false,
    }))
  }

  private readonly onMove = (event: PointerEvent): void => {
    if (this.delayMs > 0 && !this.queuedPointers.has(event.pointerId)) return
    this.schedule(event, () => this.move(event))
  }

  private move(event: PointerEvent): void {
    const pointer = this.pointers.get(event.pointerId)
    if (!pointer) return
    const pos = this.stage.toLogical(event.clientX, event.clientY)
    const dx = pos.x - pointer.lastX
    const dy = pos.y - pointer.lastY
    const dt = Math.max(1, event.timeStamp - pointer.moveAt)

    // 方向一致性：当前位移在上一段位移方向上的投影速度（px/ms）
    const prevLength = Math.hypot(pointer.deltaX, pointer.deltaY)
    if (prevLength > 0.5) {
      const projected = (dx * pointer.deltaX + dy * pointer.deltaY) / prevLength / dt
      if (projected > FLICK_ENTER) {
        pointer.gestureActive = true
      } else if (projected < FLICK_EXIT) {
        // 迟滞：中间区间保持原状态，手指折返（点积为负）自然退出
        pointer.gestureActive = false
        pointer.gestureConsumed = false
      }
    }

    pointer.deltaX = dx
    pointer.deltaY = dy
    pointer.lastX = pos.x
    pointer.lastY = pos.y
    pointer.moveAt = event.timeStamp
    pointer.x = pos.x
    pointer.y = pos.y
  }

  private readonly onUp = (event: PointerEvent): void => {
    if (this.delayMs > 0 && !this.queuedPointers.delete(event.pointerId)) return
    this.schedule(event, () => this.release(event.pointerId))
  }

  private release(id: number): void {
    const pointer = this.pointers.get(id)
    if (!pointer) return
    pointer.held = false
    pointer.gestureActive = false
    pointer.gestureConsumed = false
  }

  private schedule(event: PointerEvent, apply: () => void): void {
    if (this.delayMs <= 0) apply()
    else this.pending.push({ due: event.timeStamp + this.delayMs, apply })
  }
}

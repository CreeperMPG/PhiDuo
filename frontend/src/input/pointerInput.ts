import type { CanvasStage } from '../render/CanvasStage.ts'
import type { FrameSamples, JudgeSample } from '../core/judge.ts'

/**
 * Flick 手势阈值，单位是「每秒扫过多少个画布高度」。
 *
 * 手势速度只能用画布像素/毫秒来算，而画布像素随分辨率与设备像素比变化。
 * 阈值一旦写死成像素/毫秒，同一份谱面在不同设备上难度就不同：
 * 画布越小（大屏设备把画面缩得很小，或低分辨率档位），同一物理速度换算出的
 * 像素/毫秒越小，Flick 就越难划出来。这里统一按画布高度归一化——
 * 1.389 画布高/秒正好等于旧实现在 720 画布像素高时的 1.0 像素/毫秒，
 * 所以 720p 上的手感保持不变，其他尺寸自动等比缩放。
 */
const FLICK_ENTER_HEIGHTS_PER_SECOND = 1000 / 720
const FLICK_EXIT_HEIGHTS_PER_SECOND = 500 / 720
/** 首段位移至少要占画布高度的这个比例，避免极小抖动被当成一次快扫 */
const FLICK_MIN_SEGMENT_HEIGHTS = 0.02
/**
 * 超过这么久没有任何 move 事件，就认为手势已经结束。
 *
 * 两个作用：复位「本手势已消费」，让下一次快扫能重新武装（否则第一颗 Flick
 * 消费掉手势后，之后无论怎么划都不会再产生 Move 样本）；以及让手指停住后
 * 不再靠旧手势持续产生 Move 样本去点亮路过的 Flick。
 * 60Hz 下 move 事件间隔约 16ms，100ms 留足了余量。
 */
const FLICK_IDLE_MS = 100

/** 按画布高度换算出来的「画布像素 / 毫秒」阈值 */
export interface FlickThresholds {
  enter: number
  exit: number
  /** 首段位移的最小长度（画布像素） */
  minSegment: number
}

/**
 * 把与分辨率无关的阈值换算成当前画布下的像素/毫秒。
 * 画布越高，同一物理速度对应的像素/毫秒越大——归一化之后手感与画布尺寸无关。
 */
export function flickThresholds(canvasHeight: number): FlickThresholds {
  // 画布还没测量过时退回 720，避免除出接近 0 的阈值让所有拖动都算快扫
  const height = canvasHeight > 0 ? canvasHeight : 720
  return {
    enter: (FLICK_ENTER_HEIGHTS_PER_SECOND * height) / 1000,
    exit: (FLICK_EXIT_HEIGHTS_PER_SECOND * height) / 1000,
    minSegment: FLICK_MIN_SEGMENT_HEIGHTS * height,
  }
}

/** Flick 手势状态机里需要跨事件保留的部分 */
export interface FlickGestureState {
  /** 上一段位移，用于判断滑动方向是否一致 */
  deltaX: number
  deltaY: number
  gestureActive: boolean
  /** 本手势是否已经消费过一个 Flick */
  gestureConsumed: boolean
}

/**
 * 推进 Flick 手势状态机（纯函数，不碰 DOM，便于回归测试）。
 *
 * - `dtMs`：本次 move 事件与上一次 move 事件的间隔。超过 FLICK_IDLE_MS
 *   视为新手势，先复位位移与「已消费」。
 * - 有上一段位移时按「当前位移在上一段方向上的投影速度」判定（方向一致性 + 迟滞）。
 * - 首段没有方向可比，直接按 |位移| / dt 判定；否则 `down → 单个 pointermove → up`
 *   这种极短轻扫（以及浏览器合并事件的情况）永远武装不了手势，Flick 会静默失败。
 */
export function stepFlickGesture(
  state: FlickGestureState,
  dx: number,
  dy: number,
  dtMs: number,
  thresholds: FlickThresholds,
): FlickGestureState {
  let { deltaX, deltaY, gestureActive, gestureConsumed } = state
  if (dtMs > FLICK_IDLE_MS) {
    deltaX = 0
    deltaY = 0
    gestureActive = false
    gestureConsumed = false
  }

  const dt = Math.max(1, dtMs)
  const prevLength = Math.hypot(deltaX, deltaY)
  let projected: number | null = null
  if (prevLength > 0.5) {
    projected = (dx * deltaX + dy * deltaY) / prevLength / dt
  } else {
    const length = Math.hypot(dx, dy)
    // 位移太小，不足以判断：只累积位移，不改手势状态
    if (length >= thresholds.minSegment) projected = length / dt
  }

  if (projected !== null) {
    if (projected > thresholds.enter) {
      gestureActive = true
    } else if (projected < thresholds.exit) {
      // 迟滞：中间区间保持原状态，手指折返（点积为负）自然退出
      gestureActive = false
      gestureConsumed = false
    }
  }

  return { deltaX: dx, deltaY: dy, gestureActive, gestureConsumed }
}

interface TrackedPointer extends FlickGestureState {
  id: number
  x: number
  y: number
  held: boolean
  blocked: boolean
  /** 本帧刚按下（每帧最多产生一个 Tap 样本） */
  justPressed: boolean
  lastX: number
  lastY: number
  /** 上一次 move 事件的时间戳（事件时间轴，与判定延迟无关） */
  moveAt: number
  /** 上一次 move 事件真正被应用的时间（performance.now），用于停手判定 */
  appliedAt: number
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
      // 停手：手势结束。手指不动时不会再收到 move 事件，这里必须主动复位，
      // 否则旧手势会一直生效——既重新武装不了，也会用冻结的坐标去点亮
      // 之后滚动经过该位置的 Flick。
      if (p.gestureActive && now - p.appliedAt > FLICK_IDLE_MS) {
        p.gestureActive = false
        p.gestureConsumed = false
      }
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
      appliedAt: performance.now(),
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
    const next = stepFlickGesture(
      pointer,
      pos.x - pointer.lastX,
      pos.y - pointer.lastY,
      event.timeStamp - pointer.moveAt,
      flickThresholds(this.stage.height),
    )

    pointer.deltaX = next.deltaX
    pointer.deltaY = next.deltaY
    pointer.gestureActive = next.gestureActive
    pointer.gestureConsumed = next.gestureConsumed
    pointer.lastX = pos.x
    pointer.lastY = pos.y
    pointer.moveAt = event.timeStamp
    pointer.appliedAt = performance.now()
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

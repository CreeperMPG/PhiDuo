import { LAYOUT, TIMING } from './constants.ts'
import { sampleBlockArea } from './blockArea.ts'
import type { BlockAreaPose } from './blockArea.ts'
import type { Chart, ChartNote, JudgeGrade } from './types.ts'

/** 判定线每帧的位姿 */
export interface LineState {
  index: number
  /** 线中心（逻辑像素） */
  x: number
  y: number
  /** 画布坐标下的角度（弧度，Y 轴向下） */
  angle: number
  cos: number
  sin: number
  alpha: number
  /** 滚动位置 P */
  position: number
  /** 当前是否处于“无 Bad”的高亮状态，由统计层写入 */
  highlight: boolean
}

/** 音符的运行时状态：位置与透明度每帧由场景求值写入 */
export interface NoteState extends ChartNote {
  x: number
  y: number
  /** 绘制用角度（判定线角度，下方音符再加 π） */
  angle: number
  alpha: number
  visible: boolean
  /** 是否已经越过判定线 */
  passed: boolean
  passedFrames: number
  /**
   * 是否曾经到过判定线上方。
   * 负流速段里音符会从判定线下面升上来，这种“从下面来”的音符在越过线之前不渲染；
   * 而正常下落越过线的音符会继续下落并淡出。
   */
  everAbove: boolean
  /** 到判定线的带符号距离（正 = 还在线前方），用于 Hold 贴线裁剪 */
  distance: number
  /** 音符朝向的切向量（用于横向判定） */
  tanX: number
  tanY: number
  settled: boolean
  grade: JudgeGrade | null
  /** Drag / Flick 已经找到接触或手势，等待到线结算 */
  locked: boolean
  /** Hold 头部命中后进入长按中 */
  holding: boolean
  holdGrade: JudgeGrade | null
  /** 头部命中时刻与偏移，用于尾判与统计 */
  holdStart: number
  headDelta: number
  /** 下一次“按住脉冲特效”的谱面钟（每半拍一次） */
  holdPulseAt: number
  /** Tap 判 Bad 的时刻（0 = 没有），用于暗红闪烁 + 淡出 */
  badAt: number
}

function createNoteState(note: ChartNote): NoteState {
  return {
    ...note,
    x: 0,
    y: 0,
    angle: 0,
    alpha: 0,
    visible: false,
    passed: false,
    passedFrames: 0,
    everAbove: false,
    distance: 0,
    tanX: 1,
    tanY: 0,
    settled: false,
    grade: null,
    locked: false,
    holding: false,
    holdGrade: null,
    holdStart: 0,
    headDelta: 0,
    holdPulseAt: 0,
    badAt: 0,
  }
}

/**
 * 场景求值：把“谱面钟”换算成判定线位姿与每个音符的位置/透明度。
 * 只做计算，不读输入、不计分、不绘制。
 */
export class Scene {
  readonly chart: Chart
  readonly notes: NoteState[]
  readonly lines: LineState[]
  readonly blockAreas: BlockAreaPose[] = []
  width = 0
  height = 0
  private readonly scrollSpeedScale: number

  constructor(chart: Chart, scrollSpeedScale = 1) {
    this.chart = chart
    this.scrollSpeedScale = scrollSpeedScale
    this.notes = chart.notes.map(note => createNoteState({
      ...note,
      holdFloorLength: note.holdFloorLength * scrollSpeedScale,
    }))
    this.lines = chart.lines.map((line) => ({
      index: line.index,
      x: 0,
      y: 0,
      angle: 0,
      cos: 1,
      sin: 0,
      alpha: 1,
      position: 0,
      highlight: false,
    }))
  }

  setViewport(width: number, height: number): void {
    this.width = width
    this.height = height
  }

  /** 重开一局：清空所有运行时状态 */
  reset(): void {
    this.blockAreas.length = 0
    for (const note of this.notes) {
      note.x = 0
      note.y = 0
      note.angle = 0
      note.alpha = 0
      note.visible = false
      note.passed = false
      note.passedFrames = 0
      note.everAbove = false
      note.distance = 0
      note.settled = false
      note.grade = null
      note.locked = false
      note.holding = false
      note.holdGrade = null
      note.holdStart = 0
      note.headDelta = 0
      note.holdPulseAt = 0
      note.badAt = 0
    }
  }

  /** 每帧一次：c 为谱面钟（秒） */
  evaluate(c: number, trackPassed = true): void {
    this.evaluateLines(c)
    this.evaluateNotes(c, trackPassed)
  }

  evaluateBlockAreas(clock: number): void {
    this.blockAreas.length = 0
    if (!this.chart.blockAreas) return
    for (const area of this.chart.blockAreas) {
      const pose = sampleBlockArea(area, clock, this.width, this.height)
      if (pose) this.blockAreas.push(pose)
    }
  }

  private evaluateLines(c: number): void {
    const W = this.width
    const H = this.height
    const lines = this.chart.lines
    for (let i = 0; i < lines.length; i++) {
      const chartLine = lines[i]
      const state = this.lines[i]
      const angle = (-chartLine.rotate.sample(c) * Math.PI) / 180
      const alpha = Math.min(1, chartLine.alpha.sample(c))
      state.x = W * chartLine.moveX.sample(c)
      state.y = H * (1 - chartLine.moveY.sample(c))
      state.angle = angle
      state.cos = Math.cos(angle)
      state.sin = Math.sin(angle)
      state.alpha = alpha < 0 ? 0 : alpha
      state.position = chartLine.speed.samplePos(c) * this.scrollSpeedScale
    }
  }

  private evaluateNotes(c: number, trackPassed: boolean): void {
    const W = this.width
    const H = this.height
    const scroll = LAYOUT.scrollUnit * H
    const noteUnit = LAYOUT.noteXUnit * W
    const cx = W / 2
    const cy = H / 2
    const notes = this.notes
    const lines = this.lines
    const chartLines = this.chart.lines

    for (let i = 0; i < notes.length; i++) {
      const note = notes[i]
      // 已判定的音符正常不画，两个例外：
      //  - 打 Miss 的 Hold：变暗继续走完
      //  - 打 Bad 的 Tap：位置定格，暗红显示并在 500ms 内线性淡出
      const dimmedHold = note.settled && note.kind === 'hold' && note.grade === 'miss'
      const badTap = note.settled && note.kind === 'tap' && note.grade === 'bad'
      if (note.settled && !dimmedHold && !badTap) {
        note.alpha = 0
        note.visible = false
        continue
      }
      if (badTap) {
        // 位置保持判 Bad 那一刻的（不再随判定线/滚动移动）
        const age = c - note.badAt
        // 暂停恢复回退到判 Bad 之前时，这颗音符已经判过了，不能再亮出来
        if (age < 0 || age >= TIMING.badDuration) {
          note.alpha = 0
          note.visible = false
          continue
        }
        note.alpha = 1 - age / TIMING.badDuration
        note.visible = true
        continue
      }

      const line = lines[note.lineIndex]
      const chartLine = chartLines[note.lineIndex]
      const dir = note.above ? 1 : -1

      // 普通音符：按滚动位置差下落（F_note − F(t)），即判定线速度。
      // Hold 头前使用线速积分，其他音符按自身速度缩放滚动距离。
      const floorDiff = (note.floorPosition - chartLine.speed.samplePos(c)) * this.scrollSpeedScale
      const currentFloorPosition = floorDiff * (note.kind === 'hold' ? 1 : note.speed)
      // Hold 头过线后改用「真实时间」继续下坠，速度恒为 η：
      //   d = (T − c) × η × 0.6H
      // 这样身体正好在 holdSeconds 后缩完（与尾判同一时刻），不会被判定线变速
      // “卡住”导致尾判时还剩一截（参考实现 §3.4 / getGoodY 同样处理）。
      // 头判前仍走滚动位置差；由于 η 就等于头判时刻的线速，过线瞬间速度连续。
      const d =
        note.kind === 'hold' && c > note.time
          ? (note.time - c) * note.speed * scroll * this.scrollSpeedScale
          : currentFloorPosition * scroll

      const dx = dir * noteUnit * note.positionX
      const cos = dir * line.cos
      const sin = dir * line.sin

      note.x = line.x + dx * cos + d * sin
      note.y = line.y + dx * sin - d * cos
      note.angle = line.angle + (note.above ? 0 : Math.PI)
      note.tanX = cos
      note.tanY = sin
      note.distance = d

      const passed = c >= note.time
      if (trackPassed && !note.settled) {
        if (note.passed) note.passedFrames++
        else if (passed) note.passed = true
        if (floorDiff > 0) note.everAbove = true
      }

      // Hold 的头可能在线后，但条身和尾仍在可见一侧。
      const farthestFloorPosition = currentFloorPosition + note.holdFloorLength
      if (!passed && farthestFloorPosition < -LAYOUT.floorPositionEpsilon) {
        note.alpha = 0
        note.visible = false
        continue
      }

      let alpha: number
      if (dimmedHold) {
        // Hold 打 Miss：变暗（0.45）继续随判定线走，尾巴过线后自然消失
        alpha = 0.45
      } else if (note.kind === 'hold' && note.holdFloorLength <= 0) {
        // 长度为 0 的 Hold（速度为 0 的段落里被压成一个点）不渲染
        alpha = 0
      } else if (c < note.time || note.kind === 'hold') {
        // Hold 过线：靠贴线裁剪显示剩余长度（正在按或按到一半）
        alpha = 1
      } else {
        // 单点音符越线但没判定：继续下落，160ms 内淡出
        alpha = Math.max(1 - (c - note.time) / TIMING.passedFade, 0)
      }

      if (alpha <= 0.001) {
        note.alpha = 0
        continue
      }

      // 包围圆剔除：半径要加上长按的“视觉长度”。
      // 用 holdFloorLength（= η × holdSeconds，已乘上尾判速度倍率）而不是
      // holdSeconds——高速段里实际长度可能是时长的几十倍，用时长会低估半径，
      // 导致长 Hold 的头飞出剔除圈时整条（包括还在屏内的身体）被一起剔掉。
      const holdReach = note.kind === 'hold' ? note.holdFloorLength : 0
      const reach = 1.23625 * cx + cy + LAYOUT.scrollUnit * H * holdReach
      const distX = note.x - cx
      const distY = note.y - cy
      note.visible = distX * distX + distY * distY < reach * reach

      if (!note.visible) {
        note.alpha = 0
        continue
      }

      note.alpha = alpha
    }
  }

  /** 给定时间，返回第一个“还没完全过去”的音符下标（二分查找） */
  firstActiveIndex(c: number): number {
    const notes = this.notes
    let lo = 0
    let hi = notes.length - 1
    let found = notes.length
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (notes[mid].time >= c - 0.5) {
        found = mid
        hi = mid - 1
      } else {
        lo = mid + 1
      }
    }
    return found
  }
}

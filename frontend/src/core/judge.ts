import { LAYOUT, TIMING } from './constants.ts'
import type { Scene, NoteState } from './scene.ts'
import type { Stats } from './stats.ts'
import type { JudgeGrade } from './types.ts'

/** 一帧内的判定样本。自动演示与手动输入共用同一套结构。 */
export interface JudgeSample {
  x: number
  y: number
  /** 自动演示直接指定目标，避免同帧其他类型的保护抢走模拟输入。 */
  target?: NoteState
  pointer?: { gestureConsumed: boolean }
}

export interface FrameSamples {
  taps: JudgeSample[]
  contacts: JudgeSample[]
  moves: JudgeSample[]
}

export interface JudgeResult {
  note: NoteState
  grade: JudgeGrade
  /** 偏移（秒，Early 为正） */
  delta: number
  /** true 表示这是 Hold 头判（只出特效与音效，不结算统计） */
  head: boolean
  /**
   * 特效应出现的位置（逻辑像素）。
   * 位于判定线上的投影点。
   */
  x: number
  y: number
  /**
   * true 表示 Hold 按住期间的脉冲特效：每半拍在判定线上闪一次，
   * 不计分、不出音效、不喷粒子。
   */
  pulse?: boolean
}

export function createFrameSamples(): FrameSamples {
  return { taps: [], contacts: [], moves: [] }
}

export function resetFrameSamples(samples: FrameSamples): void {
  samples.taps.length = 0
  samples.contacts.length = 0
  samples.moves.length = 0
}

// 抵消谱面秒数相减带来的浮点误差，保留开、闭区间的差异。
const EPS = 1e-9

export function gradeFor(delta: number): JudgeGrade {
  const offset = Math.abs(delta)
  return offset < TIMING.perfect - EPS ? 'perfect' : offset < TIMING.good - EPS ? 'good' : 'bad'
}

export function lateralDistance(note: NoteState, x: number, y: number): number {
  return Math.abs((x - note.x) * note.tanX + (y - note.y) * note.tanY)
}

export class JudgementSystem {
  private cursor = 0
  private readonly playbackSpeed: number

  constructor(playbackSpeed = 1) {
    this.playbackSpeed = playbackSpeed
  }

  reset(): void {
    this.cursor = 0
  }

  /** 先按时间截取候选，再为每个触点选一个目标。保留稀疏谱面窗口前的末项，
   * 只有尚未在上一帧结算的音符才可能触发 late Bad。 */
  private match(scene: Scene, clock: number, sample: JudgeSample, flick: boolean): NoteState | undefined {
    const notes = scene.notes
    const early = flick ? TIMING.flick : TIMING.badEarly
    const late = flick ? TIMING.flick : TIMING.good
    const unit = scene.width * LAYOUT.noteXUnit
    let end = this.cursor - 1
    while (end + 1 < notes.length && (notes[end + 1].time - clock) / this.playbackSpeed < early - EPS) end++
    if (end < this.cursor) return
    let start = end
    while (start > this.cursor && (notes[start - 1].time - clock) / this.playbackSpeed > -late + EPS) start--

    let best = sample.target
    if (!best) {
      let bestTime = Infinity
      let bestMetric = Infinity
      for (let i = start; i <= end; i++) {
        const n = notes[i]
        if (n.settled || (flick ? n.kind !== 'flick' || n.locked : n.clickMatched)) continue
        const dt = (n.time - clock) / this.playbackSpeed
        if (dt >= bestTime + TIMING.matchGap - EPS) break
        const dx = lateralDistance(n, sample.x, sample.y) / unit
        if (dx >= (flick ? LAYOUT.swipeRadius : LAYOUT.clickRadius)) continue
        if (!flick && dt > early - Math.max(0, dx - 0.9) * TIMING.perfect / 2 + EPS) continue
        let preferClick = false
        if (best) {
          if (Math.abs(n.time - best.time) / this.playbackSpeed > TIMING.matchGap + EPS) continue
          // 同组点锁、点划：点击留给蓝键或长条，黄红键另用接触或划动判定。
          // 组外仍保留较早黄红键对后续点击的保护。
          const needsClick = n.kind === 'tap' || n.kind === 'hold'
          const bestNeedsClick = best.kind === 'tap' || best.kind === 'hold'
          if (bestNeedsClick && !needsClick) continue
          preferClick = needsClick && !bestNeedsClick
        }
        // 将触点投影到判定线局部坐标，扣除音符尚未滚完的距离。
        const normal = (sample.x - n.x) * n.tanY - (sample.y - n.y) * n.tanX + n.distance
        const metric = dx + Math.abs(normal) / (scene.height / 10) / 2.2
        if (!preferClick && metric >= bestMetric) continue
        best = n
        bestTime = Math.abs(dt)
        bestMetric = metric
      }
    }
    if (!best || best.settled) return
    if (flick) {
      best.locked = true
      if (sample.pointer) sample.pointer.gestureConsumed = true
    } else if (best.kind !== 'flick') {
      best.clickMatched = true
    }
    return best
  }

  /** 落指时用已显示的判定线匹配，立即完成点击判定。持续接触、划动仍由 update 处理。 */
  press(scene: Scene, clock: number, sample: JudgeSample, stats: Stats, results: JudgeResult[]): void {
    const note = this.match(scene, clock, sample, false)
    if (!note) return
    const dt = (note.time - clock) / this.playbackSpeed
    if (note.kind === 'tap') {
      this.settle(note, gradeFor(dt), dt, false, stats, results)
    } else if (note.kind === 'hold') {
      this.updateHold(note, scene, clock, dt, [sample], stats, results)
    }
  }

  update(scene: Scene, clock: number, stats: Stats, results: JudgeResult[], samples: FrameSamples): void {
    const notes = scene.notes
    while (this.cursor < notes.length && notes[this.cursor].settled) this.cursor++
    for (const tap of samples.taps) this.match(scene, clock, tap, false)
    for (const move of samples.moves) this.match(scene, clock, move, true)

    const unit = scene.width * LAYOUT.noteXUnit
    for (let i = this.cursor; i < notes.length; i++) {
      const n = notes[i]
      const dt = (n.time - clock) / this.playbackSpeed
      if (dt >= TIMING.badEarly - EPS) break
      if (n.settled) continue
      if (n.kind === 'drag' || n.kind === 'flick') {
        const window = n.kind === 'drag' ? TIMING.drag : TIMING.flick
        if (n.kind === 'drag' && !n.locked && Math.abs(dt) <= window + EPS) {
          n.locked = samples.contacts.some(p => lateralDistance(n, p.x, p.y) < unit * LAYOUT.swipeRadius)
        }
        if (n.locked && dt < TIMING.lockLead - EPS) this.settle(n, 'perfect', 0, false, stats, results)
        else if (!n.locked && dt < -window - EPS) this.settle(n, 'miss', dt, false, stats, results)
      } else if (!n.clickMatched) {
        if (dt < -TIMING.good - EPS) this.settle(n, 'miss', dt, false, stats, results)
      } else if (n.kind === 'tap') {
        this.settle(n, gradeFor(dt), dt, false, stats, results)
      } else {
        this.updateHold(n, scene, clock, dt, samples.contacts, stats, results)
      }
    }
  }

  private settle(
    note: NoteState,
    grade: JudgeGrade,
    delta: number,
    head: boolean,
    stats: Stats,
    results: JudgeResult[],
  ): void {
    // 特效应出现在判定线上的「投影点」（参考实现用的是 note.projectX/projectY）：
    // 把音符位置沿法线退回 distance，就得到同一横向位置上的线上落点。
    // 提前命中时音符还在线上方，特效也不会跟着飞上去。
    const x = note.x - note.distance * note.tanY
    const y = note.y + note.distance * note.tanX
    if (head) {
      results.push({ note, grade, delta, head: true, x, y })
      return
    }
    note.settled = true
    note.grade = grade
    note.holding = false
    // Tap 的 Bad 要留一个暗红定格：记住判 Bad 的时刻（c = T − delta）
    if (grade === 'bad' && note.kind === 'tap') note.badAt = note.time - delta * this.playbackSpeed
    if (note.kind === 'hold' && grade !== 'miss') return
    stats.apply(grade, delta, note.kind === 'tap' && grade !== 'miss')
    results.push({ note, grade, delta, head: false, x, y })
  }

  private updateHold(
    note: NoteState, scene: Scene, clock: number, dt: number,
    contacts: JudgeSample[], stats: Stats, results: JudgeResult[],
  ): void {
    const tail = dt + note.holdSeconds / this.playbackSpeed
    const pulse = 30 / Math.max(1e-6, scene.chart.lines[note.lineIndex].bpm)
    if (!note.holding) {
      const grade = gradeFor(dt)
      if (grade === 'bad') {
        // 过早匹配等待进入 Good，过晚匹配直到尾后 250ms 才 Miss。
        if (tail < -TIMING.holdLateMiss - EPS) this.settle(note, 'miss', dt, false, stats, results)
        return
      }
      note.holding = true
      note.holdGrade = grade
      note.holdStart = note.lastContact = clock
      note.headDelta = dt
      note.holdPulseAt = clock + pulse
      this.settle(note, grade, dt, true, stats, results)
    }

    if (note.grade === null) {
      const width = scene.width * LAYOUT.noteXUnit * LAYOUT.clickRadius
      if (contacts.some(p => lateralDistance(note, p.x, p.y) < width)) {
        note.lastContact = clock
      } else if ((clock - note.lastContact) / this.playbackSpeed > TIMING.holdReleaseGrace + EPS) {
        this.settle(note, 'miss', note.headDelta, false, stats, results)
        return
      }
      if (tail < TIMING.holdTailGrace - EPS) {
        note.grade = note.holdGrade!
        stats.apply(note.grade, note.headDelta, true)
      } else if (clock >= note.holdPulseAt) {
        note.holdPulseAt = clock + pulse
        results.push({
          note, grade: note.holdGrade!, delta: 0, head: true, pulse: true,
          x: note.x - note.distance * note.tanY,
          y: note.y + note.distance * note.tanX,
        })
      }
    }
    if (tail <= 0) this.settle(note, note.grade!, note.headDelta, false, stats, results)
  }
}

/**
 * 自动演示：合成输入样本（技术总结 §8.9）。
 * 保留目标引用，按谱面时刻模拟命中。
 */
export class AutoplaySampler {
  private cursor = 0

  reset(): void {
    this.cursor = 0
  }

  collect(scene: Scene, clock: number, lead: number, out: FrameSamples): void {
    const notes = scene.notes
    while (this.cursor < notes.length && notes[this.cursor].settled) this.cursor++

    for (let i = this.cursor; i < notes.length; i++) {
      const note = notes[i]
      if (note.settled || note.locked) continue
      const delta = note.time - clock
      if (delta > lead) break

      const sample: JudgeSample = { x: note.x, y: note.y, target: note }
      if (note.kind === 'hold' && note.holding) {
        out.contacts.push(sample)
        continue
      }
      switch (note.kind) {
        case 'tap':
        case 'hold':
          out.taps.push(sample)
          break
        case 'drag':
          out.contacts.push(sample)
          break
        case 'flick':
          out.moves.push(sample)
          break
      }
    }
  }
}

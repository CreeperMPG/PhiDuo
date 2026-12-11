import { LAYOUT, TIMING } from './constants.ts'
import type { Scene, NoteState } from './scene.ts'
import type { Stats } from './stats.ts'
import type { JudgeGrade } from './types.ts'

/** 一帧内的判定样本。自动演示与手动输入共用同一套结构。 */
export interface JudgeSample {
  x: number
  y: number
  /** Tap 样本是否已被消费（一次按下只判一个音符） */
  used: boolean
  /**
   * 「抑制 Bad」：Drag / Flick 在提前阶段会给判定区内的 Tap 样本打上这个标记，
   * 避免玩家为了接 Drag/Flick 提前按下的手指被误判成提前 Bad。
   */
  suppressBad: boolean
  /**
   * 来源指针（手动输入才有）。一次滑动只能消费一个 Flick，
   * 消费后把 pointer.gestureConsumed 置 true。
   */
  pointer: { gestureConsumed: boolean } | null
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
   * 提前命中时就是“点击那一刻音符所在的位置”，而不是判定线上的落点。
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

/**
 * 时间差 → 等级（不含超时 Miss）。
 *
 * 参考真机/参考实现的分档（± 为提前/延后）：
 *   > +160ms            → Bad（只有 Tap 会走到这里）
 *   +80 ~ +160ms        → Good
 *   −80 ~ +80ms         → Perfect
 *   −160 ~ −80ms        → Good，但**过线后的前两帧**宽容为 Perfect（低帧保护）
 */
export function gradeFor(delta: number, passedFrames = 0): JudgeGrade {
  if (delta > TIMING.good) return 'bad'
  if (delta > TIMING.perfect) return 'good'
  if (delta <= -TIMING.perfect && passedFrames >= 2) return 'good'
  return 'perfect'
}

/** 沿判定线方向的横向距离（命中判据） */
export function lateralDistance(note: NoteState, x: number, y: number): number {
  return Math.abs((x - note.x) * note.tanX + (y - note.y) * note.tanY)
}

/** 横向 + 法向距离（多押抢最近用的排序键） */
export function pickDistance(note: NoteState, x: number, y: number): number {
  const dx = x - note.x
  const dy = y - note.y
  return Math.abs(dx * note.tanX + dy * note.tanY) + Math.abs(dx * note.tanY - dy * note.tanX)
}

/**
 * 判定系统：每帧把“输入样本 × 场景状态”推进成判定结果。
 * 顺序为 Drag → Flick → Tap/Hold（见技术总结 §8.3）。
 */
const JUDGE_GROUPS: readonly (readonly NoteState['kind'][])[] = [['drag'], ['flick'], ['tap', 'hold']]

export class JudgementSystem {
  private cursor = 0
  private readonly playbackSpeed: number

  constructor(playbackSpeed = 1) {
    this.playbackSpeed = playbackSpeed
  }

  reset(): void {
    this.cursor = 0
  }

  update(scene: Scene, clock: number, stats: Stats, results: JudgeResult[], samples: FrameSamples): void {
    const notes = scene.notes
    const halfWidth = LAYOUT.judgeHalfWidth * scene.width
    while (this.cursor < notes.length && notes[this.cursor].settled) this.cursor++

    for (const group of JUDGE_GROUPS) {
      for (let i = this.cursor; i < notes.length; i++) {
        const note = notes[i]
        const delta = (note.time - clock) / this.playbackSpeed
        if (delta > 0.2) break
        if (note.settled || !group.includes(note.kind)) continue
        if (note.kind !== 'tap' && delta > TIMING.good) continue

        if (!note.holding && delta < -TIMING.good && note.passedFrames > TIMING.missFrames) {
          this.settle(note, 'miss', delta, false, stats, results)
        } else if (note.kind === 'drag') {
          this.updateDrag(note, delta, halfWidth, stats, results, samples)
        } else if (note.kind === 'flick') {
          this.updateFlick(scene, i, note, delta, clock, halfWidth, stats, results, samples)
        } else {
          this.updateTapOrHold(scene, i, note, delta, clock, halfWidth, stats, results, samples)
        }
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

  private updateDrag(
    note: NoteState,
    delta: number,
    halfWidth: number,
    stats: Stats,
    results: JudgeResult[],
    samples: FrameSamples,
  ): void {
    // 提前阶段：判定区内的 Tap 样本先打「抑制 Bad」，免得接 Drag 的手指被判提前 Bad
    if (delta > 0) {
      for (const sample of samples.taps) {
        if (lateralDistance(note, sample.x, sample.y) <= halfWidth) sample.suppressBad = true
      }
    }
    if (!note.locked) {
      for (const sample of samples.contacts) {
        if (lateralDistance(note, sample.x, sample.y) <= halfWidth) {
          note.locked = true
          break
        }
      }
    }
    // 锁定后要等到线才加分，防止提前刷分
    if (note.locked && delta <= 0) {
      this.settle(note, 'perfect', 0, false, stats, results)
    }
  }

  private updateFlick(
    scene: Scene,
    index: number,
    note: NoteState,
    delta: number,
    clock: number,
    halfWidth: number,
    stats: Stats,
    results: JudgeResult[],
    samples: FrameSamples,
  ): void {
    // Flick 在提前或尚未锁定时都会抑制 Tap 的提前 Bad
    if (delta > 0 || !note.locked) {
      for (const sample of samples.taps) {
        if (lateralDistance(note, sample.x, sample.y) <= halfWidth) sample.suppressBad = true
      }
    }
    if (!note.locked) {
      for (const sample of samples.moves) {
        if (lateralDistance(note, sample.x, sample.y) > halfWidth) continue
        if (sample.pointer && sample.pointer.gestureConsumed) continue
        const candidate = this.pickNearest(scene, index, note, sample, clock, halfWidth)
        candidate.locked = true
        // 一次滑动只点亮一个 Flick
        if (sample.pointer) sample.pointer.gestureConsumed = true
        if (candidate === note) break
      }
    }
    if (note.locked && delta <= 0) {
      this.settle(note, 'perfect', 0, false, stats, results)
    }
  }

  private updateTapOrHold(
    scene: Scene,
    index: number,
    note: NoteState,
    delta: number,
    clock: number,
    halfWidth: number,
    stats: Stats,
    results: JudgeResult[],
    samples: FrameSamples,
  ): void {
    const bpm = scene.chart.lines[note.lineIndex].bpm
    // 长按进行中：续命与尾判
    if (note.holding) {
      const tailDelta = delta + note.holdSeconds / this.playbackSpeed
      if (tailDelta < TIMING.holdTailGrace) {
        if (note.grade === null) {
          note.grade = note.holdGrade ?? 'perfect'
          stats.apply(note.grade, note.headDelta, true)
        }
        if (tailDelta <= 0) this.settle(note, note.grade, note.headDelta, false, stats, results)
        return
      }

      const contact = samples.contacts.some(sample => lateralDistance(note, sample.x, sample.y) <= halfWidth)
      if (!contact) {
        this.settle(note, 'miss', note.headDelta, false, stats, results)
        return
      }
      // 按住期间每半拍（八分音符）在判定线上闪一次命中特效。
      // 判定线位置 = 音符位置沿法线退回 distance。
      if (clock >= note.holdPulseAt) {
        note.holdPulseAt = clock + 30 / Math.max(1e-6, bpm)
        results.push({
          note,
          grade: note.holdGrade ?? 'perfect',
          delta: 0,
          head: true,
          x: note.x - note.distance * note.tanY,
          y: note.y + note.distance * note.tanX,
          pulse: true,
        })
      }
      return
    }

    for (const sample of samples.taps) {
      if (sample.used) continue
      if (lateralDistance(note, sample.x, sample.y) > halfWidth) continue

      // 抢最近：同刻（10ms 内）的邻近音符里，取物理距离最近的那个
      const cand = this.pickNearest(scene, index, note, sample, clock, halfWidth)
      const candDelta = (cand.time - clock) / this.playbackSpeed
      sample.used = true

      if (candDelta > TIMING.badEarly) {
        // 提前太多：只有 Tap 有 Bad，其余音符既不判 Bad 也不消费样本
        if (cand.kind !== 'tap' || sample.suppressBad) {
          sample.used = false
          continue
        }
        this.settle(cand, 'bad', candDelta, false, stats, results)
      } else if (cand.kind === 'tap') {
        this.settle(cand, gradeFor(candDelta, cand.passedFrames), candDelta, false, stats, results)
      } else {
        const candBpm = scene.chart.lines[cand.lineIndex].bpm
        cand.holding = true
        cand.holdGrade = gradeFor(candDelta, cand.passedFrames)
        cand.holdStart = clock
        cand.headDelta = candDelta
        // 第一颗脉冲特效在半个八分音符之后
        cand.holdPulseAt = clock + 30 / Math.max(1e-6, candBpm)
        this.settle(cand, cand.holdGrade, candDelta, true, stats, results)
      }
      // 样本被判给「邻近音符」时不能结束：当前音符还没拿到自己的样本，
      // 否则同刻多指时（例如双押里靠前的音符不是离按下点最近的那颗）
      // 会把样本让给邻居后自己再也拿不到，最终误判成 Miss。
      if (cand === note) break
    }
  }

  /** 在「自己 + 10ms 内的后续音符」中挑物理距离最近的候选 */
  private pickNearest(
    scene: Scene,
    index: number,
    note: NoteState,
    sample: JudgeSample,
    clock: number,
    halfWidth: number,
  ): NoteState {
    const notes = scene.notes
    let cand = note
    let best = pickDistance(note, sample.x, sample.y)
    for (let j = index + 1; j < notes.length; j++) {
      const near = notes[j]
      if ((near.time - note.time) / this.playbackSpeed > 0.01) break
      if (near.settled || near.holding || near.locked) continue
      if (note.kind === 'flick' ? near.kind !== 'flick' : near.kind !== 'tap' && near.kind !== 'hold') continue
      const nearDelta = (near.time - clock) / this.playbackSpeed
      if (nearDelta > 0.2) break
      if (near.kind !== 'tap' && nearDelta > TIMING.good) continue
      if (lateralDistance(near, sample.x, sample.y) > halfWidth) continue
      const dist = pickDistance(near, sample.x, sample.y)
      if (dist < best) {
        cand = near
        best = dist
      }
    }
    return cand
  }
}

/**
 * 自动演示：合成输入样本（技术总结 §8.9）。
 * 样本位置就是音符当前位置，因此距离恒为 0，评级必为 Perfect。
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
      if (note.settled) continue
      const delta = note.time - clock
      if (delta > lead) break

      const sample: JudgeSample = { x: note.x, y: note.y, used: false, suppressBad: false, pointer: null }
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

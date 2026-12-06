import { SCORE } from './constants.ts'
import type { JudgeGrade } from './types.ts'

/**
 * 统计层：连击、计数、分数、准确率。
 * 只接收判定结果，不参与场景求值与绘制。
 */
export class Stats {
  readonly total: number
  perfect = 0
  good = 0
  bad = 0
  miss = 0
  combo = 0
  maxCombo = 0
  /** 提前 Good 次数 */
  early = 0
  /** 延后 Good 次数 */
  late = 0
  /** 最近一次 Tap/Hold 头判偏移（秒，Early 为正） */
  lastDelta = 0
  private deltaSum = 0
  private deltaCount = 0

  constructor(total: number) {
    this.total = total
  }

  reset(): void {
    this.perfect = 0
    this.good = 0
    this.bad = 0
    this.miss = 0
    this.combo = 0
    this.maxCombo = 0
    this.early = 0
    this.late = 0
    this.lastDelta = 0
    this.deltaSum = 0
    this.deltaCount = 0
  }

  get judged(): number {
    return this.perfect + this.good + this.bad + this.miss
  }

  /** 0–1_000_000，按谱面音符总数归一 */
  get score(): number {
    if (this.total === 0) return 0
    const value =
      SCORE.judgeWeight * this.perfect +
      SCORE.judgeWeight * SCORE.goodValue * this.good +
      SCORE.comboWeight * this.maxCombo
    return Math.min(1_000_000, Math.round((1_000_000 * value) / this.total))
  }

  get accuracy(): number {
    const judged = this.judged
    if (judged === 0) return 1
    return (this.perfect + SCORE.goodValue * this.good) / judged
  }

  get rank(): string {
    const score = this.score
    if (score >= 1_000_000) return 'Φ'
    if (score >= 960_000) return 'V'
    if (score >= 920_000) return 'S'
    if (score >= 880_000) return 'A'
    if (score >= 820_000) return 'B'
    if (score >= 700_000) return 'C'
    return 'F'
  }

  /** 判定线颜色状态：ap 全 Perfect / fc 无 Bad 无 Miss / normal */
  get lineState(): 'ap' | 'fc' | 'normal' {
    if (this.bad > 0 || this.miss > 0) return 'normal'
    if (this.good > 0) return 'fc'
    return 'ap'
  }

  apply(grade: JudgeGrade, delta: number, countForTiming: boolean): void {
    if (grade === 'perfect') {
      this.perfect++
      this.combo++
    } else if (grade === 'good') {
      this.good++
      this.combo++
    } else if (grade === 'bad') {
      this.bad++
      this.combo = 0
    } else {
      this.miss++
      this.combo = 0
    }
    if (this.combo > this.maxCombo) this.maxCombo = this.combo

    if (countForTiming) {
      this.lastDelta = delta
      this.deltaSum += delta
      this.deltaCount++
      if (grade === 'good' && delta > 0) this.early++
      if (grade === 'good' && delta < 0) this.late++
    }
  }

  /** 平均偏移（秒，Early 为正） */
  get averageDelta(): number {
    return this.deltaCount === 0 ? 0 : this.deltaSum / this.deltaCount
  }
}

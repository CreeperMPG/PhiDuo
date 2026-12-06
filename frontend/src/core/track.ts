import { lastIndexAtOrBefore } from './util.ts'

/** 线性插值轨道：判定线位置 / 角度 / 透明度 */
export interface TrackKey {
  t0: number
  t1: number
  v0: number
  v1: number
}

/**
 * 以秒为单位的线性插值轨道。事件按起点升序，允许首尾相接；
 * 查询时间落在事件之外时保持端点值（不外推）。
 */
export class ValueTrack {
  readonly keys: Float64Array
  private readonly t0: Float64Array
  private readonly t1: Float64Array
  private readonly v0: Float64Array
  private readonly v1: Float64Array
  readonly fallback: number

  constructor(list: TrackKey[], fallback: number) {
    this.fallback = fallback
    const n = list.length
    this.t0 = new Float64Array(n)
    this.t1 = new Float64Array(n)
    this.v0 = new Float64Array(n)
    this.v1 = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      this.t0[i] = list[i].t0
      this.t1[i] = list[i].t1
      this.v0[i] = list[i].v0
      this.v1[i] = list[i].v1
    }
    this.keys = this.t0
  }

  sample(t: number): number {
    const n = this.t0.length
    if (n === 0) return this.fallback
    if (t <= this.t0[0]) return this.v0[0]
    const i = lastIndexAtOrBefore(this.t0, t)
    if (i < 0) return this.v0[0]
    if (t >= this.t1[i]) return this.v1[i]
    const span = this.t1[i] - this.t0[i]
    if (span <= 0) return this.v1[i]
    return this.v0[i] + ((this.v1[i] - this.v0[i]) * (t - this.t0[i])) / span
  }
}

/** 速度事件（分段常量） */
export interface SpeedEvent {
  t0: number
  t1: number
  value: number
}

interface SpeedSegment {
  t0: number
  value: number
  startPos: number
}

/**
 * 滚动位置轨道：P(t) = A_j + (t - t0_j) × value_j。
 * startPos 是每个分段的起点前缀和，查询时只做一次乘加。
 */
export class SpeedTrack {
  private readonly segs: SpeedSegment[]
  private readonly starts: Float64Array

  constructor(events: SpeedEvent[], fallback = 1) {
    const sorted = events
      .filter((e) => Number.isFinite(e.t0))
      .slice()
      .sort((a, b) => a.t0 - b.t0)

    if (sorted.length === 0) {
      this.segs = [{ t0: 0, value: fallback, startPos: 0 }]
      this.starts = Float64Array.from([0])
      return
    }

    const segs: SpeedSegment[] = []
    let cursor = sorted[0].t0
    let value = sorted[0].value
    let pos = sorted[0].t0 * value

    for (const ev of sorted) {
      const start = Math.max(ev.t0, cursor)
      const end = Math.max(ev.t1, start)
      if (start > cursor) {
        // 事件之间的空洞：用上一个速度补齐，保证位置连续
        segs.push({ t0: cursor, value, startPos: pos })
        pos += (start - cursor) * value
      }
      segs.push({ t0: start, value: ev.value, startPos: pos })
      pos += (end - start) * ev.value
      cursor = end
      value = ev.value
    }

    this.segs = segs
    this.starts = Float64Array.from(segs.map((s) => s.t0))
  }

  /** 谱面钟 t 处的滚动位置 */
  samplePos(t: number): number {
    const segs = this.segs
    if (segs.length === 0) return t
    const i = lastIndexAtOrBefore(this.starts, t)
    const seg = i < 0 ? segs[0] : segs[i]
    return seg.startPos + (t - seg.t0) * seg.value
  }
}

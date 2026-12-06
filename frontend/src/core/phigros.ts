import { SpeedTrack, ValueTrack } from './track.ts'
import { readBlockAreas } from './blockArea.ts'
import type { TrackKey } from './track.ts'
import type { Chart, ChartLine, ChartNote, NoteKind } from './types.ts'

/**
 * Phigros 谱面（formatVersion 3）解析。
 *
 * 同时兼容两种时间写法：
 *  - 官方谱面：`time` 是数字，单位 1/32 拍；
 *  - 自制谱面：`time` 是 [整数拍, 分子, 分母] 数组。
 * 两者在 ticksOf() 里统一成 tick，再乘 1.875 / bpm 得到秒。
 */

interface RawEvent {
  t0: number
  t1: number
  a: number
  b: number
}

type RawRecord = Record<string, unknown>

const KIND_BY_TYPE: Record<number, NoteKind> = {
  1: 'tap',
  2: 'drag',
  3: 'hold',
  4: 'flick',
}

/**
 * 时间值 → 1/32 拍（tick）。
 *
 * - 官方谱面：直接是数字，单位就是 1/32 拍；
 * - 自制谱面：是 [整数拍, 分子, 分母] 数组，先换算成拍再 ×32。
 *
 * 两种写法最终统一到 tick，后续只做一次 `× 1.875 / bpm` 得到秒。
 */
export function ticksOf(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  if (Array.isArray(value)) {
    const whole = Number(value[0]) || 0
    const num = Number(value[1]) || 0
    const den = Number(value[2]) || 1
    return (whole + (den === 0 ? 0 : num / den)) * 32
  }
  return 0
}

function numOf(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** 归一化事件：排序、修正倒序、裁剪重叠 */
function normalize(events: RawEvent[]): RawEvent[] {
  events.sort((x, y) => x.t0 - y.t0)
  for (let i = 0; i < events.length; i++) {
    const cur = events[i]
    if (!Number.isFinite(cur.t1) || cur.t1 < cur.t0) cur.t1 = cur.t0
    const next = events[i + 1]
    if (next && cur.t1 > next.t0) cur.t1 = Math.max(cur.t0, next.t0)
  }
  return events
}

function readEvents(raw: unknown, secondsPerTick: number): RawEvent[] {
  if (!Array.isArray(raw)) return []
  const out: RawEvent[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as RawRecord
    out.push({
      t0: ticksOf(rec.startTime) * secondsPerTick,
      t1: ticksOf(rec.endTime) * secondsPerTick,
      a: numOf(rec.start, 0),
      b: numOf(rec.end, 0),
    })
  }
  return normalize(out)
}

function toTrack(events: RawEvent[], fallback: number): ValueTrack {
  const keys: TrackKey[] = events.map((e) => ({ t0: e.t0, t1: e.t1, v0: e.a, v1: e.b }))
  return new ValueTrack(keys, fallback)
}

function parseLine(raw: RawRecord, index: number): { line: ChartLine; notes: ChartNote[] } {
  const bpm = Math.max(1e-6, numOf(raw.bpm, 120))
  // 1 tick = 1/32 拍 = (60 / bpm) / 32 秒 = 1.875 / bpm
  const secondsPerTick = 1.875 / bpm

  // 速度事件：单值，用于滚动位置积分
  const speedRaw: { t0: number; t1: number; value: number }[] = []
  if (Array.isArray(raw.speedEvents)) {
    for (const item of raw.speedEvents as RawRecord[]) {
      if (!item || typeof item !== 'object') continue
      speedRaw.push({
        t0: ticksOf(item.startTime) * secondsPerTick,
        t1: ticksOf(item.endTime) * secondsPerTick,
        value: numOf(item.value, 1),
      })
    }
    speedRaw.sort((a, b) => a.t0 - b.t0)
    for (let i = 0; i < speedRaw.length; i++) {
      if (speedRaw[i].t1 < speedRaw[i].t0) speedRaw[i].t1 = speedRaw[i].t0
      const next = speedRaw[i + 1]
      if (next && speedRaw[i].t1 > next.t0) speedRaw[i].t1 = Math.max(speedRaw[i].t0, next.t0)
    }
  }
  const speed = new SpeedTrack(speedRaw, 1)

  const moveX = toTrack(readEvents(raw.judgeLineMoveEvents, secondsPerTick), 0.5)
  const rotate = toTrack(readEvents(raw.judgeLineRotateEvents, secondsPerTick), 0)
  const alpha = toTrack(readEvents(raw.judgeLineDisappearEvents, secondsPerTick), 1)

  // 纵向位置：v1 谱面没有 start2 / end2，按 0.5 处理（画面垂直居中）
  const moveYEvents: RawEvent[] = []
  if (Array.isArray(raw.judgeLineMoveEvents)) {
    for (const item of raw.judgeLineMoveEvents as RawRecord[]) {
      if (!item || typeof item !== 'object') continue
      moveYEvents.push({
        t0: ticksOf(item.startTime) * secondsPerTick,
        t1: ticksOf(item.endTime) * secondsPerTick,
        a: numOf(item.start2, 0.5),
        b: numOf(item.end2, 0.5),
      })
    }
  }
  const moveY = toTrack(normalize(moveYEvents), 0.5)

  const line: ChartLine = {
    index,
    bpm,
    speed,
    moveX,
    moveY,
    rotate,
    alpha,
  }

  const notes: ChartNote[] = []
  const pushNotes = (list: unknown, above: boolean) => {
    if (!Array.isArray(list)) return
    for (const item of list as RawRecord[]) {
      if (!item || typeof item !== 'object') continue
      const kind = KIND_BY_TYPE[numOf(item.type, 0)]
      if (!kind) continue
      const time = ticksOf(item.time) * secondsPerTick
      const holdSeconds = kind === 'hold' ? Math.max(0, ticksOf(item.holdTime) * secondsPerTick) : 0
      const noteSpeed = numOf(item.speed, 1)
      notes.push({
        id: 0,
        kind,
        lineIndex: index,
        above,
        time,
        holdSeconds,
        positionX: numOf(item.positionX, 0),
        speed: noteSpeed,
        floorPosition: numOf(item.floorPosition, speed.samplePos(time)),
        holdFloorLength: kind === 'hold' ? noteSpeed * holdSeconds : 0,
        multi: false,
      })
    }
  }
  pushNotes(raw.notesAbove, true)
  pushNotes(raw.notesBelow, false)

  return { line, notes }
}

/** 解析 Phigros 谱面 JSON。失败时抛出带说明的 Error。 */
export function parsePhigrosChart(json: unknown, name: string): Chart {
  if (!json || typeof json !== 'object') throw new Error('谱面不是合法的 JSON 对象')
  const root = json as RawRecord
  const rawLines = root.judgeLineList
  if (!Array.isArray(rawLines) || rawLines.length === 0) throw new Error('谱面缺少 judgeLineList')

  const offset = numOf(root.offset, 0)

  const lines: ChartLine[] = []
  const allNotes: ChartNote[] = []
  for (let i = 0; i < rawLines.length; i++) {
    const parsed = parseLine(rawLines[i] as RawRecord, i)
    lines.push(parsed.line)
    for (const note of parsed.notes) allNotes.push(note)
  }

  if (allNotes.length === 0) throw new Error('谱面里没有任何音符')

  allNotes.sort((a, b) => a.time - b.time || a.lineIndex - b.lineIndex)
  for (let i = 0; i < allNotes.length; i++) allNotes[i].id = i

  // 多押标记：同一时刻（毫秒粒度）有 2 个以上音符
  let start = 0
  while (start < allNotes.length) {
    const key = Math.round(allNotes[start].time * 1000)
    let end = start
    while (end + 1 < allNotes.length && Math.round(allNotes[end + 1].time * 1000) === key) end++
    if (end > start) {
      for (let i = start; i <= end; i++) allNotes[i].multi = true
    }
    start = end + 1
  }

  let maxTime = 0
  for (const note of allNotes) maxTime = Math.max(maxTime, note.time + note.holdSeconds)

  return {
    name,
    offset,
    duration: maxTime + 0.5,
    lines,
    notes: allNotes,
    totalNotes: allNotes.length,
    blockAreas: readBlockAreas(root.blockAreaList),
  }
}

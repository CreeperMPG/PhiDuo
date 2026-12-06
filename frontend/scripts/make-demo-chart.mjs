/**
 * 生成 public/demo/demo.json —— 一段覆盖四种音符、双押、变速、
 * 移动/旋转判定线的演示谱面（无音频，BPM 128，约 64 拍）。
 *
 * 用法：node scripts/make-demo-chart.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const BPM = 128
const SECONDS_PER_BEAT = 60 / BPM

/**
 * 拍 → 官方谱面时间（1/32 拍为单位的数字）。
 * 自制谱/部分编辑器会用 [整数拍, 分子, 分母] 数组，解析器两种都认。
 */
function timeOf(beat) {
  return Math.round(beat * 32 * 1e6) / 1e6
}

const TYPE = { tap: 1, drag: 2, hold: 3, flick: 4 }

function makeSpeedEvents(list) {
  let position = 0
  const segments = []
  for (const event of list) {
    const length = (event.end - event.start) * SECONDS_PER_BEAT
    segments.push({ start: event.start, end: event.end, value: event.value, position })
    position += length * event.value
  }
  return {
    segments,
    positionAt(beat) {
      const seg = segments.find((s) => beat >= s.start && beat <= s.end) ?? segments[segments.length - 1]
      if (!seg) return 0
      return seg.position + (beat - seg.start) * SECONDS_PER_BEAT * seg.value
    },
  }
}

function buildLine({ speedEvents, moveEvents, rotateEvents, disappearEvents, above, below }) {
  const speed = makeSpeedEvents(speedEvents)
  const toNote = (note) => ({
    type: TYPE[note.type],
    time: timeOf(note.beat),
    positionX: note.x,
    holdTime: note.type === 'hold' ? timeOf(note.holdBeats ?? 1) : 0,
    speed: note.speed ?? 1,
    floorPosition: speed.positionAt(note.beat),
  })

  return {
    bpm: BPM,
    speedEvents: speedEvents.map((e) => ({
      startTime: timeOf(e.start),
      endTime: timeOf(e.end),
      value: e.value,
    })),
    judgeLineMoveEvents: moveEvents.map((e) => ({
      startTime: timeOf(e.start),
      endTime: timeOf(e.end),
      start: e.x0,
      end: e.x1,
      start2: e.y0,
      end2: e.y1,
    })),
    judgeLineRotateEvents: rotateEvents.map((e) => ({
      startTime: timeOf(e.start),
      endTime: timeOf(e.end),
      start: e.from,
      end: e.to,
    })),
    judgeLineDisappearEvents: disappearEvents.map((e) => ({
      startTime: timeOf(e.start),
      endTime: timeOf(e.end),
      start: e.from,
      end: e.to,
    })),
    notesAbove: above.map(toNote),
    notesBelow: below.map(toNote),
    numOfNotes: above.length + below.length,
  }
}

// ── 线路 1：主判定线 ────────────────────────────────────────────────
const line1Above = []
const line1Below = []
const tap = (beat, x, extra = {}) => line1Above.push({ type: 'tap', beat, x, ...extra })
const drag = (beat, x) => line1Above.push({ type: 'drag', beat, x })
const flick = (beat, x) => line1Above.push({ type: 'flick', beat, x })
const hold = (beat, x, holdBeats, extra = {}) => line1Above.push({ type: 'hold', beat, x, holdBeats, ...extra })

// 8–16 拍：四分音符，左右交替
for (let beat = 8; beat < 16; beat++) {
  tap(beat, [-3, 0, 3][beat % 3])
}

// 16–24 拍：八分音符阶梯
for (let beat = 16; beat < 24; beat += 0.5) {
  tap(beat, -4 + ((beat - 16) % 4) * 2)
}

// 24–32 拍：长按 + 拖拽
hold(24, -3, 4)
hold(28, 3, 4)
for (let beat = 24; beat < 32; beat += 0.5) {
  drag(beat, beat % 2 === 0 ? -1 : 1)
}

// 32–40 拍：Flick + 双押
for (let beat = 32; beat < 40; beat++) {
  flick(beat, beat % 2 === 0 ? -2 : 2)
  tap(beat + 0.5, 0)
}
for (let beat = 32; beat < 40; beat += 2) {
  tap(beat, -4)
  tap(beat, 4) // 与上一个同刻 → 双押贴图
}

// 40–48 拍：双押和弦，附带下方音符
for (let beat = 40; beat < 48; beat += 2) {
  tap(beat, -3)
  tap(beat, 3)
  line1Below.push({ type: 'tap', beat: beat + 1, x: 0 })
}

// 48–56 拍：混合
for (let beat = 48; beat < 56; beat += 0.5) {
  if (beat % 2 === 0) tap(beat, -2.5)
  else drag(beat, 2.5)
}
hold(48, 0, 6)
flick(52, -1)
flick(54, 1)

// 56–64 拍：收尾爆发
for (let beat = 56; beat < 63; beat += 0.25) {
  tap(beat, 4 - ((beat - 56) % 4) * 2)
}
hold(63, 0, 1)

// ── 线路 2：32 拍后出现、带旋转的副判定线 ───────────────────────────
const line2Above = []
for (let beat = 36; beat < 56; beat += 1) {
  line2Above.push({ type: 'tap', beat, x: ((beat - 36) % 3) - 1 })
}

const line1 = buildLine({
  speedEvents: [
    { start: 0, end: 16, value: 1 },
    { start: 16, end: 32, value: 1.4 },
    { start: 32, end: 48, value: 1 },
    { start: 48, end: 64, value: 1.2 },
  ],
  moveEvents: [
    { start: 0, end: 8, x0: 0.5, x1: 0.5, y0: 0.5, y1: 0.5 },
    { start: 8, end: 16, x0: 0.5, x1: 0.5, y0: 0.5, y1: 0.44 },
    { start: 16, end: 24, x0: 0.5, x1: 0.5, y0: 0.44, y1: 0.56 },
    { start: 24, end: 32, x0: 0.5, x1: 0.5, y0: 0.56, y1: 0.5 },
    { start: 32, end: 64, x0: 0.5, x1: 0.5, y0: 0.5, y1: 0.5 },
  ],
  rotateEvents: [
    { start: 0, end: 16, from: 0, to: 0 },
    { start: 16, end: 24, from: 0, to: 12 },
    { start: 24, end: 32, from: 12, to: -12 },
    { start: 32, end: 40, from: -12, to: 0 },
    { start: 40, end: 64, from: 0, to: 0 },
  ],
  disappearEvents: [
    { start: 0, end: 2, from: 0, to: 1 },
    { start: 2, end: 64, from: 1, to: 1 },
  ],
  above: line1Above,
  below: line1Below,
})

const line2 = buildLine({
  speedEvents: [{ start: 0, end: 64, value: 1 }],
  moveEvents: [
    { start: 0, end: 32, x0: 0.25, x1: 0.25, y0: 0.28, y1: 0.28 },
    { start: 32, end: 44, x0: 0.25, x1: 0.75, y0: 0.28, y1: 0.24 },
    { start: 44, end: 56, x0: 0.75, x1: 0.25, y0: 0.24, y1: 0.28 },
    { start: 56, end: 64, x0: 0.25, x1: 0.25, y0: 0.28, y1: 0.28 },
  ],
  rotateEvents: [
    { start: 0, end: 32, from: 0, to: 0 },
    { start: 32, end: 44, from: 0, to: 25 },
    { start: 44, end: 56, from: 25, to: -25 },
    { start: 56, end: 64, from: -25, to: 0 },
  ],
  disappearEvents: [
    { start: 0, end: 31, from: 0, to: 0 },
    { start: 31, end: 32, from: 0, to: 1 },
    { start: 32, end: 60, from: 1, to: 1 },
    { start: 60, end: 64, from: 1, to: 0 },
  ],
  above: line2Above,
  below: [],
})

const chart = {
  formatVersion: 3,
  offset: 0,
  judgeLineList: [line1, line2],
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outPath = resolve(root, 'tests/demo/demo.json')
mkdirSync(dirname(outPath), { recursive: true })
writeFileSync(outPath, JSON.stringify(chart, null, 2))

const total = line1.numOfNotes + line2.numOfNotes
console.log(`wrote ${outPath} — ${total} notes, ${chart.judgeLineList.length} judge lines`)

// ── 第二个演示：双押长条（_mh 高亮贴图）─────────────────────────────
// 同刻的多个 Hold 会被标记为 multi，头和身体都换用 *_mh 贴图。
const mhNotes = []
const mhHold = (beat, x, holdBeats) => mhNotes.push({ type: 'hold', beat, x, holdBeats })
const mhTap = (beat, x) => mhNotes.push({ type: 'tap', beat, x })

// 4 拍起：每对长条左右对称，长度递增；中间偶尔补一个 Tap 构成三押
mhHold(2, -2, 1)
mhHold(2, 2, 1)

mhHold(4, -3, 2)
mhHold(4, 3, 2)

mhHold(8, -4, 4)
mhHold(8, 4, 4)
mhTap(8, 0)

mhHold(14, -4, 4)
mhHold(14, 4, 4)

mhHold(20, -2, 2)
mhHold(20, 2, 2)
mhTap(21, 0)

mhHold(24, -5, 6)
mhHold(24, 5, 6)

mhHold(32, -3, 2)
mhHold(32, 3, 2)
mhTap(33, 0)

const mhLine = buildLine({
  speedEvents: [{ start: 0, end: 40, value: 1 }],
  moveEvents: [{ start: 0, end: 40, x0: 0.5, x1: 0.5, y0: 0.5, y1: 0.5 }],
  rotateEvents: [{ start: 0, end: 40, from: 0, to: 0 }],
  disappearEvents: [
    { start: 0, end: 1, from: 0, to: 1 },
    { start: 1, end: 40, from: 1, to: 1 },
  ],
  above: mhNotes,
  below: [],
})

const mhChart = {
  formatVersion: 3,
  offset: 0,
  judgeLineList: [mhLine],
}
const mhPath = resolve(root, 'tests/demo/demo-mh.json')
writeFileSync(mhPath, JSON.stringify(mhChart, null, 2))
console.log(`wrote ${mhPath} — ${mhNotes.length} notes（双押长条演示）`)

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JudgementSystem, createFrameSamples } from '../src/core/judge.ts'
import { Stats } from '../src/core/stats.ts'
import { PointerInput } from '../src/input/pointerInput.ts'

const point = (x = 0, y = 0) => ({ x, y })
const tap = { taps: [point()] }
const contact = { contacts: [point()] }
const swipe = { moves: [point()] }

function note(kind, time = 1, x = 0) {
  return { kind, time, x, y: 0, tanX: 1, tanY: 0, distance: 0,
    holdSeconds: 1, grade: null, lineIndex: 0 }
}

function game(notes, speed = 1) {
  const scene = { notes, width: 1600, height: 1000, chart: { lines: [{ bpm: 120 }] } }
  const stats = new Stats(notes.length)
  const judge = new JudgementSystem(speed)
  // 用相对首拍的现实毫秒数驱动谱面钟。
  const frame = (ms, input = {}) => {
    judge.update(scene, 1 + ms * speed / 1000, stats, [], { ...createFrameSamples(), ...input })
    return stats
  }
  return frame
}

test('Tap 开区间、横向衰减与变速下的现实时间', () => {
  for (const speed of [0.5, 0.75, 1, 1.3, 1.6]) {
    for (const [ms, grade] of [[-220, null], [-219, 'bad'], [-180, 'bad'], [-179, 'good'],
      [-80, 'good'], [-79, 'perfect'], [79, 'perfect'], [80, 'good'], [179, 'good']]) {
      const n = note('tap')
      game([n], speed)(ms, tap)
      assert.equal(n.grade, grade)
    }
  }
  const n = note('tap', 1, 126)
  const frame = game([n])
  frame(-201, tap)
  assert.equal(n.grade, null)
  frame(-200, tap)
  assert.equal(n.grade, 'bad')
  assert.equal(game([note('tap', 1, 171)])(0, tap).judged, 0)
})

test('重复位置双押、邻近双押与判定线法向加权', () => {
  for (const x of [0, 80]) {
    const frame = game([note('tap'), note('tap', 1, x)])
    assert.equal(frame(0, { taps: [point(x), point()] }).perfect, 2)
  }
  const a = { ...note('tap', 1, 18), y: -150, distance: 300 }
  const b = note('tap', 1, 90)
  game([a, b])(0, tap)
  assert.equal(a.grade, 'perfect')
  assert.equal(b.grade, null)
})

test('黄红键可保护后续蓝键，普通点击不能单独锁定黄红键', () => {
  for (const kind of ['drag', 'flick']) {
    const frame = game([note(kind), note('tap', 1.2)])
    assert.equal(frame(0, tap).judged, 0)
    assert.equal(frame(150).miss, 1)
  }
})

test('Drag 闭区间、Flick 开区间、提前不足 5ms 结算', () => {
  for (const [kind, input, limit] of [['drag', contact, 100], ['flick', swipe, 140]]) {
    const n = note(kind)
    const frame = game([n])
    frame(-limit - 1, input)
    assert.ok(!n.locked)
    frame(-limit, input)
    assert.equal(!!n.locked, kind === 'drag')
    frame(-limit + 1, input)
    assert.ok(n.locked)
    assert.equal(frame(-5).judged, 0)
    assert.equal(frame(-4).perfect, 1)
  }
  assert.equal(game([note('drag')])(100, contact).perfect, 1)
  assert.equal(game([note('drag')])(101, contact).miss, 1)
})

test('稀疏窗口保留末项，密集窗口排除过晚音符', () => {
  assert.equal(game([note('tap')])(184, tap).bad, 1)
  assert.equal(game([note('flick')])(144, swipe).perfect, 1)
  const frame = game([note('tap'), note('tap', 1.2)])
  const stats = frame(184, tap)
  assert.equal(stats.miss, 1)
  assert.equal(stats.perfect, 1)
  const delayed = game([note('hold')])
  assert.equal(delayed(184, tap).judged, 0)
  assert.equal(delayed(1250).judged, 0)
  assert.equal(delayed(1251).miss, 1)
})

test('Hold 提前匹配、进入 Good、提前尾判且只计一次', () => {
  const n = note('hold')
  const frame = game([n])
  frame(-200, { ...tap, ...contact })
  assert.ok(n.clickMatched && !n.holding)
  frame(-179, contact)
  assert.equal(n.holdGrade, 'good')
  assert.equal(frame(780, contact).judged, 0)
  assert.equal(frame(781).good, 1)
  assert.equal(frame(1001).judged, 1)
})

test('Hold 离手 50ms 保护按现实时间，换指可刷新', () => {
  for (const speed of [0.5, 1, 1.6]) {
    const frame = game([note('hold')], speed)
    frame(0, { ...tap, ...contact })
    assert.equal(frame(50).miss, 0)
    frame(51, contact)
    assert.equal(frame(101).miss, 0)
    assert.equal(frame(102).miss, 1)
  }
})

function pointers() {
  globalThis.window = new EventTarget()
  const stage = { width: 1600, height: 1000, flipped: false,
    acceptsPointer: () => true, toLogical(x, y) { return this.flipped ? point(1600-x, 1000-y) : point(x, y) } }
  const input = new PointerInput(stage, window, x => x > 1500)
  function send(type, x) {
    window.dispatchEvent(Object.assign(new Event('pointer' + type), { pointerId: 1, clientX: x, clientY: 100 }))
  }
  function collect(t) {
    const samples = createFrameSamples()
    input.collect(samples, t)
    return samples
  }
  return { input, send, collect, stage }
}

test('Flick 同速跨帧率一致、连续同向不重判、快速反向可立即重判', () => {
  for (const fps of [30, 60, 120, 240]) {
    const { send, collect } = pointers()
    const dt = 1000 / fps
    send('down', 100)
    collect(0)
    send('move', 100 + 1.5 * dt)
    assert.equal(collect(dt).moves.length, 0)
    send('move', 100 + 3.1 * dt)
    const first = collect(2 * dt)
    assert.equal(first.moves.length, 1)
    first.moves[0].pointer.gestureConsumed = true
    send('move', 100 + 4.7 * dt)
    assert.equal(collect(3 * dt).moves.length, 0)
    send('move', 100 + 3.1 * dt)
    assert.equal(collect(4 * dt).moves.length, 1)
    assert.equal(collect(5 * dt).moves.length, 0)
  }
})

test('同帧轻扫松手、转板、噪域屏蔽不继承', () => {
  const { send, collect, stage } = pointers()
  send('down', 100)
  send('move', 150)
  send('up', 150)
  assert.equal(collect(0).moves.length, 1)
  send('down', 200)
  collect(16)
  stage.flipped = true
  send('move', 201)
  const flipped = collect(32)
  assert.equal(flipped.contacts[0].x, 1399)
  assert.equal(flipped.moves.length, 0)
  send('move', 20)
  assert.equal(collect(48).contacts.length, 0)
  send('move', 200)
  assert.equal(collect(64).contacts.length, 0)
  send('up', 200)
  send('down', 200)
  assert.equal(collect(80).contacts.length, 1)
})

test('点锁和点划共用一指，混合双押不受谱面顺序和距离影响', () => {
  for (const kind of ['drag', 'flick']) {
    for (const reverse of [false, true]) {
      for (const x of [0, 70]) {
        const notes = [note(kind), note('tap', 1, x)]
        const frame = game(reverse ? notes.reverse() : notes)
        const stats = frame(0, { ...tap, ...(kind === 'drag' ? contact : swipe) })
        assert.equal(stats.perfect, 2, kind + ' reverse=' + reverse + ' x=' + x)
      }
    }
  }
})

test('同帧点划按落指位置判蓝键，按划动终点判红键', () => {
  const { send, collect } = pointers()
  send('down', 200)
  send('move', 400)
  send('up', 400)
  const frame = game([note('flick', 1, 400), note('tap', 1, 200)])
  assert.equal(frame(0, collect(16)).perfect, 2)
})

test('即时落指独立于下一帧，点划仍能在同一手势命中', () => {
  const { input, send, collect } = pointers()
  const judge = new JudgementSystem()
  const scene = { notes: [note('flick', 1, 400), note('tap', 1, 200), note('tap', 1, 200)],
    width: 1600, height: 1000 }
  const stats = new Stats(3)
  input.onPress = sample => {
    judge.press(scene, 1.075, sample, stats, [])
    return true
  }
  send('down', 200)
  assert.equal(stats.perfect, 1)
  send('move', 400)
  const samples = collect(16)
  assert.equal(samples.taps.length, 0)
  judge.update(scene, 1.091, stats, [], samples)
  assert.equal(stats.perfect, 2)
  assert.equal(stats.judged, 2)
})

test('Hold 头判只触发一次，提前标记仍需等到 Good 窗口', () => {
  for (const time of [0.8, 1.075]) {
    const judge = new JudgementSystem()
    const scene = { notes: [note('hold')], width: 1600, height: 1000, chart: { lines: [{ bpm: 120 }] } }
    const stats = new Stats(1)
    const results = []
    judge.press(scene, time, point(), stats, results)
    assert.equal(results.length, time === 0.8 ? 0 : 1)
    judge.update(scene, time + 0.03, stats, results, { ...createFrameSamples(), ...contact })
    assert.equal(results.length, 1)
    assert.equal(results[0].grade, time === 0.8 ? 'good' : 'perfect')
  }
})

test('正判定延迟等待到期，噪域内不即时触发', () => {
  const { send, input, collect } = pointers()
  const hits = []
  input.onPress = (_, at) => { hits.push(at); return true }
  send('down', 1550)
  assert.equal(hits.length, 0)
  input.reset()
  input.delayMs = 45
  const begin = performance.now()
  send('down', 100)
  collect(begin + 40)
  assert.equal(hits.length, 0)
  collect(performance.now() + 50)
  assert.equal(hits.length, 1)
  assert.ok(hits[0] >= begin + 44)
})

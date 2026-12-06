import { clamp, lerp, degToRad } from './util.ts'

interface Point { x: number; y: number }
interface Key { time: number }
interface MoveKey extends Key { position: Point; easeX: number; easeY: number }
interface ScaleKey extends Key { anchor: Point; scale: Point; easeX: number; easeY: number }
interface RotateKey extends Key { anchor: Point; rotation: number; ease: number }

export interface BlockArea {
  bottomLeft: Point
  topRight: Point
  appear: number
  enable: number
  disable: number
  disappear: number
  subtract: boolean
  moves: MoveKey[]
  scales: ScaleKey[]
  rotations: RotateKey[]
}

export interface BlockAreaPose {
  x: number
  y: number
  width: number
  height: number
  angle: number
  active: boolean
  ready?: boolean
  opacity?: number
  subtract: boolean
}

type Fields = Record<string, unknown>

function fields(value: unknown): Fields {
  return value !== null && typeof value === 'object' ? value as Fields : {}
}

function number(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function point(value: unknown, fallback = 0.5): Point {
  const p = fields(value)
  return { x: number(p.x, fallback), y: number(p.y, fallback) }
}

function keys<T extends Key>(value: unknown, parse: (raw: Fields) => T): T[] {
  if (!Array.isArray(value)) return []
  return value.map(fields).filter(key => Number.isFinite(key.time)).map(parse).sort((a, b) => a.time - b.time)
}

/** 官方噪域的四个时间和全部关键帧使用秒。 */
export function readBlockAreas(value: unknown): BlockArea[] {
  if (!Array.isArray(value)) return []
  const result: BlockArea[] = []
  for (const entry of value) {
    const a = fields(entry)
    if (![a.appearTime, a.enableTime, a.disableTime, a.disappearTime].every(Number.isFinite)) continue
    const appear = number(a.appearTime)
    const enable = Math.max(appear, number(a.enableTime))
    const disable = Math.max(enable, number(a.disableTime))
    const disappear = Math.max(disable, number(a.disappearTime))
    result.push({
      bottomLeft: point(a.bottomLeftPercentage, 0),
      topRight: point(a.topRightPercentage, 1),
      appear, enable, disable, disappear,
      subtract: a.isSubtract === true,
      moves: keys(a.moveEvents, e => ({
        time: number(e.time), position: point(e.endPosition),
        easeX: number(e.easeTypeX), easeY: number(e.easeTypeY),
      })),
      scales: keys(a.scaleEvents, e => ({
        time: number(e.time), anchor: point(e.anchor), scale: point(e.scale, 1),
        easeX: number(e.easeTypeX), easeY: number(e.easeTypeY),
      })),
      rotations: keys(a.rotateEvents, e => ({
        time: number(e.time), anchor: point(e.anchor), rotation: degToRad(-number(e.rotation)),
        ease: number(e.easeType),
      })),
    })
  }
  return result
}

/** 编号与 scripts/reference/official-blockarea-easing.rs 一致。 */
export function blockAreaEase(code: number, progress: number): number {
  const t = clamp(progress, 0, 1)
  if (code === 13) return 0
  if (code === 14) return 1
  if (code === 1) return 1 - Math.cos(t * Math.PI / 2)
  if (code === 2) return Math.sin(t * Math.PI / 2)
  if (code === 3) return (1 - Math.cos(Math.PI * t)) / 2
  if (code < 4 || code > 12 || !Number.isInteger(code)) return t

  const exponent = 2 + Math.floor((code - 4) / 3)
  const mode = (code - 4) % 3
  if (mode === 0) return t ** exponent
  if (mode === 1) return 1 - (1 - t) ** exponent
  return t < 0.5 ? (2 * t) ** exponent / 2 : 1 - (2 - 2 * t) ** exponent / 2
}

function between(time: number, from: Key, to: Key, ease: number): number {
  return time >= to.time ? 1 : blockAreaEase(ease, (time - from.time) / (to.time - from.time))
}

export function sampleBlockArea(area: BlockArea, time: number, w: number, h: number): BlockAreaPose | null {
  if (time < area.appear || time >= area.disappear) return null
  const baseX = (area.bottomLeft.x + area.topRight.x) * w / 2
  const baseY = (1 - (area.bottomLeft.y + area.topRight.y) / 2) * h
  let x = baseX
  let y = baseY
  let sx = area.scales[0]?.scale.x ?? 1
  let sy = area.scales[0]?.scale.y ?? 1
  // 锚点可以随关键帧变化，已完成的变换仍会影响后续中心点。
  for (let i = 1; i < area.scales.length; i++) {
    const from = area.scales[i - 1]
    const to = area.scales[i]
    if (time < from.time) break
    sx = lerp(from.scale.x, to.scale.x, between(time, from, to, from.easeX))
    sy = lerp(from.scale.y, to.scale.y, between(time, from, to, from.easeY))
    if (from.scale.x !== 0) x += (x - from.anchor.x * w) * (sx / from.scale.x - 1)
    if (from.scale.y !== 0) y += (y - (1 - from.anchor.y) * h) * (sy / from.scale.y - 1)
    if (time < to.time) break
  }

  let angle = area.rotations[0]?.rotation ?? 0
  for (let i = 1; i < area.rotations.length; i++) {
    const from = area.rotations[i - 1]
    const to = area.rotations[i]
    if (time < from.time) break
    angle = lerp(from.rotation, to.rotation, between(time, from, to, from.ease))
    const anchorX = from.anchor.x * w
    const anchorY = (1 - from.anchor.y) * h
    const dx = x - anchorX
    const dy = y - anchorY
    const cos = Math.cos(angle - from.rotation)
    const sin = Math.sin(angle - from.rotation)
    x = anchorX + dx * cos - dy * sin
    y = anchorY + dx * sin + dy * cos
    if (time < to.time) break
  }

  const move = area.moves[0]
  if (move) {
    let px = move.position.x
    let py = move.position.y
    for (let i = 1; i < area.moves.length; i++) {
      const from = area.moves[i - 1]
      const to = area.moves[i]
      if (time < from.time) break
      px = lerp(from.position.x, to.position.x, between(time, from, to, from.easeX))
      py = lerp(from.position.y, to.position.y, between(time, from, to, from.easeY))
      if (time < to.time) break
    }
    x += px * w - baseX
    y += (1 - py) * h - baseY
  }

  const width = Math.abs((area.topRight.x - area.bottomLeft.x) * sx * w)
  const height = Math.abs((area.topRight.y - area.bottomLeft.y) * sy * h)
  if (width === 0 || height === 0) return null
  return {
    x, y, width, height, angle,
    active: time >= area.enable && time < area.disable,
    ready: time < area.enable && time >= area.enable - 0.5,
    opacity: time < area.enable && area.appear < area.enable
      ? Math.min(1, Math.max(0, (time - area.appear) / 0.5))
      : 1,
    subtract: area.subtract,
  }
}

export function isBlockedByAreas(areas: readonly BlockAreaPose[], x: number, y: number, viewportHeight: number): boolean {
  let inNormal = false
  let inverted = false
  let inInsetNormal = false
  let expandedInverted = false
  const inset = 0.05 * viewportHeight
  for (const area of areas) {
    if (!area.active) continue
    const dx = x - area.x
    const dy = y - area.y
    const sin = Math.sin(area.angle)
    const cos = Math.cos(area.angle)
    const px = Math.abs(dx * cos + dy * sin)
    const py = Math.abs(dy * cos - dx * sin)
    const halfWidth = area.width / 2
    const halfHeight = area.height / 2
    const inside = px <= halfWidth && py <= halfHeight
    if (area.subtract) {
      if (inside) inverted = !inverted
      if (px <= halfWidth + inset && py <= halfHeight + inset) expandedInverted = !expandedInverted
    } else {
      inNormal ||= inside
      inInsetNormal ||= px <= Math.max(0, halfWidth - inset) && py <= Math.max(0, halfHeight - inset)
    }
  }
  // The original and inset geometries must both describe a blocked region.
  return inNormal !== inverted && inInsetNormal !== expandedInverted
}

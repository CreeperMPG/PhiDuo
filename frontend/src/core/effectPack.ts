import { blockAreaEase } from './blockArea.ts'

export const channels = ['vignette', 'rgbShift', 'glitch', 'distortion', 'grid', 'slash', 'bloom', 'rays', 'burst'] as const
type Channel = typeof channels[number]
type Key = [time: number, value: number, ease?: number]
export type EffectScene = {
  foregroundHud?: boolean
  showIllustration?: boolean
  blockArea?: { style?: 'inherit' | 'reduced', opacity?: number }
}

export function blockAppearance(scene: EffectScene | undefined, reduced: boolean) {
  const config = scene?.blockArea
  const opacity = config?.opacity
  return {
    reduced: reduced || config?.style === 'reduced',
    opacity: typeof opacity === 'number' && Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : 1,
  }
}

export type Scalar = number | string | { source: string, scale?: number, bias?: number }
export type PassSpec = {
  shader?: string
  variant?: number
  from?: number
  until?: number
  enabled?: Scalar
  blend?: 'replace' | 'alpha' | 'add' | 'screen'
  viewport?: [Scalar, Scalar, Scalar, Scalar]
  uniforms?: Record<string, Scalar | Scalar[]>
  samplers?: Record<string, string>
}
export type TextureSpec = {
  width: number, height: number, channels: 1 | 3 | 4
  filter?: 'linear' | 'nearest', wrap?: 'repeat' | 'clamp'
}

export type LocalEffects = {
  event?: import('../game/LevelEvent.ts').LevelEventSpec
  customPasses?: Record<string, PassSpec>
  textureSpecs?: Record<string, TextureSpec>
  hud?: { closeCornerUITime: number, closeAllUITime: number, openCountDownTime?: number, explosion?: number, stop?: number, endAlert?: string, destructAt?: number }
  scene?: EffectScene
  tracks: Record<string, Key[]>
  cuts: { time: number, pos: { x: number, y: number }, lineDir: number, slashDir: number }[][]
  kaleido?: Record<string, number | number[]>
  particleStart?: number
  hideBackground?: number
  particles?: { rate: number, lifetime: number, size: number, velocity: number, force: number }[]
  freeze?: number
  start: number
  passes: string[]
  bindings: Record<string, string>
  shaders: Record<string, [string, string][]>
  textures: Record<string, string>
  settings: Record<string, number[]>
}

export function sampleTrack(keys: Key[], t: number): number {
  if (t <= keys[0][0]) return keys[0][1]
  let lo = 0, hi = keys.length
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1
    if (keys[mid][0] <= t) lo = mid
    else hi = mid
  }
  const [time, from, ease] = keys[lo]
  const next = keys[hi]
  return next ? from + (next[1] - from) * blockAreaEase(ease ?? 0, (t - time) / (next[0] - time)) : from
}

export type EffectPack = {
  secondPhase?: boolean
  difficulty?: string
  levelText?: string
  supplement?: boolean
  localShader?: boolean
  local?: LocalEffects
  songId: string
  tracks: Partial<Record<Channel, Key[]>>
}

export function readEffects(raw: unknown): Map<string, EffectPack> {
  const packs = new Map<string, EffectPack>()
  if (!Array.isArray(raw)) return packs
  for (const item of raw) {
    if (item?.version !== 1 || typeof item.songId !== 'string' || !item.songId || !item.tracks) continue
    const tracks: EffectPack['tracks'] = {}
    for (const name of channels) {
      const keys = item.tracks[name]
      if (!Array.isArray(keys) || !keys.length || keys.length > 8192) continue
      if (keys.every((k, i) => Array.isArray(k) && k.length >= 2 && k.length <= 3
        && Number.isFinite(k[0]) && k[0] >= 0 && (!i || k[0] > keys[i - 1][0])
        && Number.isFinite(k[1]) && k[1] >= 0 && k[1] <= 1
        && (k.length === 2 || (Number.isInteger(k[2]) && k[2] >= 0 && k[2] <= 14)))) {
        tracks[name] = keys
      }
    }
    if (Object.keys(tracks).length || item.localShader === true) packs.set(item.songId, { songId: item.songId, tracks, localShader: item.localShader === true,
      difficulty: item.difficulty, levelText: item.levelText, supplement: item.supplement === true })
  }
  return packs
}

// 用谱面钟二分定位，暂停回退、重开、倍速都不用维护单独的动画时钟。
export function sampleEffects(pack: EffectPack, clock: number, values: Float32Array): boolean {
  let active = false
  for (let i = 0; i < channels.length; i++) {
    const keys = pack.tracks[channels[i]]
    values[i] = 0
    if (!keys || clock < keys[0][0] || clock > keys[keys.length - 1][0]) continue
    values[i] = sampleTrack(keys, clock)
    if (values[i] > 0) active = true
  }
  return active
}

export function matchEffects(pack: EffectPack | undefined, difficulty: string, levelText: string) {
  if (pack?.difficulty && pack.difficulty !== difficulty) return undefined
  if (pack?.levelText && pack.levelText !== levelText) return undefined
  return pack
}

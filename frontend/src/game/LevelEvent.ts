import type { Stats } from '../core/stats.ts'
import type { LocalEffects } from '../core/effectPack.ts'

type Phase = {start:number, end:number, red:number, lock:number, params:Record<string, [number,number,number]>}
export type LevelEventSpec = {kind:'survival', phases:Phase[]}

const clamp = (n:number) => Math.max(0, Math.min(1,n))

// Invert the weighted Unity lock curve in time before evaluating its value.
function lockFade(t:number, cover = false) {
  if (t <= 0 || t >= 1) return 1 - clamp(t)
  let lo = 0, hi = 1
  for (let i = 0; i < 16; i++) {
    const u = (lo+hi)/2
    const x = 3*(1-u)**2*u*.00168634 + u**3 + (cover ? 3*(1-u)*u*u*.00133878 : 0)
    if (x < t) lo = u
    else hi = u
  }
  const u = (lo+hi)/2
  const y1 = cover ? .49908 : .50093
  const y2 = cover ? .9981447 : .9981874
  return 1 - (3*(1-u)**2*u*y1 + 3*(1-u)*u*u*y2 + u**3)
}

// Judgement counts include Hold completions but never visual Hold pulses.
export class LevelEvent {
  private previous = [0,0,0,0]
  failed = false
  uiAlpha = 1
  backgroundShade = 0
  coverAlpha = 0
  locked = false
  flash = 0
  stripes = 0
  progress = 0
  displayed = 1
  get red() { return this.phase!.red }
  private penalty = .06
  private bonus = 0
  private last = -Infinity
  private phase?: Phase
  private params?: [number,number,number]
  private data: LocalEffects
  constructor(data: LocalEffects, spec: LevelEventSpec, difficulty: string, second: boolean) {
    this.data = data
    if (spec.kind === 'survival') {
      this.phase = spec.phases[second ? 1 : 0]
      this.penalty = difficulty === 'EZ' ? .03 : difficulty === 'HD' ? .04 : .06
      this.params = this.phase.params[difficulty] ?? this.phase.params.IN
    }
  }

  private set(name:string, value:number) {
    const key = this.data.tracks[name]?.[0]
    if (key) key[1] = value
  }

  update(t:number, stats:Stats) {
    if (this.failed || t < this.last) return
    const dt = Math.max(0,t - Math.max(this.last,this.phase!.start))
    const blend = clamp(dt * 6)
    this.last = t
    const [p,g,b,m] = this.previous
    const perfect = stats.perfect-p, good = stats.good-g, bad = stats.bad-b, miss = stats.miss-m
    if (perfect || good || bad || miss) this.previous = [stats.perfect,stats.good,stats.bad,stats.miss]
    const phase = this.phase!
    const [initial, drain, gain] = this.params!
    const age = Math.max(0, t-phase.start)
    const lockAge = t - phase.end
    if (phase.lock && lockAge > 0) {
      this.locked = true
      this.backgroundShade = .5
      this.coverAlpha = 0
      this.flash = phase.lock * lockFade(lockAge)
      this.uiAlpha = 1
      return
    }
    if (t >= phase.start) {
      const reward = phase.lock ? gain : gain * Math.max(0,1-.025956284153*age)
      this.bonus += phase.lock
        ? gain * (perfect + good * .5) - this.penalty * (miss + bad)
        : reward * (.4 * perfect + .2 * good - miss - bad)
    }
    const base = initial - .5 * drain * age * age
    this.bonus = Math.min(this.bonus, 1-base)
    // First phase keeps draining past the end of the colour ramp.
    this.failed = base + this.bonus <= 0
    const hp = clamp(base + this.bonus)
    const active = t >= phase.start
    this.displayed += (hp - this.displayed) * blend
    this.uiAlpha = active ? clamp(hp * 20 - 1) : 1
    this.progress = clamp(age / (phase.end - phase.start))
    this.stripes += dt * (100 - Math.sqrt(this.displayed ** 2 * 600)) / 1080
    const preview = phase.lock ? 21.474 : 82.105
    const cover = clamp((t - preview) / (phase.start - preview))
    // The preview darkens the artwork sharply just before the gauge appears.
    // The bar and the notes must not inherit this pre-roll mask.
    this.coverAlpha = active ? .5 * Math.max(0,1-2*this.displayed**2) : 0
    this.backgroundShade = active ? 1 - this.displayed ** 2 : lockFade(1 - cover, true)
    // Older packs tint the entire framebuffer. The gauge now sits behind the notes.
    this.set('hp',this.displayed)
    this.set('red',phase.red)
    this.set('amount',0)
    this.set('lockFlash',0)
  }
}

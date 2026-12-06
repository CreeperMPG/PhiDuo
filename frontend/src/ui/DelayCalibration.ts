import './delay-calibration.css'
import { LAYOUT } from '../core/constants.ts'
import { COLORS } from '../render/theme.ts'

const TRIALS = 4
// The PCM asset repeats the original two-second phrase four times.
const THIRD_BEAT_MS = 1000
const MUSIC_CYCLE_MS = 2000
const FALL_TIME = 800
const HIT_WINDOW = 750
const MAX_SPREAD = 100
const assetBase = import.meta.env.BASE_URL + 'assets/'

export type DelayCalibrationMode = 'judgeDelayMs' | 'audioDelayMs'

export class DelayCalibration {
  readonly dialog = document.createElement('dialog')
  private run = 0
  private frame = 0
  private audio: HTMLAudioElement | null = null

  constructor() {
    this.dialog.className = 'delay-calibration'
    this.dialog.style.setProperty('--calibration-line-color', COLORS.lineAp)
    this.dialog.style.setProperty('--calibration-line-thickness', `${LAYOUT.lineThickness * 100}%`)
    this.dialog.setAttribute('aria-labelledby', 'delay-calibration-title')
    this.dialog.addEventListener('close', () => this.stop())
  }

  open(mode: DelayCalibrationMode, judgeDelay: number, musicVolume: number, normalize: (value: number) => number, save: (value: number) => void): void {
    const music = mode === 'audioDelayMs'
    this.dialog.innerHTML = `
      <h2 id="delay-calibration-title">${music ? '调整谱面延迟' : '调整判定延迟'}</h2>
      <p>${music
        ? '听到第三拍时点击屏幕中的测试区域。若屏幕触控延迟较大，请先调整判定延迟，再来调整谱面延迟。'
        : '上下两个 Tap 与中央判定线重合时，点击测试区域。'}</p>
      <button type="button" class="delay-calibration__stage${music ? '' : ' delay-calibration__stage--judge'}" aria-label="校准点按区域" hidden>
        <span class="delay-calibration__line"></span>
        <img class="delay-calibration__note" src="${assetBase}notes/tap.png" alt="" hidden>
        ${music ? '' : `<img class="delay-calibration__note" src="${assetBase}notes/tap.png" alt="" hidden>`}
      </button>
      <p class="delay-calibration__status" role="status">完成 4 次后取平均值。</p>
      <ol class="delay-calibration__samples" aria-label="四次测量结果" aria-live="polite" hidden>
        ${Array.from({ length: TRIALS }, (_, index) => `<li><span>第 ${index + 1} 次</span><output>—</output></li>`).join('')}
      </ol>
      <div class="delay-calibration__actions">
        <button class="btn" type="button" data-start>开始</button>
        <button class="btn" type="button" data-confirm hidden>确认并保存</button>
        <button class="btn" type="button" data-cancel>返回</button>
      </div>`
    const stage = this.dialog.querySelector<HTMLButtonElement>('.delay-calibration__stage')!
    const notes = stage.querySelectorAll<HTMLImageElement>('img')
    const status = this.dialog.querySelector<HTMLElement>('[role="status"]')!
    const start = this.dialog.querySelector<HTMLButtonElement>('[data-start]')!
    const confirm = this.dialog.querySelector<HTMLButtonElement>('[data-confirm]')!
    this.dialog.querySelector('[data-cancel]')!.addEventListener('click', () => this.dialog.close())
    let measure: ((position: number) => void) | null = null
    let pressed = false
    let result = 0
    const outputs = this.dialog.querySelectorAll('output')
    stage.addEventListener('pointerdown', event => {
      if (event.pointerType === 'mouse' && event.button !== 0) return
      event.preventDefault()
      if (measure) pressed = true
    })
    stage.addEventListener('click', event => {
      if (event.detail === 0 && measure) pressed = true
    })
    confirm.addEventListener('click', () => {
      if (confirm.hidden || confirm.disabled) return
      save(result)
      this.dialog.close()
    })
    start.addEventListener('click', async () => {
      this.stop()
      const run = this.run
      pressed = false
      start.disabled = true
      confirm.hidden = true
      status.textContent = music ? '正在加载校准音频…' : '准备开始…'
      confirm.disabled = true
      outputs.forEach(output => { output.textContent = '—' })
      let audio: HTMLAudioElement | null = null
      if (music) {
        audio = this.audio = new Audio(assetBase + 'sfx/delay-calibration.wav')
        audio.preload = 'auto'
        audio.volume = musicVolume
        try {
          await audio.play()
        } catch {
          if (this.run !== run) return
          this.stop()
          status.textContent = '无法播放校准音频，请重试。'
          start.disabled = false
          return
        }
      }
      if (this.run !== run || !this.dialog.open) return
      stage.hidden = false
      outputs[0].closest('ol')!.hidden = false

      const samples: number[] = []
      const visualStart = performance.now()
      const target = THIRD_BEAT_MS
      let sampled = false
      let cycle = 1
      const cycleLength = MUSIC_CYCLE_MS
      const position = (now: number) => {
        const clock = audio ? audio.currentTime * 1000 : now - visualStart
        const currentCycle = Math.floor(clock / cycleLength) + 1
        if (currentCycle !== cycle) {
          sampled = false
          cycle = currentCycle
          if (cycle <= TRIALS) status.textContent = `第 ${cycle} / ${TRIALS} 轮，请${audio ? '点击第三拍' : '在 Tap 重合时点击'}`
        }
        return clock % cycleLength
      }

      const finish = () => {
        if (this.run !== run) return
        measure = null
        notes.forEach(note => { note.hidden = true })
        this.stop()
        start.disabled = false
        start.textContent = '重新测量'
        if (samples.length < TRIALS) {
          status.textContent = `四轮已结束，记录到 ${samples.length} 次有效点击。请重新测量。`
          start.focus()
          return
        }
        const spread = Math.max(...samples) - Math.min(...samples)
        confirm.hidden = false
        confirm.disabled = spread > MAX_SPREAD
        if (confirm.disabled) {
          status.textContent = `浮动过大（最大差值 ${spread.toFixed(1)} ms），请重新测量。`
          start.focus()
          return
        }
        const average = Math.round(samples.reduce((sum, value) => sum + value, 0) / TRIALS)
        result = normalize(average)
        status.textContent = result === average
          ? `建议值 ${result} ms`
          : `平均值 ${average} ms，按设置范围调整为 ${result} ms`
        confirm.focus()
      }

      audio?.addEventListener('ended', finish, { once: true })
      status.textContent = audio ? '第 1 / 4 轮，请点击第三拍' : '等待第 1 次点击'
      measure = current => {
        const error = current - target
        if (sampled || cycle > TRIALS || Math.abs(error) > HIT_WINDOW) return
        const value = music ? error + judgeDelay : -error
        outputs[cycle - 1].textContent = `${Math.round(value)} ms`
        samples.push(value)
        sampled = true
        notes.forEach(note => { note.hidden = true })
        if (audio) {
          status.textContent = cycle === TRIALS ? '等待第四轮音频播完…' : '已记录，等待下一轮'
          return
        }
        status.textContent = cycle === TRIALS ? '等待第四轮结束…' : '已记录，等待下一轮'
      }

      const animate = () => {
        const current = position(performance.now())
        if (!audio && cycle > TRIALS) {
          finish()
          return
        }
        // Gameplay also collects pointer-down state once per animation frame.
        if (pressed) {
          pressed = false
          measure?.(current)
          if (this.run !== run) return
        }
        const remaining = target - current
        const travelTime = music ? FALL_TIME : target
        const linePosition = music ? 70 : 50
        const travel = (music ? 65 : 45) * remaining / travelTime
        notes.forEach((note, index) => {
          note.hidden = sampled || remaining > travelTime || remaining < -HIT_WINDOW
          note.style.top = `${linePosition + (index === 0 ? -travel : travel)}%`
        })
        this.frame = requestAnimationFrame(animate)
      }
      stage.focus()
      this.frame = requestAnimationFrame(animate)
    })
    this.dialog.showModal()
  }

  private stop(): void {
    this.run++
    cancelAnimationFrame(this.frame)
    if (this.audio) {
      this.audio.pause()
      this.audio.removeAttribute('src')
      this.audio.load()
    }
    this.audio = null
  }
}

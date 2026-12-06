import { DelayCalibration } from './DelayCalibration.ts'
import './settings.css'

export const GAME_ASPECTS = { '16:9': 16 / 9, '8:5': 8 / 5, '3:2': 3 / 2, '4:3': 4 / 3 } as const
export const PLAYBACK_SPEEDS = [0.5, 0.75, 1, 1.3, 1.6] as const
export type PlaybackSpeed = typeof PLAYBACK_SPEEDS[number]
type GamePosition = 'default' | 'fullscreen' | 'custom'
type GameAspect = keyof typeof GAME_ASPECTS

/** 所有可调的设置项（都写在 localStorage 里） */
export interface SettingsValues {
  /** 音频延迟（毫秒）：正数表示谱面比音乐更晚出现 */
  audioDelayMs: number
  /** 打击音效音量（百分比 0–200） */
  hitVolume: number
  musicVolume: number
  judgeDelayMs: number
  backgroundDim: number
  autoplay: boolean
  playbackSpeed: PlaybackSpeed
  fixedScrollSpeed: boolean
  weakenBlockArea: boolean
  gamePosition: GamePosition
  gameAspect: GameAspect
  gameMaxHeight: number
}

export interface SettingsOptions {
  /** 面板打开时回调（外部可以借此暂停正在播放的谱面） */
  onOpen?: () => void
  /** 任意设置项变更后回调；值已经保存 */
  onChange?: (values: SettingsValues) => void
  /** localStorage 键名，默认 phiduo:settings */
  storageKey?: string
}

const DEFAULT_VALUES: SettingsValues = {
  audioDelayMs: 0,
  hitVolume: 100,
  musicVolume: 100,
  judgeDelayMs: 0,
  backgroundDim: 75,
  autoplay: true,
  playbackSpeed: 1,
  fixedScrollSpeed: false,
  weakenBlockArea: false,
  gamePosition: 'default',
  gameAspect: '16:9',
  gameMaxHeight: 1080,
}
const MIN_DELAY = -400
const MAX_DELAY = 600
const MAX_VOLUME_PERCENT = 200
const MAX_DIM_PERCENT = 100
const DEFAULT_STORAGE_KEY = 'phiduo:settings'

function clampDelay(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(MIN_DELAY, Math.min(MAX_DELAY, Math.round(value)))
}

function clampPercent(value: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback
  return Math.max(0, Math.min(max, Math.round(value)))
}

/**
 * 设置面板：屏幕中间弹出的模态窗。
 * 自己管 DOM、样式与持久化，只通过 onChange 通知外部；不认识 Player。
 */
export class Settings {
  readonly root: HTMLElement
  private readonly options: SettingsOptions
  private readonly storageKey: string

  private values: SettingsValues

  private readonly panel: HTMLElement
  private readonly volumeInput: HTMLInputElement
  private readonly dimInput: HTMLInputElement
  private readonly hintEl: HTMLElement
  private readonly calibration = new DelayCalibration()
  private hintTimer = 0
  private lastFocused: HTMLElement | null = null

  constructor(options: SettingsOptions = {}) {
    this.options = options
    this.storageKey = options.storageKey ?? DEFAULT_STORAGE_KEY
    this.values = this.read()

    this.root = document.createElement('div')
    this.root.className = 'set'
    this.root.hidden = true
    this.root.innerHTML = `
      <div class="set__backdrop" data-close></div>
      <section class="set__panel" role="dialog" aria-modal="true" aria-labelledby="set-title" tabindex="-1">
        <header class="set__head">
          <h2 class="set__title" id="set-title">设置</h2>
          <button class="set__close" type="button" data-close aria-label="关闭">✕</button>
        </header>
        <div class="set__body">
          <h3 class="set__group">画面</h3>
          <button class="set__item set__toggle" type="button" role="switch" name="weakenBlockArea">
            <b>减弱噪域效果</b>
            <span class="set__toggle-track" aria-hidden="true"></span>
          </button>
          <div class="set__item">
            <div class="set__label">
              <b>曲绘压暗</b>
              <span>游玩背景的压暗程度，默认 ${DEFAULT_VALUES.backgroundDim}%</span>
            </div>
            <div class="set__control">
              <input class="set__number set__background-dim" type="number" min="0" max="${MAX_DIM_PERCENT}" step="1" inputmode="numeric" aria-label="曲绘压暗（百分比）" />
              <span class="set__unit">%</span>
            </div>
          </div>
          <div class="set__item">
            <label class="set__label" for="set-game-position"><b>游戏画面位置</b></label>
            <select class="set__select" id="set-game-position">
              <option value="default">默认</option>
              <option value="fullscreen">自动全屏</option>
              <option value="custom">指定形状</option>
            </select>
          </div>
          <div class="set__shape" hidden>
            <div class="set__item">
              <label class="set__label" for="set-game-aspect"><b>游戏画面比例</b></label>
              <select class="set__select" id="set-game-aspect">
                ${Object.keys(GAME_ASPECTS).map(aspect => `<option>${aspect}</option>`).join('')}
              </select>
            </div>
            <div class="set__item">
              <label class="set__label" for="set-game-height"><b>画面最大高度</b></label>
              <div class="set__control">
                <input class="set__number" id="set-game-height" type="number" min="1" step="1" inputmode="numeric" />
                <span class="set__unit">px</span>
              </div>
            </div>
          </div>
          <h3 class="set__group">声音</h3>
          <div class="set__item">
            <div class="set__label">
              <b>打击音效大小</b>
              <span>按键 / 长按的打击音音量，默认 100%</span>
            </div>
            <div class="set__control">
              <input class="set__number set__volume" type="number" min="0" max="${MAX_VOLUME_PERCENT}" step="1" inputmode="numeric" aria-label="打击音效音量（百分比）" />
              <span class="set__unit">%</span>
            </div>
          </div>
          <div class="set__item">
            <div class="set__label">
              <b>音乐音效大小</b>
              <span>游玩音乐音量，默认 100%</span>
            </div>
            <div class="set__control">
              <input class="set__number set__music-volume" type="number" min="0" max="100" step="1" inputmode="numeric" aria-label="音乐音效音量（百分比）" />
              <span class="set__unit">%</span>
            </div>
          </div>
          <h3 class="set__group">延迟</h3>
          <div class="set__item set__delay">
            <div class="set__label">
              <b>判定延迟</b>
              <span>正数延后输入，负数将输入按更早的时间判定。若屏幕输入延迟较大，可以尝试调整判定延迟。</span>
            </div>
            <div class="set__control">
              <button class="set__step" type="button" data-step="-10">−10</button>
              <button class="set__step" type="button" data-step="-1">−1</button>
              <input class="set__number" id="set-judge-delay" aria-label="判定延迟" min="${MIN_DELAY}" max="${MAX_DELAY}" type="number" step="1" inputmode="numeric" />
              <span class="set__unit">ms</span>
              <button class="set__step" type="button" data-step="1">+1</button>
              <button class="set__step" type="button" data-step="10">+10</button>
            </div>
            <button class="btn set__calibrate" type="button" data-calibrate="set-judge-delay">进入调整页面</button>
          </div>
          <div class="set__item set__delay">
            <div class="set__label">
              <b>谱面延迟</b>
              <span>谱面相对音乐的时间偏移；正数表示谱面更晚出现</span>
            </div>
            <div class="set__control">
              <button class="set__step" type="button" data-step="-10">−10</button>
              <button class="set__step" type="button" data-step="-1">−1</button>
              <input class="set__number" id="set-chart-delay" aria-label="谱面延迟" min="${MIN_DELAY}" max="${MAX_DELAY}" type="number" step="1" inputmode="numeric" />
              <span class="set__unit">ms</span>
              <button class="set__step" type="button" data-step="1">+1</button>
              <button class="set__step" type="button" data-step="10">+10</button>
            </div>
            <button class="btn set__calibrate" type="button" data-calibrate="set-chart-delay">进入调整页面</button>
          </div>
        </div>
        <footer class="set__foot">
          <span class="set__hint" role="status"></span>
        </footer>
      </section>
    `
    this.root.append(this.calibration.dialog)
    this.panel = this.root.querySelector('.set__panel')!
    this.volumeInput = this.root.querySelector('.set__volume')!
    this.dimInput = this.root.querySelector('.set__background-dim')!
    this.hintEl = this.root.querySelector('.set__hint')!
    {
      const key = 'weakenBlockArea'
      const button = this.root.querySelector<HTMLButtonElement>(`button[name="${key}"]`)!
      button.setAttribute('aria-checked', String(this.values[key]))
      button.addEventListener('click', () => {
        const checked = !this.values[key]
        this.values = { ...this.values, [key]: checked }
        button.setAttribute('aria-checked', String(checked))
        this.save()
        this.options.onChange?.({ ...this.values })
      })
    }

    this.root.addEventListener('click', (event) => {
      const target = event.target as HTMLElement
      if (target.closest('[data-close]')) {
        this.close()
        return
      }
    })

    this.bindPercentInput(this.volumeInput, 'hitVolume', MAX_VOLUME_PERCENT, '打击音效')
    this.bindPercentInput(this.dimInput, 'backgroundDim', MAX_DIM_PERCENT, '曲绘压暗')
    const position = this.root.querySelector<HTMLSelectElement>('#set-game-position')!
    const aspect = this.root.querySelector<HTMLSelectElement>('#set-game-aspect')!
    const height = this.root.querySelector<HTMLInputElement>('#set-game-height')!
    const shape = this.root.querySelector<HTMLElement>('.set__shape')!
    position.value = this.values.gamePosition
    aspect.value = this.values.gameAspect
    height.value = String(this.values.gameMaxHeight)
    shape.hidden = position.value !== 'custom'
    const changeShape = () => {
      const value = height.valueAsNumber
      this.values = {
        ...this.values,
        gamePosition: position.value as GamePosition,
        gameAspect: aspect.value as GameAspect,
        gameMaxHeight: Number.isSafeInteger(value) && value > 0 ? value : this.values.gameMaxHeight,
      }
      height.value = String(this.values.gameMaxHeight)
      shape.hidden = position.value !== 'custom'
      this.save()
      this.options.onChange?.({ ...this.values })
    }
    for (const control of [position, aspect, height]) control.addEventListener('change', changeShape)
    height.addEventListener('keydown', event => { if (event.key === 'Enter') height.blur() })

    this.bindDelayInput('#set-chart-delay', 'audioDelayMs', '谱面延迟')
    this.bindDelayInput('#set-judge-delay', 'judgeDelayMs', '判定延迟')
    this.bindPercentInput(this.root.querySelector('.set__music-volume')!, 'musicVolume', 100, '音乐音效')

    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !this.visible || this.calibration.dialog.open) return
      event.preventDefault()
      this.close()
    })
  }

  mount(parent: HTMLElement = document.body): void {
    parent.append(this.root)
  }

  get visible(): boolean {
    return !this.root.hidden
  }

  get audioDelayMs(): number {
    return this.values.audioDelayMs
  }

  get hitVolume(): number {
    return this.values.hitVolume
  }

  get musicVolume(): number { return this.values.musicVolume }
  get judgeDelayMs(): number { return this.values.judgeDelayMs }

  get autoplay(): boolean {
    return this.values.autoplay
  }

  get playbackSpeed(): PlaybackSpeed { return this.values.playbackSpeed }
  get fixedScrollSpeed(): boolean { return this.values.fixedScrollSpeed }

  set fixedScrollSpeed(enabled: boolean) {
    this.values.fixedScrollSpeed = enabled
    this.save()
  }

  set playbackSpeed(speed: PlaybackSpeed) {
    this.values.playbackSpeed = speed
    this.save()
  }

  set autoplay(value: boolean) {
    this.values.autoplay = value
    this.save()
  }

  get backgroundDim(): number {
    return this.values.backgroundDim
  }

  get weakenBlockArea(): boolean {
    return this.values.weakenBlockArea
  }

  get gamePosition(): GamePosition { return this.values.gamePosition }
  get gameAspect(): GameAspect { return this.values.gameAspect }
  get gameMaxHeight(): number { return this.values.gameMaxHeight }

  open(): void {
    if (this.visible) return
    this.lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null
    this.root.hidden = false
    this.volumeInput.value = String(this.values.hitVolume)
    this.dimInput.value = String(this.values.backgroundDim)
    this.panel.focus({ preventScroll: true })
    this.options.onOpen?.()
  }

  close(): void {
    if (!this.visible) return
    this.volumeInput.blur()
    this.dimInput.blur()
    if (this.calibration.dialog.open) this.calibration.dialog.close()
    this.root.hidden = true
    this.lastFocused?.focus({ preventScroll: true })
    this.lastFocused = null
  }

  toggle(): void {
    if (this.visible) this.close()
    else this.open()
  }

  dispose(): void {
    window.clearTimeout(this.hintTimer)
    this.root.remove()
  }

  // ── 内部 ──────────────────────────────────────────────

  private bindDelayInput(selector: string, key: 'audioDelayMs' | 'judgeDelayMs', label: string): void {
    const input = this.root.querySelector<HTMLInputElement>(selector)!
    input.value = String(this.values[key])
    const apply = (value: number) => {
      const safe = Number.isFinite(value) ? clampDelay(value) : this.values[key]
      input.value = String(safe)
      if (safe === this.values[key]) return
      this.values[key] = safe
      this.save()
      this.flash(`${label} ${safe > 0 ? '+' : ''}${safe} ms`)
      this.options.onChange?.({ ...this.values })
    }
    this.root.querySelector(`[data-calibrate="${input.id}"]`)!.addEventListener('click', () => {
      this.calibration.open(key, this.values.judgeDelayMs, this.values.musicVolume / 100, clampDelay, apply)
    })
    input.addEventListener('change', () => apply(input.valueAsNumber))
    input.addEventListener('keydown', event => { if (event.key === 'Enter') input.blur() })
    for (const button of input.parentElement!.querySelectorAll<HTMLButtonElement>('[data-step]')) {
      button.addEventListener('click', () => apply(this.values[key] + Number(button.dataset.step)))
    }
  }

  private bindPercentInput(
    input: HTMLInputElement,
    key: 'hitVolume' | 'musicVolume' | 'backgroundDim',
    max: number,
    label: string,
  ): void {
    input.value = String(this.values[key])
    const apply = (syncInput: boolean) => {
      const safe = clampPercent(input.valueAsNumber, max, this.values[key])
      if (syncInput) input.value = String(safe)
      if (safe === this.values[key]) return
      this.values = { ...this.values, [key]: safe }
      this.save()
      this.flash(`${label} ${safe}%`)
      this.options.onChange?.({ ...this.values })
    }
    input.addEventListener('input', () => {
      if (input.validity.valid) apply(false)
    })
    input.addEventListener('change', () => apply(true))
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') input.blur()
    })
  }

  private flash(text: string): void {
    this.hintEl.textContent = text
    window.clearTimeout(this.hintTimer)
    this.hintTimer = window.setTimeout(() => {
      this.hintEl.textContent = ''
    }, 1200)
  }

  private read(): SettingsValues {
    try {
      const raw = localStorage.getItem(this.storageKey)
      if (!raw) return { ...DEFAULT_VALUES }
      const parsed = JSON.parse(raw) as Partial<SettingsValues>
      return {
        audioDelayMs: clampDelay(Number(parsed.audioDelayMs ?? 0)),
        judgeDelayMs: clampDelay(Number(parsed.judgeDelayMs ?? 0)),
        musicVolume: clampPercent(Number(parsed.musicVolume ?? 100), 100, 100),
        hitVolume: clampPercent(Number(parsed.hitVolume ?? DEFAULT_VALUES.hitVolume), MAX_VOLUME_PERCENT, DEFAULT_VALUES.hitVolume),
        backgroundDim: clampPercent(Number(parsed.backgroundDim ?? DEFAULT_VALUES.backgroundDim), MAX_DIM_PERCENT, DEFAULT_VALUES.backgroundDim),
        autoplay: typeof parsed.autoplay === 'boolean' ? parsed.autoplay : DEFAULT_VALUES.autoplay,
        playbackSpeed: PLAYBACK_SPEEDS.find(speed => speed === parsed.playbackSpeed) ?? DEFAULT_VALUES.playbackSpeed,
        fixedScrollSpeed: parsed.fixedScrollSpeed === true,
        weakenBlockArea: typeof parsed.weakenBlockArea === 'boolean'
          ? parsed.weakenBlockArea
          : DEFAULT_VALUES.weakenBlockArea,
        gamePosition: parsed.gamePosition === 'fullscreen' || parsed.gamePosition === 'custom'
          ? parsed.gamePosition : DEFAULT_VALUES.gamePosition,
        gameAspect: parsed.gameAspect && Object.hasOwn(GAME_ASPECTS, parsed.gameAspect)
          ? parsed.gameAspect : DEFAULT_VALUES.gameAspect,
        gameMaxHeight: typeof parsed.gameMaxHeight === 'number' && Number.isSafeInteger(parsed.gameMaxHeight) && parsed.gameMaxHeight > 0
          ? parsed.gameMaxHeight : DEFAULT_VALUES.gameMaxHeight,
      }
    } catch {
      return { ...DEFAULT_VALUES }
    }
  }

  private save(): void {
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.values))
    } catch {
      // 隐私模式下写入失败：本次会话仍然可用
    }
  }
}

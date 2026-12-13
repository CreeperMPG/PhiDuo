import { ScreenAwake } from './screenAwake.ts'
import './style.css'
import { parsePhigrosChart } from './core/phigros.ts'
import type { Chart } from './core/types.ts'
import { Player } from './game/Player.ts'
import { CanvasStage } from './render/CanvasStage.ts'
import { GameRenderer, PAUSE_ARM_MS } from './render/GameRenderer.ts'
import { Assets } from './render/assets.ts'
import { FONT_FAMILY } from './render/theme.ts'
import { PointerInput } from './input/pointerInput.ts'
import { Library } from './library/Library.ts'
import { revokePezMedia } from './library/pez.ts'
import type { PezMedia } from './library/pez.ts'
import { GAME_ASPECTS, PLAYBACK_SPEEDS, Settings } from './ui/Settings.ts'
import { ResultScreen } from './ui/ResultScreen.ts'
import { ImportDialog } from './ui/ImportDialog.ts'
import { Sfx } from './audio/sfx.ts'

const app = document.querySelector<HTMLDivElement>('#app')!

app.innerHTML = `
  <header class="bar">
    <span class="brand-name">Phi Duo</span>
    <div class="bar__actions">
      <button class="btn ghost" type="button" id="rotate-board" aria-pressed="false" hidden>转板</button>
      <button class="btn ghost" type="button" popovertarget="play-options">游玩选项</button>
      <button class="btn ghost" id="settings" type="button" title="设置">设置</button>
      <button class="btn ghost" type="button" popovertarget="about">关于</button>
    </div>
    <section id="about" class="bar__play-options bar__about" popover aria-labelledby="about-title">
      <h2 id="about-title">Phi Duo 版本 1.0.2</h2>
      <p>音乐游戏 Phigros 的网页模拟器，目前支持官方谱面</p>
      <p>Phi Duo 为开源软件，<a href="https://GitHub.com/CreeperMPG/PhiDuo" target="_blank" rel="noopener noreferrer">https://GitHub.com/CreeperMPG/PhiDuo</a></p>
      <p>本项目为非官方玩家项目，与南京鸽游网络有限公司及《Phigros》官方不存在授权、合作或运营关系。</p>
    </section>
    <div id="play-options" class="bar__play-options" popover>
      <button class="set__item set__toggle" id="autoplay" type="button" role="switch">
        <b>自动播放</b>
        <span class="set__toggle-track" aria-hidden="true"></span>
      </button>
      <p class="bar__play-note" id="autoplay-note" hidden>本局以自动播放开始，关闭后仍会在结算标注 AUTOPLAY。</p>
      <label class="set__item bar__speed">
        <b>速度</b>
        <select class="set__select" id="playback-speed">
          ${PLAYBACK_SPEEDS.map(speed => `<option value="${speed}">${speed}x</option>`).join('')}
        </select>
      </label>
      <div id="fixed-scroll-option" hidden>
        <button class="set__item set__toggle" id="fixed-scroll-speed" type="button" role="switch">
          <b>流速固定</b>
          <span class="set__toggle-track" aria-hidden="true"></span>
        </button>
      </div>
    </div>
  </header>
  <main class="stage-host">
    <div class="game-screen" inert>
      <div class="stage" id="stage">
        <div class="pause-menu" role="group" aria-label="暂停菜单" hidden>
          <button type="button" id="pause-exit" aria-label="退出">
            <img class="pause-menu__artwork" src="${import.meta.env.BASE_URL}assets/ui/back.svg" alt="" />
          </button>
          <button type="button" id="pause-retry" aria-label="重开">
            <img class="pause-menu__artwork" src="${import.meta.env.BASE_URL}assets/ui/retry.svg" alt="" />
          </button>
          <button type="button" id="pause-resume" aria-label="继续">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M0 0 24 12 0 24Z"/></svg>
          </button>
          <button type="button" id="pause-fullscreen" class="pause-menu__fullscreen" aria-label="全屏" aria-pressed="false">
            <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path class="fullscreen-enter" d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/>
              <path class="fullscreen-exit" d="M4 9h5V4m6 0v5h5M9 20v-5H4m16 0h-5v5"/>
            </svg>
          </button>
        </div>
      </div>
    </div>
  </main>
`

const stageEl = document.querySelector<HTMLDivElement>('#stage')!
const stageHost = document.querySelector<HTMLElement>('.stage-host')!
const gameScreen = stageHost.querySelector<HTMLElement>('.game-screen')!
const pauseMenu = document.querySelector<HTMLDivElement>('.pause-menu')!
const pauseExit = document.querySelector<HTMLButtonElement>('#pause-exit')!
const pauseRetry = document.querySelector<HTMLButtonElement>('#pause-retry')!
const pauseResume = document.querySelector<HTMLButtonElement>('#pause-resume')!
const pauseFullscreen = document.querySelector<HTMLButtonElement>('#pause-fullscreen')!
const settingsButton = document.querySelector<HTMLButtonElement>('#settings')!
const rotateBoardButton = document.querySelector<HTMLButtonElement>('#rotate-board')!

const stage = new CanvasStage(stageEl)
const screenAwake = new ScreenAwake(stageEl)
const resultScreen = new ResultScreen(stageEl, () => {
  sfx.play('resultAction')
  void startPlayback()
}, () => {
  sfx.play('resultAction')
  void exitToLibrary()
})
// 等 Phigros 字体就绪后再画第一帧，避免画布先用回退字体渲染
await Promise.all([
  document.fonts.load(`700 64px ${FONT_FAMILY}`),
  document.fonts.load(`500 20px ${FONT_FAMILY}`),
]).catch(() => undefined)
const assets = await Assets.load()
const renderer = new GameRenderer(assets)
const sfx = new Sfx()
const input = new PointerInput(stage, stage.canvas, (x, y) => player?.blocksPointer(x, y) ?? false)

let chart: Chart | null = null
let player: Player | null = null
input.onPress = (sample, time) => player?.press(sample, time) ?? false
let autoplayRun: { player: Player; startedOn: boolean } | null = null
let playbackRequest = 0
/** 从谱面库带过来的媒体；重开和结算时沿用。 */
let pendingMedia: PezMedia = {}
let importedMedia: PezMedia | null = null

/** 设置面板（音频延迟、打击音效等）：屏幕中间的模态窗 */
const settings = new Settings({
  onOpen: pauseIfPlaying,
  onChange: (values) => {
    // 改了延迟立刻生效（暂停中调整音频位置，不会让判定跳变）
    player?.setDelayMs(values.audioDelayMs)
    player?.setMusicVolume(values.musicVolume / 100)
    player?.setJudgeDelayMs(values.judgeDelayMs)
    sfx.volume = values.hitVolume / 100
    renderer.backgroundDim = values.backgroundDim / 100
    renderer.weakenBlockArea = values.weakenBlockArea
    stage.setGameShape(GAME_ASPECTS[values.gameAspect], values.gamePosition === 'custom' ? values.gameMaxHeight : 0)
  },
})
settings.mount(document.body)
const autoplayButton = document.querySelector<HTMLButtonElement>('#autoplay')!
const autoplayNote = document.querySelector<HTMLElement>('#autoplay-note')!
const speedSelect = document.querySelector<HTMLSelectElement>('#playback-speed')!
const fixedScrollOption = document.querySelector<HTMLElement>('#fixed-scroll-option')!
const fixedScrollButton = document.querySelector<HTMLButtonElement>('#fixed-scroll-speed')!
speedSelect.value = String(settings.playbackSpeed)
speedSelect.addEventListener('change', () => {
  const speed = PLAYBACK_SPEEDS.find(value => String(value) === speedSelect.value)
  if (!speedSelect.disabled && speed !== undefined) {
    settings.playbackSpeed = speed
    autoplayRun?.player.changeSpeed(speed)
  }
  syncPlayOptions()
})
fixedScrollButton.addEventListener('click', () => {
  if (autoplayRun || settings.playbackSpeed === 1) return
  settings.fixedScrollSpeed = !settings.fixedScrollSpeed
  syncPlayOptions()
})
function syncPlayOptions(): void {
  const enabled = autoplayRun?.player.autoplay ?? settings.autoplay
  autoplayButton.setAttribute('aria-checked', String(enabled))
  autoplayButton.disabled = autoplayRun !== null && !autoplayRun.startedOn
  speedSelect.value = String(settings.playbackSpeed)
  speedSelect.disabled = !!autoplayRun && (!autoplayRun.startedOn || autoplayRun.player.playState === 'ended' || autoplayRun.player.playState === 'outro')
  fixedScrollOption.hidden = settings.playbackSpeed === 1
  fixedScrollButton.disabled = autoplayRun !== null
  fixedScrollButton.setAttribute('aria-checked', String(!autoplayRun?.startedOn && settings.fixedScrollSpeed))
  autoplayNote.hidden = !autoplayRun?.startedOn
  if (autoplayNote.hidden) autoplayButton.removeAttribute('aria-describedby')
  else autoplayButton.setAttribute('aria-describedby', autoplayNote.id)
}
syncPlayOptions()
autoplayButton.addEventListener('click', () => {
  if (autoplayButton.disabled) return
  settings.autoplay = !(autoplayRun?.player.autoplay ?? settings.autoplay)
  if (autoplayRun) {
    autoplayRun.player.autoplay = settings.autoplay
    input.reset()
  }
  syncPlayOptions()
})
sfx.volume = settings.hitVolume / 100
renderer.backgroundDim = settings.backgroundDim / 100
renderer.weakenBlockArea = settings.weakenBlockArea
stage.setGameShape(GAME_ASPECTS[settings.gameAspect], settings.gamePosition === 'custom' ? settings.gameMaxHeight : 0)

async function enterAutoFullscreen(): Promise<boolean> {
  if (settings.gamePosition !== 'fullscreen' || document.fullscreenElement) return true
  try {
    await stageHost.requestFullscreen()
    return true
  } catch {
    // Downloads can outlast user activation. Retry directly in the new click handler.
    const dialog = document.createElement('dialog')
    dialog.className = 'fullscreen-prompt'
    dialog.setAttribute('aria-labelledby', 'fullscreen-title')
    dialog.innerHTML = `
      <strong id="fullscreen-title">谱面已就绪</strong>
      <p>浏览器未允许自动全屏，请选择游玩方式。</p>
      <div>
        <button class="lib__btn">不全屏</button>
        <button class="lib__btn lib__btn--primary" autofocus>全屏并进入</button>
      </div>`
    document.body.append(dialog)
    const [windowed, confirm] = dialog.querySelectorAll('button')
    return new Promise<boolean>(resolve => {
      dialog.oncancel = event => {
        if (confirm.disabled) event.preventDefault()
      }
      dialog.onclose = () => {
        dialog.remove()
        resolve(dialog.returnValue === 'play')
      }
      windowed.onclick = () => dialog.close('play')
      confirm.onclick = async () => {
        windowed.disabled = confirm.disabled = true
        try {
          await stageHost.requestFullscreen()
        } catch {
          app.classList.add('fills-window')
          syncFullscreenUi()
        }
        dialog.close('play')
      }
      dialog.showModal()
    })
  }
}

const importDialog = new ImportDialog(document.body, async (next, media) => {
  const requestId = ++playbackRequest
  try {
    await renderer.setBackground(media.illustrationUrl ?? null)
    if (requestId !== playbackRequest) return
    releaseImportedMedia()
    importedMedia = media
    pendingMedia = media
    renderer.effects = undefined
    chart = next
    await startPlayback()
  } finally {
    if (media !== importedMedia) revokePezMedia(media)
  }
})

const library = new Library({
  supportsLocalEffects: typeof WebGL2RenderingContext !== 'undefined' && stage.gl instanceof WebGL2RenderingContext,
  onImport: () => importDialog.open(),
  onPlay: async (request) => {
    const requestId = ++playbackRequest
    const next = parsePhigrosChart(JSON.parse(request.chartText), request.title)
    await renderer.setBackground(request.illustrationUrl ?? null)
    if (requestId !== playbackRequest || !request.isCurrent()) return
    releaseImportedMedia()
    pendingMedia = { audioUrl: request.audioUrl, illustrationUrl: request.illustrationUrl }
    renderer.effects = request.effects
    chart = { ...next, difficulty: request.difficulty, difficultyLabel: `${request.difficulty} Lv.${request.levelText}` }
    await startPlayback()
  },
})
library.mount(stageHost)

function releaseImportedMedia(): void {
  if (!importedMedia) return
  revokePezMedia(importedMedia)
  importedMedia = null
}

function showGameScreen(playing: boolean): void {
  stageHost.classList.toggle('is-playing', playing)
  gameScreen.inert = true
  library.root.inert = playing
}

function renderStageBackground(): void {
  stage.beginFrame()
  renderer.drawStageBackground(stage)
  stage.present()
}

/**
 * 转板：把游玩画面（canvas 与画在内的 HUD）连同暂停菜单一起旋转 180°。
 *
 * 只影响游玩中的画面，所以旋转作用在 #stage 上，顶栏和谱面库不受影响；
 * 指针坐标的镜像由 CanvasStage.flipped 处理，判定位置与画面一致。
 */
let boardFlipped = false

function setBoardFlipped(flipped: boolean): void {
  boardFlipped = flipped
  stageEl.classList.toggle('is-flipped', flipped)
  stage.flipped = flipped
  rotateBoardButton.setAttribute('aria-pressed', String(flipped))
}

/** 按当前所处的界面与播放状态刷新「转板」按钮：谱面库不显示，其它页面置灰 */
function syncRotateButton(): void {
  // 结算页仍留在 .is-playing 里，所以“不显示”只由谱面库决定
  rotateBoardButton.hidden = !stageHost.classList.contains('is-playing')
  rotateBoardButton.disabled = player?.playState !== 'playing'
  rotateBoardButton.setAttribute('aria-pressed', String(boardFlipped))
}

function updatePauseUi(): void {
  const paused = player?.paused ?? false
  screenAwake.setActive(!!player && !paused && player.playState !== 'ended')
  pauseMenu.hidden = !paused
  if (paused) renderer.clearPauseArm()
  syncRotateButton()
}

function togglePause(): void {
  if (!player || player.playState === 'ended') return
  player.togglePause()
  updatePauseUi()
}

/** 失焦 / 切到后台时自动暂停，避免“离开时谱面继续跑” */
function pauseIfPlaying(): void {
  if (player && !player.paused && player.playState !== 'ended') {
    player.pause()
    updatePauseUi()
  }
}

function disposePlayer(): void {
  screenAwake.setActive(false)
  sfx.stopResultMusic()
  player?.stop()
  player?.setAudio(null)
  player = null
}

async function startPlayback(): Promise<void> {
  if (!chart) return
  void sfx.unlock()
  const entering = !stageHost.classList.contains('is-playing')
  if (entering && !await enterAutoFullscreen()) return
  disposePlayer()
  resultScreen.hide()
  const playbackSpeed = settings.playbackSpeed
  const next = new Player(stage, renderer, chart, sfx, input, playbackSpeed, !settings.autoplay && settings.fixedScrollSpeed)
  const startedWithAutoplay = settings.autoplay
  next.autoplay = startedWithAutoplay
  autoplayRun = { player: next, startedOn: startedWithAutoplay }
  syncPlayOptions()
  input.delayMs = Math.max(0, settings.judgeDelayMs)
  next.setJudgeDelayMs(settings.judgeDelayMs)
  next.setMusicVolume(settings.musicVolume / 100)
  const { audioUrl, illustrationUrl } = pendingMedia
  const playingChart = chart
  void sfx.prepareResultMusic(playingChart.difficulty)
  // 音频 + 谱面延迟（延迟来自设置面板；重开时沿用同一份）
  next.setAudio(audioUrl ?? null, settings.audioDelayMs)
  next.onStateChange = () => {
    syncRotateButton()
    syncPlayOptions()
  }
  next.onEnd = (finished) => {
    // 结算页不旋转：离场时自动复位
    setBoardFlipped(false)
    updatePauseUi()
    syncPlayOptions()
    resultScreen.show(playingChart, finished.statsView, illustrationUrl, startedWithAutoplay, finished.speed)
    void sfx.playResultMusic(playingChart.difficulty)
  }
  if (entering) {
    renderStageBackground()
    showGameScreen(true)
    await Promise.allSettled(gameScreen.getAnimations().map(animation => animation.finished))
  }
  player = next
  gameScreen.inert = false
  updatePauseUi()
  next.start()
  if (settings.visible || document.hidden) pauseIfPlaying()
}

pauseResume.addEventListener('click', togglePause)
pauseRetry.addEventListener('click', startPlayback)
pauseExit.addEventListener('click', () => {
  sfx.play('pauseBack')
  void exitToLibrary()
})
pauseFullscreen.addEventListener('click', async () => {
  if (!player?.paused) return
  try {
    if (document.fullscreenElement === stageHost || app.classList.contains('fills-window')) await leaveFullscreen()
    else await stageHost.requestFullscreen()
  } catch {
    pauseFullscreen.title = '无法切换全屏'
  }
})
function syncFullscreenUi(): void {
  const fullscreen = document.fullscreenElement === stageHost || app.classList.contains('fills-window')
  pauseFullscreen.setAttribute('aria-label', fullscreen ? '退出全屏' : '全屏')
  pauseFullscreen.setAttribute('aria-pressed', String(fullscreen))
  pauseFullscreen.removeAttribute('title')
}
document.addEventListener('fullscreenchange', syncFullscreenUi)

async function leaveFullscreen(): Promise<void> {
  app.classList.remove('fills-window')
  syncFullscreenUi()
  if (document.fullscreenElement === stageHost) await document.exitFullscreen().catch(() => undefined)
}

async function exitToLibrary(): Promise<void> {
  // 回到谱面库前复位旋转，避免影响非游玩界面
  setBoardFlipped(false)
  disposePlayer()
  showGameScreen(false)
  await Promise.allSettled(gameScreen.getAnimations().map(animation => animation.finished))
  if (stageHost.classList.contains('is-playing')) return
  autoplayRun = null
  syncPlayOptions()
  releaseImportedMedia()
  updatePauseUi()
  resultScreen.hide()
  renderStageBackground()
  void leaveFullscreen()
}

window.addEventListener('keydown', (event) => {
  if (event.code !== 'Space') return
  if (settings.visible) return
  const target = event.target as HTMLElement | null
  if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(target.tagName))) return
  if (!player || player.playState === 'ended') return
  event.preventDefault()
  togglePause()
})

// 失焦 / 切到后台自动暂停
window.addEventListener('blur', pauseIfPlaying)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') pauseIfPlaying()
})

settingsButton.addEventListener('click', () => {
  settings.toggle()
})

// 顶栏「转板」：游玩中/暂停时把画面旋转 180°
rotateBoardButton.addEventListener('click', () => {
  if (rotateBoardButton.disabled) return
  setBoardFlipped(!boardFlipped)
})

// 游玩中左上角的暂停按钮
stage.canvas.addEventListener('pointerdown', (event) => {
  if (!player || player.paused) return
  const point = stage.toLogical(event.clientX, event.clientY)

  // 游玩中：先点一下亮圈（1.6s），圈还在时再点一次才真正暂停
  if (!renderer.pauseButtonAt(point.x, point.y)) return
  event.preventDefault()
  // 在捕获阶段拦截暂停键，避免同一 canvas 上的即时判定收到这次落指。
  event.stopImmediatePropagation()
  void sfx.unlock()
  if (renderer.pauseArmed) {
    renderer.clearPauseArm()
    player.pause()
    updatePauseUi()
  } else {
    renderer.armPause(PAUSE_ARM_MS)
  }
}, { capture: true })

stage.onResize = () => {
  renderer.invalidate()
  if (player) {
    player.resize()
  } else {
    renderStageBackground()
  }
}

renderStageBackground()
syncRotateButton()
void library.load()

// 开发期调试入口（生产构建会被 tree-shake 掉）
if (import.meta.env.DEV) {
  ;(window as unknown as { __phi: unknown }).__phi = {
    chart: () => chart,
    player: () => player,
    stage,
    sfx,
    input,
  }
}

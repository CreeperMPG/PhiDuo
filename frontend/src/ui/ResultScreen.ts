import './result.css'
import { DEFAULT_DIFFICULTY_LABEL } from '../core/constants.ts'
import type { Stats } from '../core/stats.ts'
import type { Chart } from '../core/types.ts'

export class ResultScreen {
  private readonly root: HTMLElement

  constructor(parent: HTMLElement, onRetry: () => void, onExit: () => void) {
    this.root = document.createElement('section')
    this.root.className = 'result-ui'
    this.root.hidden = true
    this.root.setAttribute('aria-label', '游玩结算')
    this.root.innerHTML = `
      <div class="result-ui__card">
        <header class="result-ui__song result-ui__enter">
          <img class="result-ui__cover" alt="" hidden />
          <div class="result-ui__song-caption">
            <h2 class="result-ui__title" data-value="title"></h2>
            <p class="result-ui__difficulty" data-value="difficulty"></p>
          </div>
        </header>
        <div class="result-ui__metrics">
          <div class="result-ui__score-row result-ui__enter">
            <div class="result-ui__score-block" aria-label="分数">
              <strong class="result-ui__score" data-value="score"></strong>
              <div class="result-ui__modifiers">
                <span class="result-ui__autoplay" hidden>AUTOPLAY</span>
                <span class="result-ui__speed" hidden></span>
              </div>
            </div>
            <div class="result-ui__rank" aria-label="评级">
              <img class="result-ui__rank-image" alt="" hidden />
              <strong data-value="rank"></strong>
            </div>
          </div>
          <dl class="result-ui__summary result-ui__enter">
            <div><dt>Max Combo</dt><dd data-value="combo"></dd></div>
            <div><dt>Accuracy</dt><dd data-value="accuracy"></dd></div>
          </dl>
          <dl class="result-ui__judgments result-ui__enter">
            <div><dt>Perfect</dt><dd data-value="perfect"></dd></div>
            <div><dt>Good</dt><dd data-value="good"></dd></div>
            <div><dt>Bad</dt><dd data-value="bad"></dd></div>
            <div><dt>Miss</dt><dd data-value="miss"></dd></div>
            <div class="result-ui__timing">
              <div><dt title="提前 Good">Early</dt><dd data-value="early"></dd></div>
              <div><dt title="延后 Good">Late</dt><dd data-value="late"></dd></div>
            </div>
          </dl>
        </div>
      </div>
      <div class="result-ui__actions">
        <button type="button" class="result-ui__enter" data-action="retry" aria-label="重开" title="重开">
          <img src="${import.meta.env.BASE_URL}assets/ui/retry.svg" alt="" />
        </button>
        <button type="button" class="result-ui__enter" data-action="exit" aria-label="返回谱面库" title="返回谱面库">
          <img src="${import.meta.env.BASE_URL}assets/ui/back.svg" alt="" />
        </button>
      </div>
    `
    this.root.querySelector('[data-action="retry"]')!.addEventListener('click', onRetry)
    this.root.querySelector('[data-action="exit"]')!.addEventListener('click', onExit)
    parent.append(this.root)
  }

  show(chart: Chart, stats: Stats, illustrationUrl?: string, startedWithAutoplay = false, playbackSpeed = 1): void {
    this.root.querySelector<HTMLElement>('.result-ui__autoplay')!.hidden = !startedWithAutoplay
    const speed = this.root.querySelector<HTMLElement>('.result-ui__speed')!
    speed.hidden = playbackSpeed === 1
    speed.textContent = `${playbackSpeed}x`
    const values = {
      title: chart.name,
      difficulty: chart.difficultyLabel ?? DEFAULT_DIFFICULTY_LABEL,
      score: String(stats.score).padStart(7, '0'),
      rank: stats.rank,
      combo: stats.maxCombo,
      accuracy: `${(stats.accuracy * 100).toFixed(2)}%`,
      perfect: stats.perfect,
      good: stats.good,
      bad: stats.bad,
      miss: stats.miss,
      early: stats.early,
      late: stats.late,
    }
    for (const [key, value] of Object.entries(values)) {
      this.root.querySelector(`[data-value="${key}"]`)!.textContent = String(value)
    }
    const cover = this.root.querySelector<HTMLImageElement>('.result-ui__cover')!
    cover.hidden = !illustrationUrl
    if (illustrationUrl) cover.src = illustrationUrl
    else cover.removeAttribute('src')
    const rank = this.root.querySelector<HTMLElement>('[data-value="rank"]')!
    const rankImage = this.root.querySelector<HTMLImageElement>('.result-ui__rank-image')!
    const artwork = stats.rank === 'Φ' ? 'AllPerfect'
      : stats.lineState === 'fc' ? 'FullCombo'
        : ['V', 'A', 'B', 'C', 'F'].includes(stats.rank) ? stats.rank : ''
    rank.hidden = Boolean(artwork)
    rankImage.hidden = !artwork
    if (artwork) {
      rankImage.src = `${import.meta.env.BASE_URL}assets/result/ranks/${artwork}.png`
      rankImage.alt = artwork === 'AllPerfect' ? 'All Perfect' : artwork === 'FullCombo' ? 'Full Combo' : stats.rank
    } else {
      rankImage.removeAttribute('src')
      rankImage.alt = ''
    }
    this.root.hidden = false
  }

  hide(): void {
    this.root.hidden = true
  }
}

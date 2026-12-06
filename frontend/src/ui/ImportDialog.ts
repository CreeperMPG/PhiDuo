import './import-dialog.css'
import { DEFAULT_DIFFICULTY, DEFAULT_DIFFICULTY_LEVEL } from '../core/constants.ts'
import { parsePhigrosChart } from '../core/phigros.ts'
import type { Chart } from '../core/types.ts'
import { extractPezMedia, openPez, revokePezMedia } from '../library/pez.ts'
import type { PezInfo, PezMedia } from '../library/pez.ts'

export class ImportDialog {
  private readonly root: HTMLDialogElement
  private readonly form: HTMLFormElement
  private readonly submitButton: HTMLButtonElement
  private readonly message: HTMLElement
  private readonly onImport: (chart: Chart, media: PezMedia) => Promise<void>
  private readonly onPreparePlay?: () => (() => void) | undefined
  private selection: { text: string; buffer?: ArrayBuffer } | null = null
  private embedded: PezInfo = {}
  private revision = 0
  private submitting = false

  constructor(
    parent: HTMLElement,
    onImport: (chart: Chart, media: PezMedia) => Promise<void>,
    onPreparePlay?: () => (() => void) | undefined,
  ) {
    this.onImport = onImport
    this.onPreparePlay = onPreparePlay
    this.root = document.createElement('dialog')
    this.root.className = 'import-dialog set__panel'
    this.root.setAttribute('aria-labelledby', 'import-title')
    this.root.innerHTML = `
      <form>
        <header class="set__head">
          <h2 class="set__title" id="import-title">导入谱面</h2>
          <button type="button" class="set__close" data-cancel aria-label="关闭">✕</button>
        </header>
        <div class="set__body">
          <div class="import-dialog__files">
            <label for="file" class="import-dialog__picker">选择谱面</label>
            <input id="file" type="file" name="chart" accept=".json,.pez,application/json" class="import-dialog__file" />
            <span data-file="chart" class="import-dialog__filename">JSON / PEZ</span>

            <label for="import-audio" class="import-dialog__picker">选择音乐</label>
            <input id="import-audio" type="file" name="audio" accept="audio/*,.ogg,.mp3,.wav,.flac,.m4a" class="import-dialog__file" />
            <span data-file="audio" class="import-dialog__filename">未选择</span>
            <button type="button" data-clear="audio" aria-label="清除音乐" hidden>清除</button>

            <label for="import-cover" class="import-dialog__picker">选择曲绘</label>
            <input id="import-cover" type="file" name="cover" accept="image/*" class="import-dialog__file" />
            <span data-file="cover" class="import-dialog__filename">未选择</span>
            <button type="button" data-clear="cover" aria-label="清除曲绘" hidden>清除</button>
          </div>
          <div class="import-dialog__metadata">
            <label class="import-dialog__title-field">曲名<input name="title" type="text" /></label>
            <label>难度<input name="difficulty" type="text" placeholder="${DEFAULT_DIFFICULTY}" /></label>
            <label>等级<input name="level" type="text" placeholder="${DEFAULT_DIFFICULTY_LEVEL}" /></label>
            <label>曲师<input name="artist" type="text" /></label>
            <label>谱师<input name="charter" type="text" /></label>
            <label>画师<input name="illustrator" type="text" /></label>
          </div>
        </div>
        <footer class="set__foot">
          <span class="import-dialog__message" role="status"></span>
          <button type="button" class="btn" data-cancel>取消</button>
          <button type="submit" class="btn import-dialog__confirm" disabled>导入并开始</button>
        </footer>
      </form>
    `
    this.form = this.root.querySelector('form')!
    this.submitButton = this.form.querySelector('[type="submit"]')!
    this.message = this.form.querySelector('.import-dialog__message')!
    this.input('chart').addEventListener('change', () => void this.readChartFile())
    for (const kind of ['audio', 'cover'] as const) {
      this.input(kind).addEventListener('change', () => this.updateMediaLabel(kind))
      this.form.querySelector(`[data-clear="${kind}"]`)!.addEventListener('click', () => {
        this.input(kind).value = ''
        if (kind === 'audio') this.embedded.song = undefined
        else this.embedded.picture = undefined
        this.updateMediaLabel(kind)
      })
    }
    this.form.querySelectorAll('[data-cancel]').forEach(button =>
      button.addEventListener('click', () => this.root.close()),
    )
    this.form.addEventListener('submit', (event) => {
      event.preventDefault()
      void this.submit()
    })
    parent.append(this.root)
  }

  open(): void {
    if (this.root.open || this.submitting) return
    this.revision++
    this.form.reset()
    this.selection = null
    this.embedded = {}
    this.submitButton.disabled = true
    this.setFileLabel('chart', 'JSON / PEZ')
    this.updateMediaLabel('audio')
    this.updateMediaLabel('cover')
    this.setMessage('')
    this.root.showModal()
  }

  private input(name: string): HTMLInputElement {
    return this.form.elements.namedItem(name) as HTMLInputElement
  }

  private setFileLabel(kind: string, text: string): void {
    const label = this.form.querySelector<HTMLElement>(`[data-file="${kind}"]`)!
    label.textContent = text
    label.title = text
  }

  private updateMediaLabel(kind: 'audio' | 'cover'): void {
    const fromPackage = kind === 'audio' ? this.embedded.song : this.embedded.picture
    const name = this.input(kind).files?.[0]?.name ?? fromPackage
    this.setFileLabel(kind, name ?? '未选择')
    this.form.querySelector<HTMLButtonElement>(`[data-clear="${kind}"]`)!.hidden = !name
  }

  private setMessage(text: string, error = false): void {
    this.message.textContent = text
    this.message.classList.toggle('is-error', error)
  }

  private async readChartFile(): Promise<void> {
    const revision = ++this.revision
    const file = this.input('chart').files?.[0]
    this.selection = null
    this.embedded = {}
    this.submitButton.disabled = true
    this.setFileLabel('chart', file?.name ?? 'JSON / PEZ')
    this.updateMediaLabel('audio')
    this.updateMediaLabel('cover')
    this.setMessage(file ? '正在读取谱面…' : '')
    if (!file) return

    try {
      const packaged = /\.pez$/i.test(file.name)
      const buffer = packaged ? await file.arrayBuffer() : undefined
      const content = buffer ? await openPez(buffer) : undefined
      const text = content?.chartText ?? await file.text()
      if (revision !== this.revision || !this.root.open) return
      const info = content?.info
      if (content && info) {
        const entries = new Set(content.entries.map(name => name.toLowerCase()))
        this.embedded = {
          song: info.song && entries.has(info.song.toLowerCase()) ? info.song : undefined,
          picture: info.picture && entries.has(info.picture.toLowerCase()) ? info.picture : undefined,
        }
        this.input('audio').value = ''
        this.input('cover').value = ''
      }
      this.input('title').value = info?.name ?? (content?.chartName ?? file.name).replace(/\.(json|pez)$/i, '')
      this.input('difficulty').value = info?.difficulty ?? ''
      this.input('level').value = info?.levelValue ?? info?.level ?? ''
      this.input('artist').value = info?.composer ?? ''
      this.input('charter').value = info?.charter ?? ''
      this.input('illustrator').value = info?.illustrator ?? ''
      this.selection = { text, buffer }
      this.updateMediaLabel('audio')
      this.updateMediaLabel('cover')
      this.setMessage('')
      this.submitButton.disabled = false
    } catch (error) {
      if (revision === this.revision && this.root.open) this.showError(error)
    }
  }

  private async submit(): Promise<void> {
    if (this.submitting || !this.selection) return
    const { text, buffer } = this.selection
    const revision = this.revision
    const title = this.input('title').value.trim() || this.input('chart').files?.[0]?.name || '未命名谱面'
    const difficulty = this.input('difficulty').value.trim().toUpperCase() || DEFAULT_DIFFICULTY
    const level = this.input('level').value.trim().replace(/^lv\.?\s*/i, '') || DEFAULT_DIFFICULTY_LEVEL
    const audio = this.input('audio').files?.[0]
    const cover = this.input('cover').files?.[0]
    this.submitting = true
    this.submitButton.disabled = true
    this.setMessage('正在准备游玩…')
    let finishPreparation: (() => void) | undefined
    try {
      const chart = parsePhigrosChart(JSON.parse(text), title)
      chart.difficulty = difficulty
      chart.difficultyLabel = `${difficulty} Lv.${level}`
      chart.artist = this.input('artist').value.trim() || undefined
      chart.charter = this.input('charter').value.trim() || undefined
      chart.illustrator = this.input('illustrator').value.trim() || undefined
      finishPreparation = this.onPreparePlay?.()
      const media: PezMedia = buffer ? await extractPezMedia(buffer, {
        song: audio ? undefined : this.embedded.song,
        picture: cover ? undefined : this.embedded.picture,
      }) : {}
      if (!this.root.open || revision !== this.revision) {
        revokePezMedia(media)
        return
      }
      if (audio) media.audioUrl = URL.createObjectURL(audio)
      if (cover) media.illustrationUrl = URL.createObjectURL(cover)
      this.root.close()
      await this.onImport(chart, media)
    } catch (error) {
      if (!this.root.open) this.root.showModal()
      this.showError(error)
    } finally {
      finishPreparation?.()
      this.submitting = false
      this.submitButton.disabled = !this.selection
    }
  }

  private showError(error: unknown): void {
    const reason = error instanceof Error ? error.message : String(error)
    this.setMessage(`谱面读取失败：${reason}`, true)
  }
}

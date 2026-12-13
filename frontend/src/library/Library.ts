import { matchEffects, readEffects, type EffectPack } from '../core/effectPack.ts'
import './library.css'
import {
  DIFFICULTY_TABS,
  SORT_LABELS,
  formatLevel,
  levelValue,
  normalizeIndex,
  tabOf,
} from './types.ts'
import type { ChartRow, DifficultyTab, PackIndex, PackInfo, SortMode } from './types.ts'
import { openPez, extractPezBlob, extractPezMedia, readPezInfoByUrl, extractPezBlobByUrl } from './pez.ts'

/** 选中谱面并点「开始」时交给外部的数据 */
export interface LibraryPlayRequest {
  effects?: EffectPack
  chartText: string
  chartName: string
  title: string
  difficulty: string
  levelText: string
  packName: string
  artist: string
  illustrator: string
  charter: string
  /** 曲绘 / 音频（PEZ 是 blob URL，json 包是网络地址），可能为空 */
  illustrationUrl?: string
  audioUrl?: string
  isCurrent: () => boolean
}

export interface LibraryOptions {
  supportsLocalEffects?: boolean
  /** 谱包列表地址，默认 `${BASE_URL}chart/chart_packs.json` */
  manifestUrl?: string
  /** 选好谱面、按下「开始」时回调 */
  onPlay: (request: LibraryPlayRequest) => void | Promise<void>
  onImport: () => void
}

const KNOWN_TABS = new Set<DifficultyTab>(['EZ', 'HD', 'IN', 'AT'])
const CHART_CACHE_LIMIT = 6

interface CachedChart {
  chartText: string
  chartName: string
  /** PEZ 内部解出来的音频 / 曲绘（blob URL，淘汰时要 revoke） */
  audioUrl?: string
  illustrationUrl?: string
}

/**
 * 谱面库（选曲界面）——独立组件：
 * 自己管数据、缓存、DOM 与样式，只通过 onPlay 把「谱面文本 + 展示用元数据」交出去。
 * 不认识 Player / CanvasStage / 判定。
 */
export class Library {
  readonly root: HTMLElement
  private readonly options: LibraryOptions
  private readonly base: string

  private supplements = new Set<string>()
  private effects = new Map<string, EffectPack>()
  private packs: PackInfo[] = []
  private packId = ''
  private index: PackIndex | null = null
  private readonly packCache = new Map<string, PackIndex>()
  private readonly chartCache = new Map<string, CachedChart>()

  private tab: DifficultyTab = 'IN'
  private query = ''
  private sort: SortMode = 'level-desc'
  private selectedKey = ''
  /** 详情页异步资源，切歌/退出时要回收 */
  private detailObjectUrl: string | null = null

  private readonly packSelect: HTMLSelectElement
  private readonly sortSelect: HTMLSelectElement
  private readonly searchInput: HTMLInputElement
  private readonly tabBar: HTMLElement
  private readonly listEl: HTMLElement
  private readonly detailEl: HTMLElement
  private readonly hintEl: HTMLElement

  constructor(options: LibraryOptions) {
    this.options = options
    this.base = import.meta.env.BASE_URL
    this.root = document.createElement('section')
    this.root.className = 'lib'
    this.root.innerHTML = `
      <div class="lib__head">
        <select class="lib__pack" title="谱包"></select>
        <input class="lib__search" type="search" placeholder="搜索曲名 / 曲师 / ID" />
        <select class="lib__sort" title="排序"></select>
        <button class="lib__btn lib__btn--primary" type="button" data-action="import">导入谱面</button>
      </div>
      <div class="lib__tabs" role="tablist"></div>
      <div class="lib__main">
        <div class="lib__list" role="list"></div>
        <aside class="lib__detail"></aside>
      </div>
      <div class="lib__hint"></div>
    `
    this.packSelect = this.root.querySelector('.lib__pack')!
    this.searchInput = this.root.querySelector('.lib__search')!
    this.sortSelect = this.root.querySelector('.lib__sort')!
    this.tabBar = this.root.querySelector('.lib__tabs')!
    this.listEl = this.root.querySelector('.lib__list')!
    this.detailEl = this.root.querySelector('.lib__detail')!
    this.hintEl = this.root.querySelector('.lib__hint')!
    this.root.querySelector('[data-action="import"]')!.addEventListener('click', this.options.onImport)

    for (const [value, label] of Object.entries(SORT_LABELS)) {
      const option = document.createElement('option')
      option.value = value
      option.textContent = label
      this.sortSelect.append(option)
    }
    this.sortSelect.value = this.sort

    this.packSelect.addEventListener('change', () => {
      void this.selectPack(this.packSelect.value)
    })
    this.sortSelect.addEventListener('change', () => {
      this.sort = this.sortSelect.value as SortMode
      this.renderList()
    })
    this.searchInput.addEventListener('input', () => {
      this.query = this.searchInput.value.trim()
      this.renderList()
    })
    this.tabBar.addEventListener('click', (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('.lib__tab')
      if (!button || button.disabled) return
      this.tab = button.dataset.tab as DifficultyTab
      this.renderTabs()
      this.renderList()
    })
    this.listEl.addEventListener('click', (event) => {
      const row = (event.target as HTMLElement).closest<HTMLElement>('.lib__row')
      if (!row) return
      this.selectRow(row.dataset.key ?? '')
    })
    this.detailEl.addEventListener('click', (event) => {
      const action = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-action]')
      if (!action) return
      if (action.dataset.action === 'play') void this.playSelected()
      if (action.dataset.action === 'back') this.clearSelection()
    })
  }

  mount(parent: HTMLElement): void {
    parent.append(this.root)
  }

  dispose(): void {
    this.releaseDetailUrl()
    this.root.remove()
  }

  // ── 数据 ──────────────────────────────────────────────

  async load(): Promise<void> {
    // 已经载入过就只做一次，避免每次点「谱面库」都重新拉列表
    if (this.packs.length > 0 && this.index) return
    this.hintEl.textContent = '正在读取谱包列表…'
    try {
      const [packs, effects] = await Promise.all([
        this.fetchPacks(),
        fetchJson(`${this.base}chart/effect_packs.json`).then(readEffects).catch(() => new Map<string, EffectPack>()),
      ])
      this.supplements = new Set([...effects].filter(([, pack]) => pack.supplement).map(([id]) => id))
      if (!this.options.supportsLocalEffects) {
        for (const [id, pack] of effects) if (!Object.keys(pack.tracks).length) effects.delete(id)
      }
      this.effects = effects
      this.packs = packs.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      this.packSelect.innerHTML = ''
      for (const pack of this.packs) {
        const option = document.createElement('option')
        option.value = pack.id
        option.textContent = pack.name
        this.packSelect.append(option)
      }
      if (this.packs.length === 0) {
        this.setHint('没有可用的谱包', true)
        return
      }
      const remembered = localStorage.getItem('phiduo:pack')
      const initial = this.packs.some((pack) => pack.id === remembered) ? remembered! : this.packs[0].id
      this.packSelect.value = initial
      await this.selectPack(initial)
    } catch (error) {
      this.setHint(`谱包列表读取失败：${describe(error)}`, true)
      this.listEl.innerHTML = `<div class="lib__error">谱包列表读取失败\n${escapeHtml(describe(error))}</div>`
    }
  }

  private async fetchPacks(): Promise<PackInfo[]> {
    const url = this.options.manifestUrl ?? `${this.base}chart/chart_packs.json`
    const raw = await fetchJson(url)
    const list = Array.isArray(raw) ? raw : (raw as { packs?: unknown }).packs
    if (!Array.isArray(list)) throw new Error('chart_packs.json 格式不对（需要数组或 { packs: [] }）')
    return list
      .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
      .map((item) => ({
        id: String(item.id ?? ''),
        name: String(item.name ?? item.id ?? '未命名谱包'),
        index: item.index == null ? undefined : String(item.index),
        cover: item.cover == null ? undefined : String(item.cover),
        description: item.description == null ? undefined : String(item.description),
        order: typeof item.order === 'number' ? item.order : undefined,
      }))
      .filter((pack) => pack.id !== '')
  }

  async selectPack(packId: string): Promise<void> {
    this.packId = packId
    localStorage.setItem('phiduo:pack', packId)
    this.clearSelection()
    this.setHint('正在读取谱面索引…')
    try {
      let index = this.packCache.get(packId)
      if (!index) {
        index = normalizeIndex(await fetchJson(this.indexUrl(packId)))
        this.packCache.set(packId, index)
      }
      this.index = index
      this.hintEl.textContent = ''
      this.renderTabs()
      this.renderList()
    } catch (error) {
      this.index = null
      this.setHint(`索引读取失败：${describe(error)}`, true)
      this.listEl.innerHTML = `<div class="lib__error">索引读取失败\n${escapeHtml(describe(error))}</div>`
    }
  }

  /** 谱包索引地址：pack.index 相对 /chart/，否则 <id>/index.json */
  private indexUrl(packId: string): string {
    const pack = this.packs.find((item) => item.id === packId)
    if (pack?.index) return new URL(pack.index, new URL(`${this.base}chart/`, location.href)).href
    return this.packUrl(packId, 'index.json')
  }

  /** 谱包内相对路径 → 绝对 URL（自动处理中文/空格） */
  private packUrl(packId: string, path: string): string {
    const base = new URL(`${this.base}chart/${packId}/`, location.href)
    return new URL(path, base).href
  }

  /** 当前谱包全部可展示的行 */
  private allRows(): ChartRow[] {
    const index = this.index
    if (!index) return []
    const packName = this.packs.find((pack) => pack.id === this.packId)?.name ?? this.packId
    const rows: ChartRow[] = []
    for (const [songId, song] of Object.entries(index.songs)) {
      const title = song.title?.trim() || songId
      const artist = song.artist?.trim() || 'Unknown'
      const entries = this.supplements.has(songId) && !song.charts.some(c => c.difficulty.toUpperCase() === 'SP')
        ? [...song.charts, { difficulty: 'SP', level: '?', file: '../local-effects/message-sp.pez', filetype: 'pez' as const }]
        : song.charts
      for (const entry of entries) {
        rows.push({
          packId: this.packId,
          songId,
          title,
          artist,
          tab: tabOf(entry.difficulty),
          difficulty: entry.difficulty.toUpperCase(),
          levelText: formatLevel(entry.level),
          entry,
        })
        void packName
      }
    }
    return rows
  }

  private rowKey(row: ChartRow, position: number): string {
    return `${row.songId}#${position}#${row.entry.file}`
  }

  private filteredRows(): Array<{ row: ChartRow; key: string }> {
    const query = this.query.toLowerCase()
    const rows = this.allRows()
      .map((row, position) => ({ row, key: this.rowKey(row, position) }))
      .filter(({ row }) => row.tab === this.tab)
      .filter(({ row }) => {
        if (query === '') return true
        return (
          row.title.toLowerCase().includes(query) ||
          row.artist.toLowerCase().includes(query) ||
          row.songId.toLowerCase().includes(query) ||
          row.difficulty.toLowerCase().includes(query)
        )
      })
    return this.applySort(rows)
  }

  private applySort(items: Array<{ row: ChartRow; key: string }>): Array<{ row: ChartRow; key: string }> {
    const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
    const copy = items.slice()
    switch (this.sort) {
      case 'level-asc':
        copy.sort((a, b) => cmpLevel(a.row, b.row) || collator.compare(a.row.title, b.row.title))
        break
      case 'title':
        copy.sort((a, b) => collator.compare(a.row.title, b.row.title) || -cmpLevel(a.row, b.row))
        break
      case 'artist':
        copy.sort(
          (a, b) => collator.compare(a.row.artist, b.row.artist) || collator.compare(a.row.title, b.row.title),
        )
        break
      case 'count': {
        const counts = new Map<string, number>()
        for (const item of copy) counts.set(item.row.songId, (counts.get(item.row.songId) ?? 0) + 1)
        copy.sort(
          (a, b) =>
            (counts.get(b.row.songId) ?? 0) - (counts.get(a.row.songId) ?? 0) ||
            collator.compare(a.row.title, b.row.title),
        )
        break
      }
      case 'level-desc':
      default:
        copy.sort((a, b) => -cmpLevel(a.row, b.row) || collator.compare(a.row.title, b.row.title))
        break
    }
    return copy
  }

  // ── 渲染 ──────────────────────────────────────────────

  private renderTabs(): void {
    const rows = this.allRows()
    const counts = new Map<DifficultyTab, number>()
    for (const row of rows) counts.set(row.tab, (counts.get(row.tab) ?? 0) + 1)

    this.tabBar.innerHTML = ''
    for (const tab of DIFFICULTY_TABS) {
      const count = counts.get(tab) ?? 0
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'lib__tab'
      button.dataset.tab = tab
      button.innerHTML = `<span>${tab}</span><small class="lib__tab-count">${count}</small>`
      button.setAttribute('aria-selected', String(tab === this.tab))
      button.disabled = count === 0
      this.tabBar.append(button)
    }

    // 当前 tab 没谱面时自动切到第一个有内容的 tab
    if ((counts.get(this.tab) ?? 0) === 0) {
      const fallback = DIFFICULTY_TABS.find((tab) => (counts.get(tab) ?? 0) > 0)
      if (fallback) {
        this.tab = fallback
        this.renderTabs()
      }
    }
  }

  private renderList(): void {
    const items = this.filteredRows()
    if (items.length === 0) {
      const text = this.query ? `没有匹配「${this.query}」的谱面` : '该难度下暂无谱面'
      this.listEl.innerHTML = `<div class="lib__empty">${escapeHtml(text)}</div>`
      return
    }
    const fragment = document.createDocumentFragment()
    for (const { row, key } of items) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'lib__row'
      button.dataset.key = key
      button.setAttribute('aria-selected', String(key === this.selectedKey))
      button.innerHTML = `
        <span class="lib__row-title">${escapeHtml(row.title)}</span>
        <span class="lib__row-artist">${escapeHtml(row.artist)}</span>
        <span class="lib__row-level">${escapeHtml(row.difficulty)} Lv.${escapeHtml(row.levelText)}</span>
      `
      fragment.append(button)
    }
    this.listEl.innerHTML = ''
    this.listEl.append(fragment)
    this.hintEl.textContent = `${items.length} 张谱面`
  }

  private selectRow(key: string): void {
    const hit = this.filteredRows().find((item) => item.key === key)
    if (!hit) return
    this.selectedKey = key
    for (const row of this.listEl.querySelectorAll<HTMLElement>('.lib__row')) {
      row.setAttribute('aria-selected', String(row.dataset.key === key))
    }
    this.renderDetail(hit.row)
  }

  private clearSelection(): void {
    this.selectedKey = ''
    this.root.classList.remove('has-detail')
    this.releaseDetailUrl()
    this.detailEl.innerHTML = ''
  }

  private releaseDetailUrl(): void {
    if (this.detailObjectUrl) {
      URL.revokeObjectURL(this.detailObjectUrl)
      this.detailObjectUrl = null
    }
  }

  private renderDetail(row: ChartRow): void {
    const song = this.index?.songs[row.songId]
    this.root.classList.add('has-detail')
    this.releaseDetailUrl()
    const coverUrl = song?.illustration ? this.packUrl(row.packId, song.illustration) : ''
    const charter = row.entry.charter?.trim() || 'Unknown'
    const artist = song?.artist?.trim() || 'Unknown'
    const illustrator = song?.illustrator?.trim() || 'Unknown'
    const isPez = (row.entry.filetype ?? row.entry.file).toLowerCase().endsWith('pez')

    this.detailEl.innerHTML = `
      <div class="lib__cover lib__cover--none">${coverUrl || isPez ? '加载中' : '无曲绘'}</div>
      <div class="lib__detail-title">${escapeHtml(row.title)}</div>
      <div class="lib__meta">
        <span>难度</span><b>${escapeHtml(row.difficulty)} Lv.${escapeHtml(row.levelText)}</b>
        <span>曲师</span><b>${escapeHtml(artist)}</b>
        <span>谱师</span><b>${escapeHtml(charter)}</b>
        <span>画师</span><b>${escapeHtml(illustrator)}</b>
      </div>
      ${matchEffects(this.effects.get(row.songId), row.difficulty, row.levelText) ? `
        ${row.songId === 'Retribution.nmyKryexe' ? `
          <label class="lib__effects">特殊效果<select data-phase>
            <option value="">关闭</option><option value="FirstPhase">毁灭线</option><option value="SecondPhase">重生线</option>
          </select></label>` : '<label class="lib__effects"><input type="checkbox" data-effects />启用特殊效果</label>'}
      ` : ''}
      <div class="lib__actions">
        <button class="lib__btn" type="button" data-action="back">返回</button>
        <button class="lib__btn lib__btn--primary" type="button" data-action="play">开始</button>
      </div>
    `

    const placeholder = this.detailEl.querySelector<HTMLElement>('.lib__cover--none')!
    if (coverUrl || isPez) {
      const pezUrl = this.packUrl(row.packId, row.entry.file)
      void this.loadDetailCover(placeholder, coverUrl, pezUrl)
    }
  }

  private async loadDetailCover(placeholder: HTMLElement, coverUrl: string, pezUrl: string): Promise<void> {
    let blobUrl: string | null = null
    try {
      if (!coverUrl) {
        // 索引里没有曲绘路径时，通过 Range 请求读取 PEZ 内的曲绘。
        const { info } = await readPezInfoByUrl(pezUrl)
        if (info.picture && placeholder.isConnected) {
          blobUrl = await extractPezBlobByUrl(pezUrl, info.picture, 'image/png') ?? null
        }
        if (!blobUrl) {
          placeholder.textContent = '无曲绘'
          return
        }
      }
      const img = document.createElement('img')
      img.className = 'lib__cover'
      img.alt = ''
      img.src = blobUrl ?? coverUrl
      await img.decode()
      if (!placeholder.isConnected) return
      this.detailObjectUrl = blobUrl
      blobUrl = null
      placeholder.replaceWith(img)
    } catch {
      placeholder.textContent = '无曲绘'
    } finally {
      if (blobUrl) URL.revokeObjectURL(blobUrl)
    }
  }

  // ── 取谱面 ────────────────────────────────────────────

  private chartCacheKey(row: ChartRow): string {
    const stamp = row.entry.hash ?? String(this.index?.generatedAt ?? '')
    return `${row.packId}/${row.songId}/${row.entry.file}/${stamp}`
  }

  private async loadChartText(row: ChartRow, showProgress: (text: string) => void): Promise<CachedChart> {
    const key = this.chartCacheKey(row)
    const cached = this.chartCache.get(key)
    if (cached) {
      // 命中后移到队尾（简单 LRU）
      this.chartCache.delete(key)
      this.chartCache.set(key, cached)
      return cached
    }

    const url = this.packUrl(row.packId, row.entry.file)
    const filetype = row.entry.filetype ?? (url.toLowerCase().endsWith('.pez') ? 'pez' : 'json')
    const buffer = await fetchArrayBuffer(url, (loaded, total) => {
      if (total > 0) showProgress(`下载谱面… ${Math.min(100, Math.floor(loaded / total * 100))}%`)
      else showProgress(`下载谱面… ${(loaded / 1048576).toFixed(1)} MB`)
    }, filetype === 'pez' ? 'default' : 'no-cache')

    let result: CachedChart
    if (filetype === 'pez') {
      showProgress('解压谱面…')
      const content = await openPez(buffer)
      result = {
        chartText: content.chartText,
        chartName: content.info.name ?? content.chartName.replace(/\.json$/i, ''),
        ...await extractPezMedia(buffer, content.info),
      }
    } else {
      result = { chartText: new TextDecoder().decode(buffer), chartName: row.title }
    }

    this.chartCache.set(key, result)
    while (this.chartCache.size > CHART_CACHE_LIMIT) {
      const oldest = this.chartCache.keys().next().value
      if (oldest === undefined) break
      const evicted = this.chartCache.get(oldest)
      if (evicted) {
        if (evicted.audioUrl) URL.revokeObjectURL(evicted.audioUrl)
        if (evicted.illustrationUrl) URL.revokeObjectURL(evicted.illustrationUrl)
      }
      this.chartCache.delete(oldest)
    }
    return result
  }

  private async playSelected(): Promise<void> {
    const hit = this.filteredRows().find((item) => item.key === this.selectedKey)
    if (!hit) return
    const row = hit.row
    const song = this.index?.songs[row.songId]
    const playButton = this.detailEl.querySelector<HTMLButtonElement>('[data-action="play"]')
    if (!playButton || playButton.disabled) return
    const isCurrent = () => this.detailEl.contains(playButton)
    const showProgress = (text: string) => {
      if (playButton.textContent !== text) playButton.textContent = text
    }
    playButton.disabled = true
    showProgress('准备谱面…')
    this.setHint('')
    try {
      const chart = await this.loadChartText(row, showProgress)
      if (!isCurrent()) return
      const phase = this.detailEl.querySelector<HTMLSelectElement>('[data-phase]')?.value
      const effects = phase || this.detailEl.querySelector<HTMLInputElement>('[data-effects]')?.checked
        ? matchEffects(this.effects.get(row.songId), row.difficulty, row.levelText) : undefined
      if (effects?.localShader && !effects.local
        && this.options.supportsLocalEffects) {
        showProgress('加载本地特效…')
        try {
          const data = await fetchJson(`${this.base}chart/local-effects/${encodeURIComponent(row.songId)}.json`) as EffectPack['local'] & { version: number, songId: string }
          if (data.version === 2 && data.songId === row.songId) effects.local = data
        } catch (error) {
          console.warn('本地特效加载失败，使用兼容效果', error)
        }
        if (!isCurrent()) return
      }
      const packName = this.packs.find((pack) => pack.id === row.packId)?.name ?? row.packId
      showProgress('准备游玩…')
      await this.options.onPlay({
        effects: effects && phase ? { ...effects, secondPhase: phase === 'SecondPhase' } : effects,
        chartText: chart.chartText,
        chartName: chart.chartName,
        title: row.title,
        difficulty: row.difficulty,
        levelText: row.levelText,
        packName,
        artist: song?.artist?.trim() || 'Unknown',
        illustrator: song?.illustrator?.trim() || 'Unknown',
        charter: row.entry.charter?.trim() || 'Unknown',
        // PEZ 优先用压缩包内解出的资源，json 包用索引里的路径
        illustrationUrl:
          chart.illustrationUrl ??
          (song?.illustration ? this.packUrl(row.packId, song.illustration) : undefined),
        audioUrl: chart.audioUrl ?? (song?.audio ? this.packUrl(row.packId, song.audio) : undefined),
        isCurrent,
      })
    } catch (error) {
      if (isCurrent()) this.setHint(`谱面读取失败：${describe(error)}`, true)
    } finally {
      playButton.disabled = false
      showProgress('开始')
    }
  }

  // ── 提示 ──────────────────────────────────────────────

  private setHint(text: string, isError = false): void {
    this.hintEl.textContent = text
    this.hintEl.style.color = isError ? '#ff8a8a' : ''
  }
}

// ── 工具 ────────────────────────────────────────────────

function cmpLevel(a: ChartRow, b: ChartRow): number {
  return levelValue(a.entry.level) - levelValue(b.entry.level)
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { cache: 'no-cache' })
  if (!response.ok) throw new Error(`HTTP ${response.status} · ${url}`)
  return response.json()
}

async function fetchArrayBuffer(
  url: string,
  onProgress: (loaded: number, total: number) => void,
  cache: RequestCache,
): Promise<ArrayBuffer> {
  const response = await fetch(url, { cache })
  if (!response.ok) throw new Error(`HTTP ${response.status} · ${url}`)
  const total = Number(response.headers.get('content-length') ?? 0)
  if (!response.body) return response.arrayBuffer()

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let loaded = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      chunks.push(value)
      loaded += value.byteLength
      onProgress(loaded, total)
    }
  }
  const merged = new Uint8Array(loaded)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged.buffer
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 详情页需要延迟加载 PEZ 内部曲绘时用（保留给下一步接音频/曲绘） */
export { extractPezBlob, KNOWN_TABS }

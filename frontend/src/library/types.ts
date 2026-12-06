/**
 * 谱面库的数据模型。
 *
 * 目录约定（全部相对于站点根）：
 *   /chart/chart_packs.json          谱包列表
 *   /chart/<packId>/index.json       该谱包的歌曲索引（选曲界面只读这个）
 *   /chart/<packId>/<file>           谱面文件（json 或 pez）
 */

export type ChartFileType = 'json' | 'pez'

/** 索引里的一张谱面 */
export interface ChartEntry {
  difficulty: string
  /** 数字按整数/一位小数显示；字符串原样显示 */
  level?: number | string | null
  file: string
  filetype?: ChartFileType
  charter?: string
  /** 可选：内容指纹，用于缓存失效 */
  hash?: string
}

/** 索引里的一首歌 */
export interface SongEntry {
  id: string
  title?: string
  artist?: string
  illustrator?: string
  audio?: string
  illustration?: string
  charts: ChartEntry[]
}

export interface PackIndex {
  formatVersion?: number
  generatedAt?: number
  songs: Record<string, Omit<SongEntry, 'id'>>
}

export interface PackInfo {
  id: string
  name: string
  /** 索引地址（相对 /chart/）；缺省为 <id>/index.json */
  index?: string
  cover?: string
  description?: string
  order?: number
}

/** 选曲界面里的一行（歌 × 谱面） */
export interface ChartRow {
  packId: string
  songId: string
  title: string
  artist: string
  /** 用于 tab 归类的难度（EZ/HD/IN/AT/Others） */
  tab: DifficultyTab
  /** 谱面自己的难度名（Others 下就是 SP、Legacy 之类） */
  difficulty: string
  levelText: string
  entry: ChartEntry
}

export type DifficultyTab = 'EZ' | 'HD' | 'IN' | 'AT' | 'Others'

export const DIFFICULTY_TABS: DifficultyTab[] = ['EZ', 'HD', 'IN', 'AT', 'Others']

export type SortMode = 'level-desc' | 'level-asc' | 'title' | 'artist' | 'count'

export const SORT_LABELS: Record<SortMode, string> = {
  'level-desc': '等级 ↓',
  'level-asc': '等级 ↑',
  title: '曲名 A→Z',
  artist: '曲师 A→Z',
  count: '谱面数 ↓',
}

/** 难度名 → 归类 tab */
export function tabOf(difficulty: string): DifficultyTab {
  const key = difficulty.trim().toUpperCase()
  if (key === 'EZ' || key === 'HD' || key === 'IN' || key === 'AT') return key
  return 'Others'
}

/** 等级显示：缺省 ?，整数原样，小数保留一位 */
export function formatLevel(level: ChartEntry['level']): string {
  if (level === null || level === undefined || level === '') return '?'
  if (typeof level === 'number') {
    if (!Number.isFinite(level)) return '?'
    return Number.isInteger(level) ? String(level) : level.toFixed(1)
  }
  return String(level)
}

/** 等级用于排序的数值（未知排最后） */
export function levelValue(level: ChartEntry['level']): number {
  if (typeof level === 'number' && Number.isFinite(level)) return level
  if (typeof level === 'string') {
    const parsed = Number.parseFloat(level)
    if (Number.isFinite(parsed)) return parsed
  }
  return Number.NEGATIVE_INFINITY
}

/** 把索引里的 charts（数组或对象写法）统一成数组 */
export function normalizeCharts(raw: unknown): ChartEntry[] {
  if (Array.isArray(raw)) {
    return raw
      .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
      .map((item) => ({
        difficulty: String(item.difficulty ?? item.name ?? 'IN'),
        level: (item.level ?? null) as ChartEntry['level'],
        file: String(item.file ?? ''),
        filetype: (item.filetype as ChartFileType | undefined) ?? undefined,
        charter: item.charter == null ? undefined : String(item.charter),
        hash: item.hash == null ? undefined : String(item.hash),
      }))
      .filter((item) => item.file !== '')
  }
  if (raw && typeof raw === 'object') {
    // 兼容对象写法：{ "IN": { file, level, ... } }
    return Object.entries(raw as Record<string, Record<string, unknown>>).map(([key, value]) => ({
      difficulty: key,
      level: (value?.level ?? null) as ChartEntry['level'],
      file: String(value?.file ?? ''),
      filetype: (value?.filetype as ChartFileType | undefined) ?? undefined,
      charter: value?.charter == null ? undefined : String(value.charter),
      hash: value?.hash == null ? undefined : String(value.hash),
    }))
  }
  return []
}

/** 索引 JSON → 统一结构（容错：未知字段忽略，缺失给默认值） */
export function normalizeIndex(raw: unknown): PackIndex {
  const source = (raw ?? {}) as Record<string, unknown>
  const songsRaw = (source.songs ?? source) as Record<string, Record<string, unknown>>
  const songs: PackIndex['songs'] = {}
  for (const [songId, value] of Object.entries(songsRaw ?? {})) {
    if (!value || typeof value !== 'object') continue
    if (songId === 'formatVersion' || songId === 'generatedAt' || songId === 'songs') continue
    const item = value as Record<string, unknown>
    songs[songId] = {
      title: item.title == null ? undefined : String(item.title),
      artist: item.artist == null ? undefined : String(item.artist),
      illustrator: item.illustrator == null ? undefined : String(item.illustrator),
      audio: item.audio == null ? undefined : String(item.audio),
      illustration: item.illustration == null ? undefined : String(item.illustration),
      charts: normalizeCharts(item.charts),
    }
  }
  return {
    formatVersion: typeof source.formatVersion === 'number' ? source.formatVersion : undefined,
    generatedAt: typeof source.generatedAt === 'number' ? source.generatedAt : undefined,
    songs,
  }
}

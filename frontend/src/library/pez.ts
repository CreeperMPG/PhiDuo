/**
 * PEZ 谱面包读取。
 *
 * PEZ 本质是 ZIP：
 *   info.txt        元数据（Key: Value）
 *   <任意名>.json   Phigros 谱面（formatVersion 1–3）
 *   <音频/曲绘>
 *
 * info.txt 示例：
 *   #
 *   Name: Exoplanetary Mirage
 *   Song: xxx.ogg
 *   Picture: xxx.png
 *   Chart: xxx.json
 *   Level: AT Lv.17.9
 *   Composer: Camellia
 *   Illustrator: xxx
 *   Charter: xxx
 */
import { isSafeEntryName, listZipEntries, readZipEntry } from '../core/zip.ts'

export interface PezInfo {
  name?: string
  song?: string
  picture?: string
  chart?: string
  level?: string
  /** "AT Lv.17.9" → { difficulty: 'AT', level: '17.9' } */
  difficulty?: string
  levelValue?: string
  composer?: string
  illustrator?: string
  charter?: string
}

export interface PezContent {
  info: PezInfo
  /** 谱面 JSON 文本 */
  chartText: string
  /** 谱面文件名（给 HUD 用） */
  chartName: string
  /** 其它条目的名字（音频 / 曲绘），按需再解压 */
  entries: string[]
}

export interface PezMedia {
  audioUrl?: string
  illustrationUrl?: string
}

export function revokePezMedia(media: PezMedia): void {
  if (media.audioUrl) URL.revokeObjectURL(media.audioUrl)
  if (media.illustrationUrl) URL.revokeObjectURL(media.illustrationUrl)
}

/** 解析 info.txt（忽略 # 注释与空行，容忍 BOM 与 CRLF） */
export function parsePezInfo(text: string): PezInfo {
  const info: PezInfo = {}
  for (const rawLine of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) continue
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim().toLowerCase()
    const value = line.slice(colon + 1).trim()
    if (value === '') continue
    switch (key) {
      case 'name':
        info.name = value
        break
      case 'song':
        info.song = value
        break
      case 'picture':
        info.picture = value
        break
      case 'chart':
        info.chart = value
        break
      case 'level': {
        // "AT Lv.17.9" / "IN Lv.15" / "15.6"
        info.level = value
        const match = /^(?:([A-Za-z]+)\s*)?(?:Lv\.?\s*)?([\d.]+)$/.exec(value)
        if (match) {
          info.difficulty = match[1]?.toUpperCase()
          info.levelValue = match[2]
        }
        break
      }
      case 'composer':
        info.composer = value
        break
      case 'illustrator':
        info.illustrator = value
        break
      case 'charter':
        info.charter = value
        break
      default:
        break
    }
  }
  return info
}

/** 打开一个 PEZ 压缩包，读出元数据与谱面文本 */
export async function openPez(buffer: ArrayBuffer): Promise<PezContent> {
  const entries = listZipEntries(buffer)
  for (const entry of entries) {
    if (!isSafeEntryName(entry.name)) throw new Error(`压缩包内路径不安全：${entry.name}`)
  }
  const names = entries.map((entry) => entry.name)

  const decode = (bytes: Uint8Array): string => new TextDecoder('utf-8').decode(bytes)

  // info.txt（名字大小写不敏感）
  const infoName = names.find((name) => name.toLowerCase() === 'info.txt')
  const info = infoName ? parsePezInfo(decode(await readZipEntry(buffer, infoName))) : {}

  // 谱面：优先 info.txt 里声明的，否则取第一个 .json
  const chartName =
    (info.chart && names.find((name) => name.toLowerCase() === info.chart!.toLowerCase())) ??
    names.find((name) => name.toLowerCase().endsWith('.json'))
  if (!chartName) throw new Error('压缩包里没有谱面 JSON')

  const chartText = decode(await readZipEntry(buffer, chartName))
  return { info, chartText, chartName, entries: names }
}

/** 从 PEZ 里取出某个条目并转成 Blob URL（用于曲绘/音频） */
export async function extractPezBlob(
  buffer: ArrayBuffer,
  name: string,
  fallbackType: string,
): Promise<string> {
  const bytes = await readZipEntry(buffer, name)
  const type = guessMime(name, fallbackType)
  // 复制到独立的 ArrayBuffer，避免 BlobPart 的类型收窄问题
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return URL.createObjectURL(new Blob([copy.buffer], { type }))
}

/** 缺失或损坏的可选媒体不影响谱面读取。 */
export async function extractPezMedia(buffer: ArrayBuffer, info: PezInfo): Promise<PezMedia> {
  const [audioUrl, illustrationUrl] = await Promise.all([
    info.song ? extractPezBlob(buffer, info.song, 'audio/ogg').catch(() => undefined) : undefined,
    info.picture ? extractPezBlob(buffer, info.picture, 'image/png').catch(() => undefined) : undefined,
  ])
  return { audioUrl, illustrationUrl }
}

// ── 按需读取（不下载整个 PEZ）─────────────────────────────

interface LocalEntry {
  name: string
  method: number
  size: number
  /** 数据在文件里的起始偏移 */
  dataStart: number
  /** 下一个条目的本地头偏移 */
  next: number
}

async function fetchRange(url: string, start: number, end: number): Promise<Uint8Array> {
  const response = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } })
  if (!response.ok && response.status !== 206) throw new Error(`HTTP ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

/**
 * 顺序读本地头（每个条目只有 30 字节头 + 名字），
 * 谱面包里条目都是 stored（未压缩），所以能直接算出每个条目的偏移。
 */
async function readLocalEntry(url: string, offset: number): Promise<LocalEntry | null> {
  const header = await fetchRange(url, offset, offset + 4095)
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength)
  if (header.byteLength < 30 || view.getUint32(0, true) !== 0x04034b50) return null
  const method = view.getUint16(8, true)
  const compressedSize = view.getUint32(18, true)
  const nameLength = view.getUint16(26, true)
  const extraLength = view.getUint16(28, true)
  if (30 + nameLength > header.byteLength) return null
  const name = new TextDecoder('utf-8').decode(header.subarray(30, 30 + nameLength))
  const dataStart = offset + 30 + nameLength + extraLength
  return { name, method, size: compressedSize, dataStart, next: dataStart + compressedSize }
}

/** 只读 info.txt 与条目表（几次 range 请求，几 KB） */
export async function readPezInfoByUrl(url: string, maxEntries = 8): Promise<{
  info: PezInfo
  entries: LocalEntry[]
}> {
  const entries: LocalEntry[] = []
  let offset = 0
  for (let i = 0; i < maxEntries; i++) {
    let entry: LocalEntry | null = null
    try {
      entry = await readLocalEntry(url, offset)
    } catch {
      break
    }
    if (!entry) break
    entries.push(entry)
    if (entry.next <= offset) break
    offset = entry.next
  }
  const infoEntry = entries.find((entry) => entry.name.toLowerCase() === 'info.txt')
  let info: PezInfo = {}
  if (infoEntry && infoEntry.method === 0 && infoEntry.size > 0) {
    try {
      const bytes = await fetchRange(url, infoEntry.dataStart, infoEntry.dataStart + infoEntry.size - 1)
      info = parsePezInfo(new TextDecoder('utf-8').decode(bytes))
    } catch {
      info = {}
    }
  }
  return { info, entries }
}

/** 按需取某个条目并转 Blob URL（只下载这一个文件） */
export async function extractPezBlobByUrl(
  url: string,
  entryName: string,
  fallbackType: string,
): Promise<string | undefined> {
  const { entries } = await readPezInfoByUrl(url)
  const entry =
    entries.find((item) => item.name.toLowerCase() === entryName.toLowerCase()) ??
    entries.find((item) => item.name.toLowerCase().endsWith(`.${fallbackType.split('/')[1]}`))
  if (!entry || entry.method !== 0 || entry.size <= 0) return undefined
  const bytes = await fetchRange(url, entry.dataStart, entry.dataStart + entry.size - 1)
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return URL.createObjectURL(new Blob([copy.buffer], { type: guessMime(entry.name, fallbackType) }))
}

function guessMime(name: string, fallback: string): string {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
  switch (ext) {
    case 'png':
      return 'image/png'
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg'
    case 'webp':
      return 'image/webp'
    case 'ogg':
      return 'audio/ogg'
    case 'mp3':
      return 'audio/mpeg'
    case 'wav':
      return 'audio/wav'
    default:
      return fallback
  }
}

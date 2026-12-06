/**
 * 极简 ZIP 读取（只做“列出条目 + 取单个条目”），零依赖。
 *
 * 支持 stored(0) 与 deflate(8)，deflate 用浏览器原生 DecompressionStream('deflate-raw')。
 * 不支持 ZIP64（谱面包单个文件远小于 4GB）。
 */

export interface ZipEntry {
  name: string
  method: number
  compressedSize: number
  size: number
  offset: number
}

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50

/** 列出压缩包内所有条目 */
export function listZipEntries(buffer: ArrayBuffer): ZipEntry[] {
  const view = new DataView(buffer)
  const bytes = new Uint8Array(buffer)
  if (bytes.length < 22) throw new Error('不是有效的压缩包（太小）')

  // 从尾部往前找 EOCD（注释最长 65535 字节）
  let eocd = -1
  const min = Math.max(0, bytes.length - 22 - 0xffff)
  for (let i = bytes.length - 22; i >= min; i--) {
    if (view.getUint32(i, true) === EOCD_SIGNATURE) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('不是有效的压缩包（找不到目录）')

  const count = view.getUint16(eocd + 10, true)
  let ptr = view.getUint32(eocd + 16, true)
  const decoder = new TextDecoder('utf-8')
  const entries: ZipEntry[] = []

  for (let i = 0; i < count; i++) {
    if (ptr + 46 > bytes.length || view.getUint32(ptr, true) !== CENTRAL_SIGNATURE) {
      throw new Error('压缩包目录损坏')
    }
    const method = view.getUint16(ptr + 10, true)
    const compressedSize = view.getUint32(ptr + 20, true)
    const size = view.getUint32(ptr + 24, true)
    const nameLength = view.getUint16(ptr + 28, true)
    const extraLength = view.getUint16(ptr + 30, true)
    const commentLength = view.getUint16(ptr + 32, true)
    const offset = view.getUint32(ptr + 42, true)
    const name = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLength))
    if (compressedSize === 0xffffffff || size === 0xffffffff || offset === 0xffffffff) {
      throw new Error(`不支持 ZIP64 条目：${name}`)
    }
    entries.push({ name, method, compressedSize, size, offset })
    ptr += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

/** 取单个条目的内容（按名字精确匹配，找不到时忽略大小写再试一次） */
export async function readZipEntry(buffer: ArrayBuffer, name: string): Promise<Uint8Array> {
  const entries = listZipEntries(buffer)
  const lower = name.toLowerCase()
  const entry =
    entries.find((item) => item.name === name) ??
    entries.find((item) => item.name.toLowerCase() === lower)
  if (!entry) throw new Error(`压缩包里没有 ${name}`)

  const view = new DataView(buffer)
  const bytes = new Uint8Array(buffer)
  if (view.getUint32(entry.offset, true) !== LOCAL_SIGNATURE) throw new Error('压缩包本地头损坏')
  const nameLength = view.getUint16(entry.offset + 26, true)
  const extraLength = view.getUint16(entry.offset + 28, true)
  const start = entry.offset + 30 + nameLength + extraLength
  const data = bytes.subarray(start, start + entry.compressedSize)

  if (entry.method === 0) return data
  if (entry.method !== 8) throw new Error(`不支持的压缩方式：${entry.method}`)

  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** 安全校验：拒绝路径穿越与绝对路径 */
export function isSafeEntryName(name: string): boolean {
  if (name.startsWith('/') || name.startsWith('\\')) return false
  if (/^[a-zA-Z]:/.test(name)) return false
  return !name.split(/[\\/]/).includes('..')
}

import type { NoteKind } from '../core/types.ts'
import { COLORS } from './theme.ts'

export interface Texture {
  readonly image: HTMLImageElement
  readonly width: number
  readonly height: number
  /**
   * 不透明体占整图宽度的比例（_mh 贴图带外扩留白，约 0.928）。
   * 绘制时按 1/bodyRatioX 放大，保证普通版和高亮版的“实体”一样宽。
   */
  readonly bodyRatioX: number
  /** 不透明体在整图中的竖向起点（0–1） */
  readonly visibleTop: number
  /** 不透明体占整图高度的比例（0–1） */
  readonly visibleHeight: number
}

export interface NoteTexturePair {
  readonly normal: Texture
  readonly mh: Texture
}

/** Hold 由头 / 身体 / 尾三段拼成，身体按实际长度拉伸 */
export interface HoldTextures {
  readonly head: Texture
  readonly body: Texture
  readonly end: Texture
  readonly headMh: Texture
  readonly bodyMh: Texture
}

/** 整图绘制的音符类型（Hold 单独处理） */
export type SimpleNoteKind = Exclude<NoteKind, 'hold'>

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error(`贴图加载失败：${url}`))
    image.src = url
  })
}

interface ContentBox {
  ratioX: number
  /** 实体在整图中的竖向起点（0–1） */
  top: number
  /** 实体占整图高度的比例（0–1） */
  heightRatio: number
}

/**
 * 量出不透明区域（包围盒）。
 *
 * 阈值取 200 而不是 128：_mh 头部贴图下半截是「黄色高光」（alpha 182→0），
 * 用 128 会把光晕算进头部，头被撑大、光晕糊在身体下沿上，看起来像重合。
 * 用 200 只认实心部分（青色条），尺寸和普通版一致。
 * 整张图都很淡时（例如尾部贴图 alpha≈98）退回 128。
 */
function measureContent(image: HTMLImageElement): ContentBox {
  const w = image.naturalWidth
  const h = image.naturalHeight
  if (w === 0 || h === 0) return { ratioX: 1, top: 0, heightRatio: 1 }
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return { ratioX: 1, top: 0, heightRatio: 1 }
  ctx.drawImage(image, 0, 0)
  const data = ctx.getImageData(0, 0, w, h).data

  const box = (threshold: number): ContentBox | null => {
    let minX = w
    let maxX = -1
    let minY = h
    let maxY = -1
    for (let y = 0; y < h; y++) {
      const row = y * w * 4
      for (let x = 0; x < w; x++) {
        if (data[row + x * 4 + 3] > threshold) {
          if (x < minX) minX = x
          if (x > maxX) maxX = x
          if (y < minY) minY = y
          if (y > maxY) maxY = y
        }
      }
    }
    if (maxX < 0) return null
    return {
      ratioX: (maxX - minX + 1) / w,
      top: minY / h,
      heightRatio: (maxY - minY + 1) / h,
    }
  }

  return box(200) ?? box(128) ?? { ratioX: 1, top: 0, heightRatio: 1 }
}

async function loadTexture(url: string): Promise<Texture> {
  const image = await loadImage(url)
  const box = measureContent(image)
  return {
    image,
    width: image.naturalWidth,
    height: image.naturalHeight,
    bodyRatioX: box.ratioX,
    visibleTop: box.top,
    visibleHeight: box.heightRatio,
  }
}

/**
 * 把白色特效图染成纯色，只保留 alpha 通道（source-in）。
 * 结果是一张和原图同尺寸的离屏 canvas，可以继续按帧切片绘制。
 */
function tintSheet(image: HTMLImageElement, color: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法创建特效染色画布')
  ctx.drawImage(image, 0, 0)
  ctx.globalCompositeOperation = 'source-in'
  ctx.fillStyle = color
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  return canvas
}

/** 打击特效可用的判定染色档位 */
export type HitFxTint = 'perfect' | 'good'

/** 染色后的贴图（离屏 canvas） */
export interface TintedTexture {
  readonly canvas: HTMLCanvasElement
  readonly width: number
  readonly height: number
}

/** 贴图资源：音符（普通 / 双押高亮）、Hold 三段与打击特效序列帧 */
export class Assets {
  readonly notes: Record<SimpleNoteKind, NoteTexturePair>
  readonly hold: HoldTextures
  readonly hitFx: Texture
  /** 按判定结果染色的特效序列图（Perfect 金 / Good 蓝） */
  readonly hitFxTinted: Record<HitFxTint, HTMLCanvasElement>
  /** Tap 判 Bad 时用的暗红贴图 */
  readonly tapBad: TintedTexture
  /** 顶部进度条贴图（1919×11：灰条 + 右端白色前沿，按 progress 整体滑入） */
  readonly progressBar: Texture
  readonly hitFxCols = 5
  readonly hitFxRows = 6

  private constructor(
    notes: Record<SimpleNoteKind, NoteTexturePair>,
    hold: HoldTextures,
    hitFx: Texture,
    hitFxTinted: Record<HitFxTint, HTMLCanvasElement>,
    tapBad: TintedTexture,
    progressBar: Texture,
  ) {
    this.notes = notes
    this.hold = hold
    this.hitFx = hitFx
    this.hitFxTinted = hitFxTinted
    this.tapBad = tapBad
    this.progressBar = progressBar
  }

  static async load(baseUrl = import.meta.env.BASE_URL): Promise<Assets> {
    const dir = `${baseUrl}assets/notes/`
    const kinds: SimpleNoteKind[] = ['tap', 'drag', 'flick']

    const pairs = await Promise.all(
      kinds.map(async (kind): Promise<[SimpleNoteKind, NoteTexturePair]> => {
        const [normal, mh] = await Promise.all([
          loadTexture(`${dir}${kind}.png`),
          loadTexture(`${dir}${kind}_mh.png`),
        ])
        return [kind, { normal, mh }]
      }),
    )

    const [head, body, end, headMh, bodyMh, hitFx, progressBar] = await Promise.all([
      loadTexture(`${dir}hold_head.png`),
      loadTexture(`${dir}hold_body.png`),
      loadTexture(`${dir}hold_end.png`),
      loadTexture(`${dir}hold_head_mh.png`),
      loadTexture(`${dir}hold_body_mh.png`),
      loadTexture(`${baseUrl}assets/fx/hit_fx.png`),
      loadTexture(`${baseUrl}assets/ui/progress.png`),
    ])

    // 命中特效：Perfect 用判定线的金色，Good 用 FC 蓝
    const hitFxTinted: Record<HitFxTint, HTMLCanvasElement> = {
      perfect: tintSheet(hitFx.image, COLORS.fxPerfect),
      good: tintSheet(hitFx.image, COLORS.fxGood),
    }

    // Tap 判 Bad 的暗红贴图
    const tapPair = pairs.find(([kind]) => kind === 'tap')![1]
    const tapBadCanvas = tintSheet(tapPair.normal.image, COLORS.badNote)

    return new Assets(
      Object.fromEntries(pairs) as Record<SimpleNoteKind, NoteTexturePair>,
      { head, body, end, headMh, bodyMh },
      hitFx,
      hitFxTinted,
      { canvas: tapBadCanvas, width: tapBadCanvas.width, height: tapBadCanvas.height },
      progressBar,
    )
  }
}

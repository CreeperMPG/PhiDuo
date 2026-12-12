import { LAYOUT } from '../core/constants.ts'

export interface CanvasStageOptions {
  /** 设备像素比上限，低端设备可降到 1 */
  maxPixelRatio?: number
  /** 逻辑画布最大宽高比，超出部分水平留边 */
  maxAspect?: number
  /** 留边与清屏颜色 */
  letterboxColor?: string
  /**
   * 屏蔽浏览器默认手势：右键菜单、选择、拖拽、触摸滚动/缩放/长按菜单、
   * Safari 双指缩放。触屏游玩时避免误触，默认开启。
   */
  blockBrowserGestures?: boolean
}

/**
 * 独立封装的画布舞台。
 *
 * 职责只有三件事：
 *  1. 维护“设备像素 → 逻辑画布”的换算（DPR、≤16:9 裁剪、水平留边）；
 *  2. 提供一块逻辑画布（layer）给渲染器用；所有游戏坐标都是这块画布的像素；
 *  3. 每帧把逻辑画布按 1:1 合成到屏幕画布中央。
 *
 * 它不认识谱面、音符或判定——换渲染器、换游戏都直接复用。
 */
export class CanvasStage {
  readonly root: HTMLElement
  /** 屏幕画布（DOM） */
  readonly canvas: HTMLCanvasElement
  readonly gl: WebGLRenderingContext | null
  private readonly ctx: CanvasRenderingContext2D | null
  private effectDrawn = false
  readonly hudCtx: CanvasRenderingContext2D | null
  /** 音符和 HUD 图层，Canvas 2D 回退时作为离屏画布。 */
  readonly layer: HTMLCanvasElement
  readonly layerCtx: CanvasRenderingContext2D

  /** 逻辑画布尺寸（像素） */
  width = 0
  height = 0
  /** 屏幕位图尺寸（含 DPR） */
  deviceWidth = 0
  deviceHeight = 0
  /** 逻辑画布在屏幕位图中的偏移 */
  offsetX = 0
  offsetY = 0

  /** 尺寸变化回调（渲染器可借此重建缓存） */
  onResize: (() => void) | null = null

  /**
   * 画面是否被整体旋转了 180°（转板）。
   * 旋转由 #stage 的 CSS transform 完成，包围盒不变，但指针的归一化坐标要取反，
   * 否则判定位置会和看到的画面上下左右相反。
   */
  flipped = false

  private readonly maxPixelRatio: number
  private readonly maxAspect: number
  private gameShape: { aspect: number; maxHeight: number } | null = null
  private readonly letterboxColor: string | undefined
  private readonly observer: ResizeObserver
  /** 已注册的浏览器默认行为拦截器，dispose 时移除 */
  private readonly blockers: Array<[EventTarget, string, EventListener, AddEventListenerOptions?]> = []

  constructor(root: HTMLElement, options: CanvasStageOptions = {}) {
    this.root = root
    this.maxPixelRatio = options.maxPixelRatio ?? 2
    this.maxAspect = options.maxAspect ?? LAYOUT.maxAspect
    this.letterboxColor = options.letterboxColor
    const canvas = document.createElement('canvas')
    canvas.className = 'phi-stage__canvas'
    canvas.draggable = false
    const layer = document.createElement('canvas')

    const attributes: WebGLContextAttributes = { alpha: true, antialias: false, depth: false, stencil: false }
    const gl = canvas.getContext('webgl2', attributes) ?? canvas.getContext('webgl', attributes)
    const ctx = gl ? null : canvas.getContext('2d')
    const layerCtx = layer.getContext('2d')
    if ((!gl && !ctx) || !layerCtx) throw new Error('当前环境不支持 Canvas 2D')

    this.canvas = canvas
    this.ctx = ctx
    this.gl = gl
    this.hudCtx = gl ? document.createElement('canvas').getContext('2d') : null
    this.layer = layer
    this.layerCtx = layerCtx
    if (gl) {
      layer.className = 'phi-stage__scene'
      root.appendChild(layer)
      if (this.letterboxColor) root.style.backgroundColor = this.letterboxColor
    }
    root.appendChild(canvas)
    if (this.hudCtx) {
      this.hudCtx.canvas.className = 'phi-stage__foreground'
      root.appendChild(this.hudCtx.canvas)
    }

    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(root)
    window.addEventListener('resize', this.handleWindowResize)
    if (options.blockBrowserGestures !== false) this.blockBrowserGestures()
    this.resize()
  }

  /**
   * 屏蔽会干扰游玩的浏览器默认行为：
   * - contextmenu：右键 / 安卓长按菜单
   * - selectstart / dragstart：误选、拖拽画布
   * - touchstart / touchmove：滚动、双指缩放、下拉刷新（配合 CSS `touch-action: none`）
   * - gesturestart/change/end：Safari 的双指缩放
   */
  private blockBrowserGestures(): void {
    const stop: EventListener = (event) => event.preventDefault()
    const targets: EventTarget[] = [this.canvas]
    const types: Array<{ type: string; options?: AddEventListenerOptions }> = [
      { type: 'contextmenu' },
      { type: 'selectstart' },
      { type: 'dragstart' },
      { type: 'touchstart', options: { passive: false } },
      { type: 'touchmove', options: { passive: false } },
      { type: 'gesturestart' },
      { type: 'gesturechange' },
      { type: 'gestureend' },
    ]
    for (const target of targets) {
      for (const { type, options } of types) {
        target.addEventListener(type, stop, options)
        this.blockers.push([target, type, stop, options])
      }
    }
  }

  private readonly handleWindowResize = (): void => {
    this.resize()
  }

  setGameShape(aspect: number, maxHeight: number): void {
    this.gameShape = maxHeight > 0 ? { aspect, maxHeight } : null
    this.resize()
  }

  acceptsPointer(x: number, y: number): boolean {
    return this.gameShape === null || (x >= 0 && x < this.width && y >= 0 && y < this.height)
  }

  resize(): void {
    const rect = this.root.getBoundingClientRect()
    const cssWidth = Math.max(1, Math.floor(rect.width))
    const cssHeight = Math.max(1, Math.floor(rect.height))
    const dpr = Math.min(window.devicePixelRatio || 1, this.maxPixelRatio)
    const availableWidth = Math.max(1, Math.round(cssWidth * dpr))
    const availableHeight = Math.max(1, Math.round(cssHeight * dpr))
    const shape = this.gameShape
    const deviceHeight = shape
      ? Math.max(1, Math.min(shape.maxHeight, availableHeight, Math.floor(availableWidth / shape.aspect)))
      : availableHeight
    const deviceWidth = shape
      ? Math.min(availableWidth, Math.max(1, Math.round(deviceHeight * shape.aspect)))
      : availableWidth
    const width = shape ? deviceWidth : Math.min(deviceWidth, Math.round(deviceHeight * this.maxAspect))
    const offsetX = Math.round((deviceWidth - width) / 2)
    const cssScaleX = cssWidth / availableWidth
    const cssScaleY = cssHeight / availableHeight
    const left = shape ? (rect.width - deviceWidth * cssScaleX) / 2 : 0
    const top = shape ? (rect.height - deviceHeight * cssScaleY) / 2 : 0

    const style = this.canvas.style
    style.position = shape ? 'absolute' : ''
    style.left = `${left}px`
    style.top = `${top}px`
    style.width = `${deviceWidth * cssScaleX}px`
    style.height = `${deviceHeight * cssScaleY}px`
    style.setProperty('--game-inset-left', `${offsetX * cssScaleX}px`)
    style.setProperty('--game-inset-right', `${(deviceWidth - width - offsetX) * cssScaleX}px`)
    const viewport = this.root.style
    viewport.setProperty('--game-view-left', `${left + offsetX * cssScaleX}px`)
    viewport.setProperty('--game-view-top', style.top)
    viewport.setProperty('--game-view-width', `${width * cssScaleX}px`)
    viewport.setProperty('--game-view-height', style.height)
    if (this.gl) {
      for (const layer of [this.layer, this.hudCtx?.canvas]) {
        if (!layer) continue
        layer.style.left = `${left + offsetX * cssScaleX}px`
        layer.style.top = `${top}px`
        layer.style.width = `${width * cssScaleX}px`
        layer.style.height = style.height
      }
    }

    if (deviceWidth === this.deviceWidth && deviceHeight === this.deviceHeight && width === this.width) {
      return
    }

    this.deviceWidth = deviceWidth
    this.deviceHeight = deviceHeight
    this.canvas.width = deviceWidth
    this.canvas.height = deviceHeight

    this.height = deviceHeight
    this.width = width
    this.offsetX = offsetX
    this.offsetY = 0

    this.layer.width = this.width
    this.layer.height = this.height
    if (this.hudCtx) {
      this.hudCtx.canvas.width = this.width
      this.hudCtx.canvas.height = this.height
    }

    this.onResize?.()
  }

  /** 一帧开始：复位逻辑画布状态并清屏 */
  beginFrame(): void {
    this.effectDrawn = false
    for (const ctx of [this.layerCtx, this.hudCtx]) {
      if (!ctx) continue
      ctx.resetTransform()
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'source-over'
      ctx.clearRect(0, 0, this.width, this.height)
    }
  }

  beginEffect(): void {
    if (!this.gl || this.gl.isContextLost()) return
    this.gl.disable(this.gl.SCISSOR_TEST)
    this.gl.clearColor(0, 0, 0, 0)
    this.gl.clear(this.gl.COLOR_BUFFER_BIT)
    this.effectDrawn = true
  }

  /** Present the Canvas 2D fallback or clear an unused WebGL effect layer. */
  present(): void {
    if (this.gl) {
      if (!this.effectDrawn) this.beginEffect()
      return
    }
    const ctx = this.ctx!
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
    if (this.offsetX > 0 || this.offsetY > 0) {
      ctx.clearRect(0, 0, this.deviceWidth, this.deviceHeight)
      if (this.letterboxColor) {
        ctx.fillStyle = this.letterboxColor
        ctx.fillRect(0, 0, this.deviceWidth, this.deviceHeight)
      }
    }
    ctx.drawImage(this.layer, this.offsetX, this.offsetY)
  }

  /** 客户端坐标 → 逻辑画布坐标（后续手动游玩用） */
  toLogical(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect()
    let nx = rect.width === 0 ? 0 : (clientX - rect.left) / rect.width
    let ny = rect.height === 0 ? 0 : (clientY - rect.top) / rect.height
    // 转板：画布绕自身中心转了 180°，包围盒不变，但元素的局部坐标要镜像
    if (this.flipped) {
      nx = 1 - nx
      ny = 1 - ny
    }
    return {
      x: nx * this.deviceWidth - this.offsetX,
      y: ny * this.deviceHeight - this.offsetY,
    }
  }

  dispose(): void {
    this.observer.disconnect()
    window.removeEventListener('resize', this.handleWindowResize)
    for (const [target, type, listener] of this.blockers) {
      target.removeEventListener(type, listener)
    }
    this.blockers.length = 0
    this.canvas.remove()
    this.layer.remove()
    this.hudCtx?.canvas.remove()
    this.onResize = null
  }
}

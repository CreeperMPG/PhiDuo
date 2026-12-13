import { configure, loadMap } from './ConfiguredPass.ts'
import { sampleTrack, type LocalEffects } from '../core/effectPack.ts'
import { compile } from './BlockAreaEffect.ts'

type GL = WebGL2RenderingContext
const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
const view = new Float32Array([.5, 0, 0, 0, 0, .5, 0, 0, 0, 0, 1, 0, .5, .5, 0, 1])

function pass(gl: GL, [vs, fs]: [string, string], buffer: WebGLBuffer, grid = false, raw = false) {
  if (grid && fs.includes('_BodyBrightness')) {
    // The prefab rotates its edge quad clockwise by 90 degrees.
    vs = vs.replace(/in_TEXCOORD0\.xy/g, 'vec2(1.0 - in_TEXCOORD0.y, in_TEXCOORD0.x)')
    // Spread the brightest columns across adjacent texels before the camera bloom.
    fs = fs.replace('texture(_MainTex, u_xlat0.xy).xz', `(
      texture(_MainTex, u_xlat0.xy).xz * .52
      + (texture(_MainTex, u_xlat0.xy + vec2(0., .004)).xz
      + texture(_MainTex, u_xlat0.xy - vec2(0., .004)).xz) * .24)`)
  }
  const program = gl.createProgram()!
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    // Unity camera targets ignore output alpha. The browser composites it over Canvas 2D.
    const source = !raw && !grid && type === gl.FRAGMENT_SHADER
      ? src.replace('void main()', 'uniform highp float phiBrightness, phiThreshold, phiLod; void cameraPass()')
        .replace('texture(_BlurTex, vs_TEXCOORD0.xy)', '(max(textureLod(_BlurTex, vs_TEXCOORD0.xy, phiLod) - phiThreshold, 0.0) * min(3.0, phiBrightness * 0.35))')
        + '\nvoid main(){ cameraPass(); SV_Target0.a = 1.; }'
      : src
    const shader = compile(gl, type, source)
    if (!shader) throw Error('GLES3 compilation failed')
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program) ?? 'Link failed')
  gl.useProgram(program)
  const vao = gl.createVertexArray()
  gl.bindVertexArray(vao)
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  for (const [name, offset] of [['in_POSITION0', 0], ['in_TEXCOORD0', 8]] as const) {
    const i = gl.getAttribLocation(program, name)
    if (i < 0) continue
    gl.enableVertexAttribArray(i)
    gl.vertexAttribPointer(i, 2, gl.FLOAT, false, 16, offset)
  }
  const u: Record<string, WebGLUniformLocation> = {}
  for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
    const name = gl.getActiveUniform(program,i)!.name.replace('[0]','')
    u[name] = gl.getUniformLocation(program, name)!
  }
  for (const name of ['ObjectToWorld', 'MatrixVP', 'MatrixV']) {
    const location = u['hlslcc_mtx4x4unity_'+name]
    if (location) gl.uniform4fv(location, name === 'MatrixV' ? view : identity)
  }
  const color = gl.getAttribLocation(program, 'in_COLOR0')
  return () => {
    gl.useProgram(program)
    gl.bindVertexArray(vao)
    if (color >= 0) {
      const tint = u._ColorMixStrength ? 0 : 1
      gl.vertexAttrib4f(color, tint, tint, tint, 1)
    }
    return u
  }
}

function target(gl: GL) {
  const texture = gl.createTexture()!
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, axis, gl.CLAMP_TO_EDGE)
  const frame = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
  return {frame, texture}
}

// Unity's camera blits use bottom-left UVs.
export class LocalPipeline {
  private gl: GL
  readonly data: LocalEffects
  private configured = new Map<string, ReturnType<typeof configure>>()
  private programs: Record<string, ReturnType<typeof pass>> = {}
  private maps: Record<string, WebGLTexture> = {}
  private buffers: ReturnType<typeof target>[]
  private noise?: ReturnType<typeof target>
  private cube?: HTMLCanvasElement
  private width = 0
  private height = 0
  private index = 0

  constructor(gl: GL, data: LocalEffects) {
    this.gl = gl
    this.data = data
    const required: Record<string, string[]> = {
      lightband: ['bandWidth', 'bandSmoothness'],
      grid: ['gridOpacity'],
      chapteredge: ['edgePosY'],
      framegrid: ['gridRadius','gridThickness','gridGlobalBrightness','gridBaseBrightness','gridSmoothness'],
      radialblur: ['radialBlurRadius','radialBlurDeform'],
      glitchdog: ['glitchDogScale', 'glitchMapBrightness', 'glitchMapContrast'],
      vignetteplus: ['vignetteDarkness', 'vignetteRadius'],
      glitch: ['glitchRange'], rgbshift: ['shiftRadius'], bloom: ['bloomBrightness'],
      lensdistortion: ['convergence'],
      exposure_saturate_contrast: ['exposure', 'saturate', 'contrast'],
      dimensionslash: Array.from({length: 5}, (_, i) => 'slash' + (i + 1) + 'Strength'),
    }
    const custom = data.customPasses ?? {}
    if (Object.keys(custom).some(name => Object.hasOwn(required, name) || ['noise','kaleido'].includes(name)))
      throw Error('Custom pass conflicts with built-in name')
    if (!data.passes.length || data.passes.length > 16 || !Number.isFinite(data.start)
      || data.passes.some(name => !Object.hasOwn(custom, name) && (!Object.hasOwn(required, name)
        || required[name].some(key => !data.tracks[data.bindings[key] ?? key])))
      || Object.values(data.bindings).some(key => !data.tracks[key])
      || (data.passes.includes('dimensionslash') && data.cuts.length !== 5)
      || data.cuts.some(list => !list.length || list.some(c =>
        ![c.time, c.lineDir, c.slashDir, c.pos.x, c.pos.y].every(Number.isFinite)))
      || Object.values(data.tracks).some(keys => !keys.length || !keys.every((v, i) =>
        v.length === 3 && v.every(Number.isFinite) && (!i || v[0] > keys[i - 1][0]))))
      throw Error('Invalid local timeline')
    const buffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 0, 0, 3, -1, 2, 0, -1, 3, 0, 2]), gl.STATIC_DRAW)
    try {
      const maps = new Map<string, WebGLTexture>()
      for (const [key, spec] of Object.entries(data.textureSpecs ?? {}))
        maps.set(key, loadMap(gl, spec, data.textures[key]))
      for (const name of data.passes) {
        if (Object.hasOwn(custom, name)) {
          const spec = custom[name]
          const pair = data.shaders[spec.shader ?? name]?.[spec.variant ?? 0]
          if (!pair || pair.length !== 2) throw Error('Missing shader: ' + name)
          if (!this.configured.has(name))
            this.configured.set(name, configure(gl, data, spec, pass(gl, pair, buffer!, false, true), maps))
          continue
        }
        const variant = name === 'framegrid' || name === 'glitch' && !data.settings.glitch[13] ? 1 : 0
        this.programs[name] = pass(gl, data.shaders[name][variant], buffer!, name === 'grid' || name === 'framegrid' || name === 'chapteredge')
        if (!data.settings[name]?.length) throw Error(name)
      }
      if (data.particles) {
        const alpha = atob(data.textures.cube)
        if (alpha.length !== 65536 || data.particles.length > 2 || data.particles.some(p =>
          !(p.rate > 0 && p.lifetime > 0 && p.rate * p.lifetime <= 512))) throw Error('Invalid particle data')
        this.cube = document.createElement('canvas')
        this.cube.width = this.cube.height = 256
        const image = new ImageData(256, 256)
        image.data.fill(255)
        for (let i = 0; i < alpha.length; i++) image.data[4 * i + 3] = alpha.charCodeAt(i)
        this.cube.getContext('2d')!.putImageData(image, 0, 0)
      }
      if (data.kaleido) this.programs.kaleido = pass(gl, data.shaders.kaleido[0], buffer!)
      if (data.passes.includes('vignetteplus') && data.tracks.vignetteNoiseBrightness) {
        this.programs.noise = pass(gl, data.shaders.vignetteplus[1], buffer!)
        this.noise = target(gl)
      }
      for (const [name, w, depth] of [['Edge2', 1024, 1], ['Edge2_Blured', 1024, 1], ['FrameBase', 128, 1], ['_Normal', 512, 1], ['_TransMap', 512, 1], ['grid', 256, 1], ['wire', 1024, 11], ['Glitch4in1', 512, 1], ['GlitchMap', 1024, 1], ['DisplaceMap', 512, 1]] as const) {
        const owner = name.startsWith('Edge2') ? 'chapteredge' : name === 'FrameBase' ? 'framegrid' : name === 'grid' ? 'grid' : name === 'Glitch4in1' ? 'glitch' : 'glitchdog'
        if (name.startsWith('_') ? !data.kaleido : !data.passes.includes(owner)) continue
        if (!data.textures[name]) throw Error('Missing texture: ' + name)
        const str = atob(data.textures[name])
        const rgb = name.startsWith('Edge2') || name === 'FrameBase' || name.startsWith('_') || name === 'Glitch4in1' || name === 'grid'
        if (str.length !== w * w * depth * (rgb ? 3 : 1)) throw Error(name)
        const bytes = new Uint8Array(str.length)
        for (let i = 0; i < bytes.length; i++) bytes[i] = str.charCodeAt(i)
        const type = depth > 1 ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D
        gl.bindTexture(type, this.maps[name] = gl.createTexture()!)
        gl.texParameteri(type, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
        if (depth > 1) gl.texImage3D(type, 0, gl.R8, w, w, depth, 0, gl.RED, gl.UNSIGNED_BYTE, bytes)
        else gl.texImage2D(type, 0, rgb?gl.RGB8:gl.R8, w, w, 0, rgb?gl.RGB:gl.RED, gl.UNSIGNED_BYTE, bytes)
      }
      this.buffers = [target(gl), target(gl)]
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.bindVertexArray(null)
      gl.activeTexture(gl.TEXTURE0)
    }
  }

  get identityColor() {
    const { passes, tracks, bindings } = this.data
    if (this.data.customPasses?.exposure_saturate_contrast || passes.length !== 1 || passes[0] !== 'exposure_saturate_contrast') return false
    for (const key of ['exposure', 'contrast', 'saturate']) {
      const track = tracks[bindings[key] ?? key]
      if (track?.length !== 1 || track[0][1] !== 1) return false
    }
    return true
  }

  // Reconstruct both emitters from chart time so a seek never leaves stale particles.
  drawParticles(ctx: CanvasRenderingContext2D, W: number, H: number, clock: number) {
    const local = this.data
    if (this.cube && local.particles && local.particleStart !== undefined && clock >= local.particleStart) {
      const elapsed = clock - local.particleStart
      const unit = H / 10
      ctx.save()
      const width = sampleTrack(local.tracks.bandWidth, clock)
      for (const emitter of local.particles) {
        const count = Math.floor(elapsed * emitter.rate)
        for (let i = Math.max(0, count - Math.floor(emitter.rate * emitter.lifetime) + 1); i <= count; i++) {
          const age = elapsed - i / emitter.rate
          const seed = i * 71.41 + emitter.velocity * 124.8
          // Uniform box emission with deterministic positions when the clock rewinds.
          const random = (v: number) => {
            const n = Math.sin(v) * 43758.5453
            return n - Math.floor(n)
          }
          const x = W / 2 + unit * 25 * (random(seed) - .5)
          const origin = H * (emitter.velocity > 0 ? 1 : 0)
          const travel = age * emitter.velocity + .5 * age * age * emitter.force
          const y = origin - unit * (travel + (random(seed + 13) - .5) * 4.5)
          const side = emitter.velocity > 0 ? 1 : -1
          const distance = (y / H - .5) * side - width * .5
          if (distance <= 0) continue
          const life = age / emitter.lifetime
          const growth = life * (3.659 + life * (-4.551 + life * 1.892))
          const size = emitter.size * unit * growth
          const visibility = Math.min(1, distance * 10)
          ctx.globalAlpha = Math.min(1, life * 5) * visibility * visibility * (3 - 2 * visibility)
          ctx.drawImage(this.cube, x - size / 2, y - size / 2, size, size)
        }
      }
      ctx.restore()
    }
  }

  begin(w: number, h: number) {
    const gl = this.gl
    if (w !== this.width || h !== this.height) {
      gl.activeTexture(gl.TEXTURE5)
      for (const b of this.buffers) {
        gl.bindTexture(gl.TEXTURE_2D, b.texture)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      }
      if (this.noise) {
        const rate = this.data.settings.vignetteplus[8]
        gl.bindTexture(gl.TEXTURE_2D, this.noise.texture)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, Math.max(1, Math.floor(w * rate)),
          Math.max(1, Math.floor(h * rate)), 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      }
      this.width = w
      this.height = h
    }
    this.index = 0
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.buffers[0].frame)
    gl.viewport(0, 0, w, h)
  }

  finish(clock: number, x: number, y: number, effectElapsed = 0) {
    const gl = this.gl, w = this.width, h = this.height
    const { tracks, cuts, settings: s, freeze } = this.data
    const frozen = freeze !== undefined && clock >= freeze
    const t = clock + effectElapsed
    const get = (key: string) => sampleTrack(tracks[this.data.bindings[key] ?? key], clock)
    const draw = () => gl.drawArrays(gl.TRIANGLES, 0, 3)
    const start = (name: string) => {
      const u = this.programs[name]()
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, this.buffers[this.index].texture)
      this.index = this.index === 0 ? 1 : 0
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.buffers[this.index].frame)
      if (u._Time) gl.uniform4f(u._Time, t / 20, t, 2 * t, 3 * t)
      if (u._CosTime) gl.uniform4f(u._CosTime, Math.cos(t / 8), Math.cos(t / 4), Math.cos(t / 2), Math.cos(t))
      return u
    }
    const map = (location: WebGLUniformLocation, unit: number, name: string) => {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(name === 'wire' ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D, this.maps[name])
      gl.uniform1i(location, unit)
    }
    if (this.data.kaleido && get('kaleidoMix') > 0) {
      const u = this.programs.kaleido()
      map(u._Normal, 1, '_Normal')
      map(u._TransMap, 2, '_TransMap')
      gl.uniform4f(u._Time, t / 20, t, 2 * t, 3 * t)
      for (const [key, value] of Object.entries(this.data.kaleido)) {
        if (!u[key]) continue
        if (typeof value === 'number') gl.uniform1f(u[key], value)
        else if (value.length === 3) gl.uniform3fv(u[key], value)
        else gl.uniform4fv(u[key], value)
      }
      gl.uniform1f(u._ColorMixStrength, get('kaleidoMix'))
      gl.enable(gl.BLEND)
      gl.blendFuncSeparate(gl.ONE_MINUS_DST_COLOR, gl.ONE, gl.ZERO, gl.ONE)
      draw()
      gl.disable(gl.BLEND)
    }
    for (const name of this.data.passes) {
      const configured = this.configured.get(name)
      if (configured) {
        this.index = configured(this.buffers, this.index, w, h, clock, t)
        continue
      }
      if (name === 'framegrid' && get('gridGlobalBrightness') > 0) {
        const u = this.programs.framegrid(), a = s.framegrid
        map(u._MainTex, 1, 'FrameBase')
        // FrameBase rotates UVs by 45 degrees. Keep cells square across aspect ratios.
        const tiles = 9.55
        gl.uniform4f(u._MainTex_ST, tiles * w / h, tiles, -tiles * w / h / 2, -tiles / 2)
        gl.uniform1f(u._GridBrightness, a[0])
        gl.uniform1f(u._BloomBrightness, a[1])
        gl.uniform3fv(u._GridColor, a.slice(2, 5))
        gl.uniform3fv(u._BloomColor, a.slice(5, 8))
        gl.uniform2f(u._Center, a[8], a[9])
        gl.uniform4fv(u.hlslcc_mtx4x4unity_MatrixV, [.22 * w / h,0,0,0, 0,.22,0,0, 0,0,1,0, 0,0,-1,1])
        gl.uniform1f(u._Radius, get('gridRadius'))
        gl.uniform1f(u._Thickness, get('gridThickness'))
        gl.uniform1f(u._Smoothness, get('gridSmoothness'))
        gl.uniform1f(u._BaseBrightness, get('gridBaseBrightness'))
        gl.uniform1f(u._GlobalBrightness, get('gridGlobalBrightness') * .34)
        gl.enable(gl.BLEND)
        gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE)
        draw()
        gl.disable(gl.BLEND)
      }
      if (name === 'chapteredge' && get('edgePosY') > -550) {
        const u = this.programs.chapteredge(), a = s.chapteredge
        map(u._MainTex, 1, 'Edge2')
        map(u._BlurTex, 2, 'Edge2_Blured')
        gl.uniform4f(u._Time, t / 20, t, 2*t, 3*t)
        gl.uniform4f(u._MainTex_ST, a[0], a[1], 0, 0)
        gl.uniform1f(u._BodyBrightness, a[2] * .78)
        gl.uniform1f(u._EdgeBrightness, a[3])
        gl.uniform1f(u._Bloom, a[4] * 1.12)
        gl.uniform1f(u._TimeShift, a[5])
        gl.uniform1f(u._Opacity, a[6] * (tracks.edgeAlpha ? get('edgeAlpha') : .78))
        gl.uniform3fv(u._Tint, a.slice(7, 10))
        gl.uniform3fv(u._BloomColor, a.slice(10, 13))
        const unit = Math.max(w / 1150, h / 620)
        gl.viewport((w - 1150 * unit) / 2, h / 2 + (get('edgePosY') - 310) * unit, 1150 * unit, 620 * unit)
        gl.enable(gl.BLEND)
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE)
        draw()
        gl.disable(gl.BLEND)
        gl.viewport(0, 0, w, h)
      }
      if (name === 'radialblur' && clock >= tracks.radialBlurRadius[0][0]) {
        const u = start(name)
        gl.uniform2f(u._Center, .5, .5)
        gl.uniform1f(u._Radius, get('radialBlurRadius'))
        gl.uniform1f(u._Deform, get('radialBlurDeform'))
        gl.uniform1i(u._SampleCount, 8)
        draw()
      }
      if (name === 'lightband' && get('bandWidth') > 0) {
        const u = start(name), a = s[name]
        const angle = a[2] * Math.PI / 180
        gl.uniform2f(u._BandPos, a[0], a[1])
        gl.uniform2f(u._BandNormal, -Math.sin(angle) * w / h, Math.cos(angle))
        gl.uniform1f(u._BandWidth, get('bandWidth'))
        gl.uniform1f(u._BandSmoothness, get('bandSmoothness'))
        gl.uniform1f(u._BandBrightness, a[5])
        draw()
      }
      const opacity = name === 'grid' ? get('gridOpacity') : 0
      if (opacity > 0) {
        const u = this.programs.grid(), a = s.grid
        map(u._MainTex, 1, 'grid')
        gl.uniform4fv(u._MainTex_ST, a.slice(0, 4))
        gl.uniform3fv(u._GridColor, a.slice(4, 7))
        gl.uniform3fv(u._BloomColor, a.slice(7, 10))
        gl.uniform1f(u._GridBrightness, a[10])
        gl.uniform1f(u._BloomBrightness, a[11])
        gl.uniform1f(u._ScaleSpeed, frozen ? 0 : a[12])
        gl.uniform4f(u._Time, t / 20, t, 2 * t, 3 * t)
        // Unity CanvasScaler interpolates log(width ratio) and log(height ratio).
        const size = Math.round(2000 * (w / 1920) ** .2 * (h / 1080) ** .8)
        gl.viewport((w - size) / 2, (h - size) / 2, size, size)
        gl.enable(gl.BLEND)
        gl.blendColor(0, 0, 0, opacity)
        gl.blendFuncSeparate(gl.CONSTANT_ALPHA, gl.ONE, gl.ZERO, gl.ONE)
        draw()
        gl.disable(gl.BLEND)
        gl.viewport(0, 0, w, h)
      }
      if (name === 'rgbshift' && get('shiftRadius') < 10) {
        const u = start('rgbshift'), a = s.rgbshift
        gl.uniform2f(u._Center, a[2], a[3])
        gl.uniform1f(u._Radius, get('shiftRadius'))
        gl.uniform1f(u._Deform, tracks.rgbShiftDeform ? get('rgbShiftDeform') : a[0])
        draw()
      }
      if (name === 'glitch' && get('glitchRange')) {
        const u = start('glitch'), a = s.glitch
        map(u._GlitchTex, 1, 'Glitch4in1')
        gl.uniform1f(u._GlitchRange, get('glitchRange'))
        for (let i = 0; i < 3; i++) {
          gl.uniform2f(u['_Layer'+(i + 1)+'Strength'], a[4 + i * 2], a[5 + i * 2])
          gl.uniform1f(u['_Layer'+(i + 1)+'Speed'], a[10 + i])
        }
        draw()
      }
      if (name === 'glitchdog' && get('glitchMapBrightness') > 0) {
        const u = start('glitchdog'), a = s.glitchdog
        map(u._WireNoiseArray, 1, 'wire')
        map(u._GlitchMap, 2, 'GlitchMap')
        map(u._DisplaceMap, 3, 'DisplaceMap')
        gl.uniform4f(u._WireNoiseArray_TexelSize, 1 / 1024, 1 / 1024, 1024, 1024)
        gl.uniform1f(u._Aspect, w / h)
        gl.uniform1f(u._Scale, get('glitchDogScale'))
        gl.uniform1f(u._NoiseFrameCount, a[0])
        gl.uniform1f(u._NoiseMoveSpeed, frozen ? 0 : a[1])
        gl.uniform1f(u._NoiseEvolveSpeed, frozen ? 0 : a[2])
        gl.uniform2f(u._NoiseScale, a[3], a[4])
        gl.uniform2f(u._NoiseOffset, a[5], a[6])
        gl.uniform1f(u._SeamBlend, a[8])
        gl.uniform1f(u._DisplaceStrength, a[9])
        gl.uniform2f(u._DisplaceMapOffset, a[10], a[11])
        gl.uniform2f(u._DisplaceMapScale, a[12], a[13])
        gl.uniform1f(u._DisplaceSpeed, frozen ? 0 : a[14])
        gl.uniform1f(u._GlitchMapBrightness, get('glitchMapBrightness'))
        gl.uniform1f(u._GlitchMapContrast, get('glitchMapContrast'))
        gl.uniform2f(u._GlitchMapOffset, a[17], a[18])
        gl.uniform2f(u._GlitchMapScale, a[19], a[20])
        gl.uniform1f(u._CenterMaskRadius, a[21])
        gl.uniform1f(u._CenterMaskSmoothness, a[22])
        gl.uniform1f(u._EdgeMaskRadius, a[23])
        gl.uniform1f(u._EdgeMaskSmoothness, a[24])
        gl.uniform3f(u._CenterColor, a[25], a[26], a[27])
        gl.uniform3f(u._EdgeColor, a[29], a[30], a[31])
        gl.uniform1f(u._ColorBlend, a[33])
        draw()
      }
      if (name === 'lensdistortion' && get('convergence')) {
        const u = start('lensdistortion'), a = s.lensdistortion
        gl.uniform2f(u._Center, a[0], a[1])
        gl.uniform1f(u._Size, a[2] * .01)
        gl.uniform1f(u._Convergence, get('convergence') * .01)
        gl.uniform1f(u._Aspect, a[4] ? w / h : a[5])
        gl.uniform1f(u._EdgeSmoothness, tracks.edgeSmoothness ? get('edgeSmoothness') : a[6])
        draw()
      }
      if (name === 'bloom' && get('bloomBrightness') > 0) {
        const u = start('bloom')
        gl.generateMipmap(gl.TEXTURE_2D)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_NEAREST)
        gl.uniform4fv(u._BloomColor, s.bloom.slice(5, 9))
        gl.uniform1f(u.phiBrightness, get('bloomBrightness') * (tracks.bloomRadius ? 2.3 : 1))
        gl.uniform1f(u.phiThreshold, tracks.threshold ? get('threshold') : .308)
        gl.uniform1f(u.phiLod, tracks.bloomRadius ? 3.25 + get('bloomRadius') : 4)
        gl.uniform1f(u._Intensity, tracks.intensity ? get('intensity') : s.bloom[4])
        draw()
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      }
      const strength = name === 'dimensionslash' ? cuts.map((_, i) => get('slash'+(i + 1)+'Strength') * .01) : []
      if (strength.some(Boolean)) {
        const u = start('dimensionslash'), a = s.dimensionslash
        const pos=[], normal=[], offset=[], power=[]
        for (const [i, list] of cuts.entries()) {
          let c = list[0]
          for (const entry of list) if (entry.time <= clock) c = entry
          const angle = c.lineDir * Math.PI / 180, dir = angle + c.slashDir * Math.PI / 180
          pos.push(c.pos.x, c.pos.y, 0, 0)
          normal.push(Math.sin(angle) * w / h, Math.cos(angle), 0, 0)
          offset.push(Math.cos(dir)*strength[i] * h / w, -Math.sin(dir) * strength[i], 0, 0)
          power.push(strength[i], 0, 0, 0)
        }
        gl.uniform1i(u._SlashCount, cuts.length)
        gl.uniform4fv(u._SlashPosition, pos)
        gl.uniform4fv(u._SlashNormal, normal)
        gl.uniform4fv(u._SlashOffset, offset)
        gl.uniform4fv(u._SlashStrength, power)
        gl.uniform4fv(u._SlashLightColor, a.slice(-6, -2))
        gl.uniform1f(u._SlashLightStrength, a[a.length - 2])
        gl.uniform1f(u._SlashLightFalloff, a[a.length - 1])
        draw()
      }
      if (name === 'exposure_saturate_contrast') {
        const u = start(name)
        gl.uniform1f(u._Brightness, get('exposure'))
        gl.uniform1f(u._Saturation, get('saturate'))
        gl.uniform1f(u._Contrast, get('contrast'))
        gl.uniform3fv(u._AverageColor, s[name].slice(3, 6))
        draw()
      }
      if (name === 'vignetteplus' && (get('vignetteDarkness') || this.noise)) {
        if (this.noise) {
          const n = this.programs.noise(), rate = s.vignetteplus[8]
          gl.bindFramebuffer(gl.FRAMEBUFFER, this.noise.frame)
          gl.viewport(0, 0, Math.max(1, Math.floor(w * rate)), Math.max(1, Math.floor(h * rate)))
          gl.uniform4f(n._SinTime, Math.sin(t / 8), Math.sin(t / 4), Math.sin(t / 2), Math.sin(t))
          gl.uniform1f(n._NoiseBrightness, get('vignetteNoiseBrightness'))
          gl.uniform1f(n._NoiseSaturation, tracks.vignetteNoiseSaturation ? get('vignetteNoiseSaturation') : s.vignetteplus[6])
          draw()
          gl.viewport(0, 0, w, h)
        }
        const u = start('vignetteplus'), a = s.vignetteplus
        gl.uniform2f(u._Center, a[0], a[1])
        if (this.noise) {
          gl.activeTexture(gl.TEXTURE1)
          gl.bindTexture(gl.TEXTURE_2D, this.noise.texture)
          gl.uniform1i(u._NoiseCol, 1)
          gl.uniform1f(u._NoiseBrightness, get('vignetteNoiseBrightness'))
        }
        if (tracks.vignetteLineOpacity) gl.uniform1f(u._LineOpacity, get('vignetteLineOpacity'))
        gl.uniform1f(u._Smooth, tracks.vignetteSmoothness ? get('vignetteSmoothness') : a[2])
        gl.uniform1f(u._Darkness, get('vignetteDarkness'))
        gl.uniform1f(u._Radius, get('vignetteRadius'))
        draw()
      }
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.buffers[this.index].frame)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null)
    gl.blitFramebuffer(0, 0, w, h, x, y, x + w, y + h, gl.COLOR_BUFFER_BIT, gl.NEAREST)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.bindVertexArray(null)
    gl.activeTexture(gl.TEXTURE0)
    gl.viewport(x, y, w, h)
  }
}

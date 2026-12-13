import { sampleTrack, type LocalEffects, type PassSpec, type TextureSpec, type Scalar } from '../core/effectPack.ts'

type GL = WebGL2RenderingContext
type Frame = { texture: WebGLTexture, frame: WebGLFramebuffer | null }

export function loadMap(gl: GL, spec: TextureSpec, base64: string) {
  const { width, height, channels } = spec
  const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE)
  if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= limit)
    || ![1,3,4].includes(channels)) throw Error('Invalid texture dimensions')
  const raw = atob(base64)
  if (raw.length !== width * height * channels) throw Error('Texture size mismatch')
  const pixels = new Uint8Array(raw.length)
  for (let i = 0; i < pixels.length; i++) pixels[i] = raw.charCodeAt(i)
  const texture = gl.createTexture()!
  gl.bindTexture(gl.TEXTURE_2D, texture)
  const filter = spec.filter === 'nearest' ? gl.NEAREST : gl.LINEAR
  for (const key of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
    gl.texParameteri(gl.TEXTURE_2D, key, filter)
  for (const key of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
    gl.texParameteri(gl.TEXTURE_2D, key, spec.wrap === 'repeat' ? gl.REPEAT : gl.CLAMP_TO_EDGE)
  const format = channels === 1 ? gl.RED : channels === 3 ? gl.RGB : gl.RGBA
  const alignment = gl.getParameter(gl.UNPACK_ALIGNMENT)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  gl.texImage2D(gl.TEXTURE_2D, 0, channels === 1 ? gl.R8 : format, width, height, 0, format, gl.UNSIGNED_BYTE, pixels)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, alignment)
  return texture
}

// Resolve bindings once, without evaluating any JavaScript from the pack.
export function configure(gl: GL, data: LocalEffects, spec: PassSpec,
  use: () => Record<string, WebGLUniformLocation>, maps: Map<string, WebGLTexture>) {
  const locations = use()
  const program = gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram
  let time = 0, clock = 0, width = 1, height = 1
  const builtins = new Map<string, () => number>([
    ['$time', () => time], ['$clock', () => clock], ['$width', () => width],
    ['$height', () => height], ['$aspect', () => width / height],
  ])
  function scalar(value: Scalar): () => number {
    if (typeof value === 'number' && Number.isFinite(value)) return () => value
    const {source, scale = 1, bias = 0} = typeof value === 'string' ? {source: value} : value as Exclude<Scalar, number | string>
    const keys = data.tracks[data.bindings[source] ?? source]
    const read = builtins.get(source) ?? (Array.isArray(keys) ? () => sampleTrack(keys, clock) : null)
    if (!read || !Number.isFinite(scale) || !Number.isFinite(bias)) throw Error('Invalid source: ' + source)
    return () => read() * scale + bias
  }
  const enabled = scalar(spec.enabled ?? 1)
  const viewport = spec.viewport?.map(scalar)
  const blend = spec.blend ?? 'replace'
  if ((viewport && viewport.length !== 4) || !['replace','alpha','add','screen'].includes(blend)
    || !Number.isFinite(spec.from ?? 0) || !Number.isFinite(spec.until ?? 0)) throw Error('Invalid pass state')
  const setters: (() => void)[] = []
  const samplers: { location: WebGLUniformLocation, texture?: WebGLTexture }[] = []
  for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
    const info = gl.getActiveUniform(program, i)!
    const key = info.name.replace(/\[0\]$/, '')
    const location = locations[key]
    if (info.type === gl.SAMPLER_2D) {
      const name = spec.samplers?.[key] ?? (key === '_MainTex' ? '$scene' : undefined)
      const texture = name && name !== '$scene' ? maps.get(name) : undefined
      if (info.size !== 1 || (!texture && name !== '$scene')) throw Error('Missing sampler: ' + key)
      samplers.push({location, texture})
      continue
    }
    const value = spec.uniforms?.[key]
    if (value === undefined) {
      if (key === '_Time' && info.type === gl.FLOAT_VEC4) setters.push(() => gl.uniform4f(location, time/20, time, time*2, time*3))
      continue
    }
    const reads = (Array.isArray(value) ? value : [value]).map(scalar)
    const floats: number[] = [gl.FLOAT, gl.FLOAT_VEC2, gl.FLOAT_VEC3, gl.FLOAT_VEC4]
    const ints: number[] = [gl.INT, gl.INT_VEC2, gl.INT_VEC3, gl.INT_VEC4]
    const n = info.type === gl.FLOAT_MAT4 ? 16 : info.type === gl.BOOL ? 1
      : 1 + Math.max(floats.indexOf(info.type), ints.indexOf(info.type))
    if (!n || reads.length !== n * info.size) throw Error('Invalid uniform: ' + key)
    const integer = ints.includes(info.type) || info.type === gl.BOOL
    const values = integer ? new Int32Array(reads.length) : new Float32Array(reads.length)
    setters.push(() => {
      for (let j = 0; j < reads.length; j++) values[j] = reads[j]()
      if (values instanceof Int32Array) {
        const fn = [gl.uniform1iv,gl.uniform2iv,gl.uniform3iv,gl.uniform4iv][n-1]
        fn.call(gl, location, values)
      } else if (n === 16) gl.uniformMatrix4fv(location, false, values)
      else {
        const fn = [gl.uniform1fv,gl.uniform2fv,gl.uniform3fv,gl.uniform4fv][n-1]
        fn.call(gl, location, values)
      }
    })
  }
  if (samplers.length > gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS)) throw Error('Too many textures')
  return (buffers: Frame[], index: number, w: number, h: number, seconds: number, animation: number) => {
    clock = seconds
    time = animation
    width = w
    height = h
    if (clock < (spec.from ?? -Infinity) || clock >= (spec.until ?? Infinity) || !enabled()) return index
    const next = 1 - index
    use()
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, buffers[next].frame)
    if (blend !== 'replace' || viewport) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, buffers[index].frame)
      gl.blitFramebuffer(0,0,w,h,0,0,w,h,gl.COLOR_BUFFER_BIT,gl.NEAREST)
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffers[next].frame)
    if (viewport) gl.viewport(viewport[0]() * w, viewport[1]() * h,
      Math.max(0, viewport[2]() * w), Math.max(0, viewport[3]() * h))
    samplers.forEach(({ location, texture }, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, texture ?? buffers[index].texture)
      gl.uniform1i(location, unit)
    })
    for (const set of setters) set()
    if (blend !== 'replace') {
      gl.enable(gl.BLEND)
      gl.blendFuncSeparate(blend === 'screen' ? gl.ONE_MINUS_DST_COLOR : gl.SRC_ALPHA,
        blend === 'alpha' ? gl.ONE_MINUS_SRC_ALPHA : gl.ONE, gl.ZERO, gl.ONE)
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.disable(gl.BLEND)
    gl.viewport(0,0,w,h)
    gl.activeTexture(gl.TEXTURE0)
    return next
  }
}

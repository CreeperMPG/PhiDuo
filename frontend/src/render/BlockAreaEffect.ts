import type { BlockAreaPose } from '../core/blockArea.ts'

const MASK_DIVISOR = 8
const TOUCH_ANIMATION_MS = 100
// Sprite: 44 pixels at 100 pixels per unit, animated to scale 11.5 in a camera with orthographic size 5.
const TOUCH_DIAMETER_RATIO = (44 / 100 * 11.5) / (2 * 5)

interface TouchPosition { id?: number; x: number; y: number }
interface TouchEffect extends TouchPosition {
  started: number
  released: number | null
  releaseScale: number
}


export const VERTEX = `
attribute vec2 position;
varying vec2 uv;
void main() {
  gl_Position = vec4(position, 0., 1.);
  uv = vec2(position.x + 1., 1. - position.y) * .5;
}
`

const FRAGMENT = `
precision highp float;
varying vec2 uv;
uniform sampler2D activeMask, previewMask, scene, noise, displacement, sparks, hover, contour;
uniform vec2 size, maskSize, maskResolution, geometryResolution;
uniform float padding;
uniform float clock, touchCount;
uniform bool hasActive, hasPreview;
uniform int contourPass;
uniform vec4 touches[10];

vec2 pixelCenter(vec2 coordinate, vec2 resolution) {
  return (floor(coordinate * resolution) + .5) / resolution;
}

vec2 flipY(vec2 point) { return vec2(point.x, 1. - point.y); }

vec2 displacementVector(vec2 coordinate, float speed, float perpendicularSpeed, float pixelStep) {
  vec2 direction = vec2(.70710678);
  vec2 perpendicular = vec2(-direction.y, direction.x);
  float travel = clock * speed / 20.;
  vec2 aUV = coordinate + direction * travel;
  vec2 bUV = coordinate + perpendicular * travel * perpendicularSpeed;
  if (pixelStep > 0.) {
    aUV = pixelCenter(aUV, size / pixelStep);
    bUV = pixelCenter(bUV, size / pixelStep);
  }
  float a = texture2D(displacement, flipY(aUV)).r - .5;
  float b = texture2D(displacement, flipY(bUV)).r - .5;
  return direction * a + perpendicular * b;
}

float activeAt(vec2 p) {
  vec4 mask = texture2D(activeMask, p);
  float subtract = step(.09, mask.g) * (1. - step(.12, mask.g));
  return abs(mask.a - subtract);
}

float hashCell(vec2 cell) {
  vec2 p = fract(cell * .1031);
  p += dot(p.xyx, p.yxx + 33.33);
  return fract(p.x * (p.x + p.y));
}

vec3 overlayColor(vec3 base, vec3 tint) {
  return mix(2. * base * tint, 1. - 2. * (1. - base) * (1. - tint), step(.5, base));
}

vec3 shiftSceneHue(vec3 rgb, vec3 change) {
  vec4 k = vec4(0., -1. / 3., 2. / 3., -1.);
  vec4 p = mix(vec4(rgb.bg, k.wz), vec4(rgb.gb, k.xy), step(rgb.b, rgb.g));
  vec4 q = mix(vec4(p.xyw, rgb.r), vec4(rgb.r, p.yzx), step(p.x, rgb.r));
  float chroma = q.x - min(q.w, q.y);
  vec3 hsv = vec3(abs(q.z + (q.w - q.y) / (6. * chroma + .000001)), chroma / (q.x + .000001), q.x);
  hsv += change;
  vec3 hue = clamp(abs(fract(hsv.x + vec3(0., 2. / 3., 1. / 3.)) * 6. - 3.) - 1., 0., 1.);
  return hsv.z * mix(vec3(1.), hue, hsv.y);
}

vec3 renderTouchNoise(vec2 screenUV, float hoverMask) {
  float directionTime = clock * 60.;
  float frame = floor(directionTime);
  vec2 start = vec2(hashCell(vec2(frame, 3.7)), hashCell(vec2(frame, 9.1)));
  vec2 end = vec2(hashCell(vec2(frame + 1., 3.7)), hashCell(vec2(frame + 1., 9.1)));
  vec2 direction = mix(start, end, smoothstep(0., 1., fract(directionTime))) * 2. - 1.;
  vec2 noiseUV = flipY(screenUV) * vec2(1.5, 1.46) + direction * .03;
  vec2 grain = texture2D(noise, flipY(noiseUV)).rg * 2. - 1.;
  vec2 field = flipY(screenUV) * size / (size.y * .11) + grain;
  float time = clock * 9.3;
  vec2 cell = floor(field) + floor(time);
  vec2 a = vec2(hashCell(cell), hashCell(cell.yx + 17.17));
  vec2 b = vec2(hashCell(cell.yx + 1.), hashCell(cell + 18.17));
  vec2 center = mix(a, b, smoothstep(0., 1., fract(time)));
  float distanceField = smoothstep(.34, .97, length(fract(field) - center));
  vec3 tint = min(vec3(2., 1., 1.) * distanceField, 1.);
  float envelope = smoothstep(-.52, 1.48, hoverMask);
  vec3 glow = vec3(smoothstep(0., 1., hoverMask), 0., 0.);
  vec3 flecks = tint * envelope;
  vec3 overlay = mix(2. * glow * flecks, 1. - 2. * (1. - glow) * (1. - flecks), step(.5, flecks));
  return clamp(overlay, 0., 1.) + .5 * glow;
}

float sampleHover(vec2 pixel) {
  float coverage = 0.;
  for (int i = 0; i < 10; i++) {
    if (float(i) >= touchCount) break;
    if (touches[i].z < 1.) continue;
    vec2 local = (pixel - touches[i].xy) / touches[i].z + .5;
    if (min(local.x, local.y) >= 0. && max(local.x, local.y) <= 1.) {
      vec2 sprite = texture2D(hover, local).ra;
      coverage = floor((sprite.x * sprite.y + coverage * (1. - sprite.y)) * 255. + .5) / 255.;
    }
  }
  return coverage;
}

void main() {
  if (contourPass == 1) {
    vec2 maskUV = vec2(uv.x, 1. - uv.y);
    vec2 screenUV = (maskUV * maskSize - vec2(padding)) / geometryResolution;
    vec2 shift = displacementVector(flipY(screenUV) * vec2(2.13, 1.02), 2.59, 1., 0.) * vec2(1., -1.) * .1 * geometryResolution / maskSize;
    // Extend the visible mask at the viewport edges. Distortion must not
    // sample a different solid/subtract combination beyond the viewport.
    vec2 firstPixel = (vec2(padding) + .5) / maskSize;
    vec2 lastPixel = (vec2(padding) + geometryResolution - .5) / maskSize;
    gl_FragColor = vec4(activeAt(clamp(maskUV + shift, firstPixel, lastPixel)));
    return;
  }

  if (contourPass == 2) {
    vec2 coord = flipY(uv);
    float active = texture2D(contour, coord).a;
    vec3 rings = vec3(0.);
    if (active < .5) {
      vec2 delta = 1. / maskSize;
      for (int y = -1; y <= 1; y++) {
        for (int x = -1; x <= 1; x++) {
          if (x == 0 && y == 0) continue;
          vec2 offset = vec2(float(x), float(y)) * delta;
          rings.r = max(rings.r, texture2D(contour, coord + offset).a);
          rings.g = max(rings.g, texture2D(contour, coord + offset * 2.).a);
          rings.b = max(rings.b, texture2D(contour, coord + offset * 3.).a);
        }
      }
    }
    gl_FragColor = vec4(rings, active);
    return;
  }

  float hoverMask = 0.;
  if (touchCount > 0. && sampleHover(pixelCenter(uv, maskResolution) * size) > .0001) {
    vec2 displaced = uv + displacementVector(flipY(uv) * vec2(.55, .3), 2.9, 1., 8.) * vec2(1., -1.) * .08;
    hoverMask = sampleHover(pixelCenter(displaced, maskResolution) * size);
  }
  vec2 p = (uv * geometryResolution + vec2(padding)) / maskSize;
  vec2 contourUV = pixelCenter(p, maskSize);
  vec4 shape = hasActive ? texture2D(activeMask, contourUV) : vec4(0.);
  float active = shape.a;
  vec4 readyMask = hasPreview ? texture2D(previewMask, p) : vec4(0.);
  float disabled = abs(readyMask.b - step(.09, readyMask.r) * (1. - step(.12, readyMask.r)));
  float ready = disabled * abs(readyMask.a - step(.09, readyMask.g) * (1. - step(.12, readyMask.g)));
  float edge = shape.r * .8;
  float halo = max(0., max(shape.g * .10, shape.b * .055) - shape.r);
  if (max(max(max(max(active, ready), edge), halo), max(hoverMask, disabled)) < .0001) discard;

  vec3 activeColor = edge * vec3(1., .33, .33) + halo * vec3(1., .179, .179);
  vec2 sceneUV = uv;
  if (active > 0. || (touchCount > 0. && max(edge, halo) > 0.)) {
    vec2 nativeUV = flipY(uv);
    vec2 motion = displacementVector(nativeUV * vec2(.8, .3), 1.5, 1., 6.);
    sceneUV = flipY(pixelCenter(nativeUV, size / 6.) + motion * .15);
    if (active > 0.) {
      float spark = texture2D(sparks, flipY(nativeUV * vec2(3., 1.2) + motion * 2.39)).r;
      vec3 sceneColor = texture2D(scene, sceneUV).rgb;
      float average = .5 + dot(motion, vec2(0., .70710678));
      vec3 sparkTint = vec3(1., .28490567, .28490567) * spark * average * 5.69;
      vec3 fill = vec3(.7132075, .23549296, .23549296) - average * .411;
      vec3 shiftedScene = shiftSceneHue(sceneColor, sparkTint * .2);
      vec3 color = mix(fill, clamp(overlayColor(shiftedScene, sparkTint), 0., 1.), .667);
      activeColor += color * active;
    }
  }
  float alpha = clamp(active * .667 + edge + halo, 0., 1.);

  if (touchCount > 0. && max(max(active, edge), halo) > 0.) {
    float touchDistance = 1.;
    vec2 scenePixel = sceneUV * size;
    for (int i = 0; i < 10; i++) {
      if (float(i) >= touchCount) break;
      if (touches[i].w < .5) continue;
      vec2 delta = (scenePixel - touches[i].xy) / size.y;
      // Outside the blend radius this touch can neither lower the minimum
      // nor contribute to the smooth blend. Keep the original touch order.
      if (max(abs(delta.x), abs(delta.y)) > touchDistance + .47001) continue;
      float distance = length(delta);
      float blend = max(.47 - abs(distance - touchDistance), 0.) / .47;
      touchDistance = min(distance, touchDistance) - .25 * .47 * blend * blend;
    }
    float falloff = pow(smoothstep(0., 1., 1. - touchDistance / .5), .41);
    activeColor *= 1. + (1.63 + .37 * sin(clock * 43.)) * falloff;
  }

  vec3 readyColor = vec3(ready * .12 * (1. + .5 * sin(clock * 37.9)));
  vec3 disabledColor = vec3(0.);
  if (disabled > 0.) {
    vec2 nativeUV = flipY(uv);
    vec2 motion = displacementVector(nativeUV * vec2(.5, .2), .3, 1., 0.);
    float average = .5 + dot(motion, vec2(0., .70710678));
    float spark = texture2D(sparks, flipY(nativeUV * vec2(3., 1.2) + motion * 2.29)).r;
    disabledColor = disabled * (vec3(.497, .138, .138) * .4
      + spark * vec3(.31132, .07755, .07755) * average * 3.5);
  }
  vec4 result = vec4(activeColor + readyColor + disabledColor, alpha);
  if (hoverMask > .0001) {
    result.rgb += renderTouchNoise(uv, hoverMask);
    result.a = max(result.a, smoothstep(0., 1., hoverMask) * .12);
  }
  gl_FragColor = result;
}

`

export function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader
  gl.deleteShader(shader)
  return null
}

const MASK_VERTEX = `
attribute vec2 position;
void main() { gl_Position = vec4(position, 0., 1.); }
`

const MASK_FRAGMENT = `
precision mediump float;
uniform float maskValue;
void main() { gl_FragColor = vec4(maskValue); }
`

const ASSETS = ['FD_Noise_00000', 'BlockNoise1', 'PointNoise', 'TouchHover'] as const
const SAMPLERS = ['activeMask', 'previewMask', 'scene', 'noise', 'displacement', 'sparks', 'hover', 'contour'] as const

export class BlockAreaEffect {
  static create(gl: WebGLRenderingContext): BlockAreaEffect | null {
    const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX)
    const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT)
    const program = gl.createProgram()
    if (!vertex || !fragment || !program) return null
    gl.attachShader(program, vertex)
    gl.attachShader(program, fragment)
    gl.linkProgram(program)
    gl.deleteShader(vertex)
    gl.deleteShader(fragment)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null
    return new BlockAreaEffect(gl, program)
  }

  private readonly maskProgram: WebGLProgram
  private readonly maskPosition: number
  private readonly maskValue: WebGLUniformLocation | null
  private readonly maskBuffer: WebGLBuffer
  private readonly maskTarget: WebGLFramebuffer
  private readonly rings: WebGLTexture
  private ringsWidth = 0
  private ringsHeight = 0
  private contourKey = ''
  private readonly contourTarget: WebGLFramebuffer
  private readonly maxTextureSize: number
  private readonly maskKeys = ['', '']
  private readonly textureSizes: Array<[number, number]> = SAMPLERS.map(() => [1, 1])
  private readonly backdrop = document.createElement('canvas').getContext('2d')!
  private readonly gl: WebGLRenderingContext
  private readonly program: WebGLProgram
  private readonly vertices: WebGLBuffer
  private readonly position: number
  private readonly textures: WebGLTexture[]
  private readonly uniforms: Record<string, WebGLUniformLocation | null>
  private readonly touches = new Float32Array(40)
  private readonly touchEffects = new Map<number, TouchEffect>()

  private constructor(gl: WebGLRenderingContext, program: WebGLProgram) {
    this.gl = gl
    this.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE)
    const maskVertex = compile(gl, gl.VERTEX_SHADER, MASK_VERTEX)!
    const maskFragment = compile(gl, gl.FRAGMENT_SHADER, MASK_FRAGMENT)!
    this.maskProgram = gl.createProgram()!
    gl.attachShader(this.maskProgram, maskVertex)
    gl.attachShader(this.maskProgram, maskFragment)
    gl.linkProgram(this.maskProgram)
    gl.deleteShader(maskVertex)
    gl.deleteShader(maskFragment)
    this.maskPosition = gl.getAttribLocation(this.maskProgram, 'position')
    this.maskValue = gl.getUniformLocation(this.maskProgram, 'maskValue')
    this.maskBuffer = gl.createBuffer()!
    this.maskTarget = gl.createFramebuffer()!
    this.contourTarget = gl.createFramebuffer()!
    this.rings = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, this.rings)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    this.program = program
    this.vertices = gl.createBuffer()!
    gl.useProgram(program)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertices)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    this.position = gl.getAttribLocation(program, 'position')
    this.uniforms = Object.fromEntries(
      ['size', 'maskSize', 'maskResolution', 'geometryResolution', 'contourPass', 'padding', 'clock', 'touchCount', 'touches[0]', 'hasActive', 'hasPreview']
        .map(name => [name, gl.getUniformLocation(program, name)]),
    )
    this.textures = SAMPLERS.map((name, unit) => {
      const texture = gl.createTexture()!
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.uniform1i(gl.getUniformLocation(program, name), unit)
      const filter = unit === 6 ? gl.LINEAR : gl.NEAREST
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter)
      const wrap = unit === 5 ? gl.REPEAT : unit === 3 || unit === 4 ? gl.MIRRORED_REPEAT : gl.CLAMP_TO_EDGE
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap)
      const placeholder = unit === 3 || unit === 4 ? [128, 128, 128, 255] : [0, 0, 0, 0]
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(placeholder))
      return texture
    })
    ASSETS.forEach((name, index) => {
      const image = new Image()
      image.onload = () => {
        this.upload(index + 3, image)
        if (index === 1) this.contourKey = ''
      }
      image.src = `${import.meta.env.BASE_URL}assets/block-area/${name}.png`
    })
  }

  draw(
    ctx: CanvasRenderingContext2D,
    W: number,
    H: number,
    areas: readonly BlockAreaPose[],
    clock: number,
    touches: readonly TouchPosition[],
    offsetX: number,
    offsetY: number,
    beginEffect: () => void,
    now = clock * 1000,
  ): boolean {
    const gl = this.gl
    if (gl.isContextLost()) return false
    const width = W
    const height = H
    const maskX = Math.max(1, Math.floor(width / MASK_DIVISOR))
    const maskY = Math.max(1, Math.floor(height / MASK_DIVISOR))
    const geometryWidth = maskX * 2
    const geometryHeight = maskY * 2
    const padding = Math.ceil(Math.max(geometryWidth, geometryHeight) * .075) + 4
    const maskWidth = geometryWidth + padding * 2
    const maskHeight = geometryHeight + padding * 2
    if (Math.max(maskWidth, maskHeight) > this.maxTextureSize) return false
    const count = this.updateTouches(touches, now, height)
    const overlays = areas
    const bounds = this.bounds(overlays, width, height, count)
    if (!bounds) return false
    const [x, y, w, h] = bounds
    gl.useProgram(this.program)
    for (let i = 0; i < 2; i++) {
      const active = i === 0
      const phase = overlays.filter(area => area.active === active)
      gl.uniform1i(this.uniforms[active ? 'hasActive' : 'hasPreview'], Number(phase.length > 0))
      if (!phase.length) continue
      const key = [W, H, ...phase
        .map(area => [area.x, area.y, area.width, area.height, area.angle, Number(area.subtract), Number(area.ready)].join(','))].join(';')
      if (key === this.maskKeys[i]) continue
      this.maskKeys[i] = key
      this.renderMask(i, active ? phase : phase.filter(area => area.ready), maskWidth, maskHeight, padding, geometryWidth / W, geometryHeight / H)
      if (!active) this.renderMask(i, phase, maskWidth, maskHeight, padding, geometryWidth / W, geometryHeight / H, true)
      gl.useProgram(this.program)
    }

    const hasActive = overlays.some(area => area.active)
    if (hasActive) {
      const sceneWidth = Math.max(1, Math.floor(width / 6))
      const sceneHeight = Math.max(1, Math.floor(height / 6))
      if (this.backdrop.canvas.width !== sceneWidth) this.backdrop.canvas.width = sceneWidth
      if (this.backdrop.canvas.height !== sceneHeight) this.backdrop.canvas.height = sceneHeight
      this.backdrop.drawImage(ctx.canvas, 0, 0, sceneWidth, sceneHeight)
      this.upload(2, this.backdrop.canvas)
    }

    gl.uniform2f(this.uniforms.size, width, height)
    gl.uniform2f(this.uniforms.maskSize, maskWidth, maskHeight)
    gl.uniform2f(this.uniforms.maskResolution, maskX, maskY)
    gl.uniform2f(this.uniforms.geometryResolution, geometryWidth, geometryHeight)
    gl.uniform1f(this.uniforms.padding, padding)
    gl.uniform1f(this.uniforms.clock, clock)
    gl.uniform1f(this.uniforms.touchCount, count)
    gl.uniform4fv(this.uniforms['touches[0]'], this.touches)
    beginEffect()
    gl.useProgram(this.program)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertices)
    gl.enableVertexAttribArray(this.position)
    gl.vertexAttribPointer(this.position, 2, gl.FLOAT, false, 0, 0)
    for (let i = 0; i < this.textures.length; i++) {
      gl.activeTexture(gl.TEXTURE0 + i)
      gl.bindTexture(gl.TEXTURE_2D, this.textures[i])
    }
    if (hasActive) {
      const key = this.maskKeys[0] + ':' + clock
      if (key !== this.contourKey) {
        this.contourKey = key
        this.renderContour(maskWidth, maskHeight)
      }
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, this.rings)
    }
    const bottom = gl.drawingBufferHeight - offsetY - height
    gl.viewport(offsetX, bottom, width, height)
    gl.enable(gl.SCISSOR_TEST)
    gl.scissor(offsetX + x, bottom + height - y - h, w, h)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    return true
  }

  private renderContour(width: number, height: number): void {
    const gl = this.gl
    const unit = 7
    const texture = this.textures[unit]
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    const [oldWidth, oldHeight] = this.textureSizes[unit]
    if (oldWidth !== width || oldHeight !== height) {
      this.textureSizes[unit] = [width, height]
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.contourTarget)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
    // The contour program shares the scene samplers. Bind a different texture
    // while writing the contour to avoid sampling from the attached target.
    gl.bindTexture(gl.TEXTURE_2D, this.textures[0])
    gl.viewport(0, 0, width, height)
    gl.disable(gl.SCISSOR_TEST)
    gl.disable(gl.BLEND)
    gl.uniform1i(this.uniforms.contourPass, 1)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.rings)
    if (width !== this.ringsWidth || height !== this.ringsHeight) {
      this.ringsWidth = width
      this.ringsHeight = height
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    }
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.rings, 0)
    gl.bindTexture(gl.TEXTURE_2D, this.textures[0])
    gl.uniform1i(this.uniforms.contourPass, 2)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.uniform1i(this.uniforms.contourPass, 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }

  private renderMask(unit: number, areas: readonly BlockAreaPose[], width: number, height: number, padding: number, sx: number, sy: number, disabled = false): void {
    const gl = this.gl
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, this.textures[unit])
    const previous = this.textureSizes[unit]
    if (previous[0] !== width || previous[1] !== height) {
      this.textureSizes[unit] = [width, height]
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.maskTarget)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.textures[unit], 0)
    gl.disable(gl.SCISSOR_TEST)
    gl.viewport(0, 0, width, height)
    gl.clearColor(0, 0, 0, 0)
    if (!disabled) gl.clear(gl.COLOR_BUFFER_BIT)
    gl.useProgram(this.maskProgram)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.maskBuffer)
    gl.enableVertexAttribArray(this.maskPosition)
    gl.vertexAttribPointer(this.maskPosition, 2, gl.FLOAT, false, 0, 0)

    const solid: number[] = []
    const subtract: number[] = []
    for (const area of areas) {
      const corners = blockCorners(area)
      const buffer = area.subtract ? subtract : solid
      for (const corner of [0, 1, 2, 0, 2, 3]) {
        buffer.push(2 * (corners[corner * 2] * sx + padding) / width - 1, 2 * (corners[corner * 2 + 1] * sy + padding) / height - 1)
      }
    }
    gl.disable(gl.BLEND)
    if (solid.length) {
      gl.colorMask(false, false, disabled, !disabled)
      gl.uniform1f(this.maskValue, 1)
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(solid), gl.STREAM_DRAW)
      gl.drawArrays(gl.TRIANGLES, 0, solid.length / 2)
    }
    if (subtract.length) {
      gl.enable(gl.BLEND)
      gl.colorMask(disabled, !disabled, false, false)
      gl.uniform1f(this.maskValue, 0.1)
      gl.blendFunc(gl.ONE, gl.ONE)
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(subtract), gl.STREAM_DRAW)
      gl.drawArrays(gl.TRIANGLES, 0, subtract.length / 2)
    }
    gl.colorMask(true, true, true, true)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }

  private updateTouches(touches: readonly TouchPosition[], now: number, height: number): number {
    const present = new Set<number>()
    touches.forEach((touch, index) => {
      const id = touch.id ?? index
      present.add(id)
      const existing = this.touchEffects.get(id)
      if (existing && existing.released === null) {
        existing.x = touch.x
        existing.y = touch.y
      } else {
        this.touchEffects.set(id, { ...touch, started: now, released: null, releaseScale: 0 })
      }
    })

    let count = 0
    for (const [id, touch] of this.touchEffects) {
      const age = Math.max(0, now - touch.started)
      const grow = Math.min(1, age / TOUCH_ANIMATION_MS)
      if (!present.has(id) && touch.released === null) {
        touch.released = now
        touch.releaseScale = grow
      }
      const shrink = touch.released === null ? 1 : 1 - (now - touch.released) / TOUCH_ANIMATION_MS
      if (shrink <= 0) {
        this.touchEffects.delete(id)
        continue
      }
      if (count >= 10) continue
      const scale = touch.released === null ? grow : touch.releaseScale * shrink
      this.touches[count * 4] = touch.x
      this.touches[count * 4 + 1] = touch.y
      this.touches[count * 4 + 2] = height * TOUCH_DIAMETER_RATIO * scale
      this.touches[count * 4 + 3] = Number(touch.released === null)
      count++
    }
    return count
  }

  private bounds(
    areas: readonly BlockAreaPose[], width: number, height: number, touchCount: number,
  ): [number, number, number, number] | null {
    let left = width
    let top = height
    let right = 0
    let bottom = 0
    for (const area of areas) {
      const cos = Math.abs(Math.cos(area.angle))
      const sin = Math.abs(Math.sin(area.angle))
      const dx = (area.width * cos + area.height * sin) / 2
      const dy = (area.width * sin + area.height * cos) / 2
      left = Math.min(left, (area.x - dx))
      top = Math.min(top, (area.y - dy))
      right = Math.max(right, (area.x + dx))
      bottom = Math.max(bottom, (area.y + dy))
    }
    for (let i = 0; i < touchCount; i++) {
      const x = this.touches[i * 4]
      const y = this.touches[i * 4 + 1]
      const radius = this.touches[i * 4 + 2] / 2
      left = Math.min(left, x - radius)
      top = Math.min(top, y - radius)
      right = Math.max(right, x + radius)
      bottom = Math.max(bottom, y + radius)
    }
    if (!areas.length && !touchCount) return null
    const margin = Math.ceil(Math.max(width, height) * .075) + 32
    const x = Math.max(0, Math.floor(left) - margin)
    const y = Math.max(0, Math.floor(top) - margin)
    const w = Math.min(width, Math.ceil(right) + margin) - x
    const h = Math.min(height, Math.ceil(bottom) + margin) - y
    return w > 0 && h > 0 ? [x, y, w, h] : null
  }

  private upload(unit: number, source: HTMLCanvasElement | HTMLImageElement): void {
    const gl = this.gl
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, this.textures[unit])
    const [width, height] = this.textureSizes[unit]
    if (width === source.width && height === source.height) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source)
    } else {
      this.textureSizes[unit] = [source.width, source.height]
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
    }
  }
}

function blockCorners(area: BlockAreaPose): number[] {
  const sin = Math.sin(area.angle)
  const cos = Math.cos(area.angle)
  const ux = cos * area.width / 2
  const uy = sin * area.width / 2
  const vx = -sin * area.height / 2
  const vy = cos * area.height / 2
  return [
    area.x - ux - vx, area.y - uy - vy,
    area.x + ux - vx, area.y + uy - vy,
    area.x + ux + vx, area.y + uy + vy,
    area.x - ux + vx, area.y - uy + vy,
  ]
}

export function traceBlockArea(path: Path2D, area: BlockAreaPose): void {
  const [x0, y0, x1, y1, x2, y2, x3, y3] = blockCorners(area)
  path.moveTo(x0, y0)
  path.lineTo(x1, y1)
  path.lineTo(x2, y2)
  path.lineTo(x3, y3)
  path.closePath()
}

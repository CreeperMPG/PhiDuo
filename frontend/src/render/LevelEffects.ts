import { LocalPipeline } from './LocalEffects.ts'
import { channels, sampleEffects, sampleTrack, type EffectPack } from '../core/effectPack.ts'
import { compile } from './BlockAreaEffect.ts'
import type { CanvasStage } from './CanvasStage.ts'

const vertex = `
attribute vec2 position;
varying vec2 uv;
void main() {
  uv = position * .5 + .5;
  gl_Position = vec4(position, 0., 1.);
}`

// 兼容包的固定后处理，同时用作本地特效的场景合成层。
const fragment = `
precision highp float;
varying vec2 uv;
uniform sampler2D scene, blocks;
uniform bool hasBlocks;
uniform float clock, aspect, blockOpacity;
uniform float fx[9];

vec3 sampleScene(vec2 p) {
  vec3 color = texture2D(scene, vec2(p.x, 1. - p.y)).rgb;
  if (hasBlocks) {
    vec4 mask = texture2D(blocks, p) * blockOpacity;
    color = mask.rgb + (1. - mask.a) * color;
  }
  return color;
}

float hash(float x) {
  return fract(sin(x * 37.7) * 12741.19);
}

void main() {
  vec2 q = uv - .5;
  vec2 screen = q * vec2(aspect, 1.);
  float r = dot(q, q);
  vec2 p = .5 + q * (1. + fx[3] * (r - .35) * .65);
  float band = floor(p.y * 184.) + floor(clock * 30.) * 191.;
  float noise = hash(band);
  p.x += fx[2] * ((noise - .5) * .027 + sin(53. * p.y + clock * 4.) * .013);
  p.y += (hash(floor(p.x * 19.) + floor(clock * 22.)) - .5) * fx[8] * .14;
  float cut = screen.y - (screen.x + .14) * .82;
  float secondCut = screen.y + screen.x * .39 - .035;
  float split = min(abs(screen.y), min(abs(cut), abs(secondCut)));
  p.y += sign(secondCut) * fx[5] * .02;
  p.x += sign(cut) * fx[5] * .04;
  vec3 color = sampleScene(p);
  if (fx[1] > 0.) {
    vec2 shift = (q + vec2(.12, 0.)) * fx[1] * .055;
    color.r = sampleScene(p + shift).r;
    color.b = sampleScene(p - shift).b;
  }
  if (fx[6] > 0.) {
    vec2 d = .004 * vec2(1. / aspect, 1.);
    vec3 halo = (sampleScene(p+d) + sampleScene(p-d)
      + sampleScene(p+vec2(d.x,-d.y)) + sampleScene(p+vec2(-d.x,d.y))) * .25;
    color += max(halo - .45, 0.) * fx[6];
  }
  if (fx[7] > 0.) {
    vec2 dir = screen / max(.001, max(abs(screen.x), abs(screen.y)));
    float angle = (dir.x + dir.y) * 28.;
    float ray = hash(floor(angle) + floor(clock * 8.));
    float taper = abs(fract(angle) - .5);
    float edge = smoothstep(.35, .73, length(screen) + .18 * ray - taper * .31);
    color *= 1. - edge * fx[7] * (.18 + .72 * pow(ray, 3.));
  }
  if (fx[4] > 0.) {
    vec2 grid = abs(fract((p - .5) * vec2(aspect, 1.) * (5.7 + .1 * sin(clock * 5.)) + .5) - .5);
    float d = min(grid.x, grid.y);
    color += vec3(.66,.79,1.) * fx[4] * (.74 * (1. - smoothstep(.001,.012,d)) + .2 * exp(-18. * d));
  }
  if (fx[8] > 0.) {
    float luma = dot(color, vec3(.299,.587,.114));
    color = mix(color, vec3(.96,.96,1.) * smoothstep(.26,.57,luma), fx[8]);
  }
  if (fx[5] > 0.) {
    float width = .001 + pow(fx[8], 4.) * .045;
    float core = 1. - smoothstep(width, width + .006, split);
    float brightness = core + .7 * exp(-37. * split);
    color += vec3(.74,.84,1.) * fx[5] * brightness * (1. - .64 * smoothstep(.2, .78, length(screen)));
  }
  color *= 1. - fx[0] * smoothstep(.025,.46,r);
  gl_FragColor = vec4(color, 1.);
}`

export class LevelEffects {
  private readonly values = new Float32Array(channels.length)
  private readonly gl: WebGLRenderingContext
  private readonly program: WebGLProgram
  private readonly vertices: WebGLBuffer
  private readonly scene: WebGLTexture
  private readonly blocks: WebGLTexture
  private readonly position: number
  private readonly params: Record<string, WebGLUniformLocation | null> = {}
  private pipeline?: LocalPipeline | null
  private pipelines = new WeakMap<EffectPack, LocalPipeline | null>()
  private size = ''
  private sceneSize = ''

  hasLocal(pack?: EffectPack) {
    return !!this.pipeline && this.pipeline.data === pack?.local
  }

  backgroundMask(pack: EffectPack | undefined, clock: number) {
    const key = this.pipeline?.data.bindings.backgroundMask
    return key && this.hasLocal(pack) ? sampleTrack(this.pipeline!.data.tracks[key], clock) : 0
  }

  drawParticles(ctx: CanvasRenderingContext2D, width: number, height: number, clock: number) {
    this.pipeline?.drawParticles(ctx, width, height, clock)
  }

  static create(gl: WebGLRenderingContext): LevelEffects | null {
    const vs = compile(gl, gl.VERTEX_SHADER, vertex)
    const fs = compile(gl, gl.FRAGMENT_SHADER, fragment)
    const program = gl.createProgram()
    if (program && vs && fs) {
      gl.attachShader(program, vs)
      gl.attachShader(program, fs)
      gl.linkProgram(program)
    }
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    if (!program || !gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program)
      return null
    }
    return new LevelEffects(gl, program)
  }

  private constructor(gl: WebGLRenderingContext, program: WebGLProgram) {
    this.gl = gl
    this.program = program
    this.position = gl.getAttribLocation(program, 'position')
    this.vertices = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertices)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW)
    for (const name of ['scene', 'blocks', 'clock', 'aspect', 'hasBlocks', 'blockOpacity', 'fx[0]']) {
      this.params[name] = gl.getUniformLocation(program, name)
    }
    const texture = () => {
      const tex = gl.createTexture()!
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      return tex
    }
    this.scene = texture()
    this.blocks = texture()
  }

  prepare(pack: EffectPack) {
    const gl = this.gl
    this.pipeline = this.pipelines.get(pack)
    if (pack.local && this.pipeline === undefined && typeof WebGL2RenderingContext !== 'undefined'
      && gl instanceof WebGL2RenderingContext) {
      try {
        this.pipeline = new LocalPipeline(gl, pack.local)
      } catch (error) {
        console.warn('无法初始化本地着色器，使用兼容效果', error)
        this.pipeline = null
      }
      this.pipelines.set(pack, this.pipeline)
    }
  }

  draw(stage: CanvasStage, pack: EffectPack, clock: number, hasBlocks: boolean, blockOpacity = 1, effectElapsed = 0): boolean {
    const gl = this.gl
    if (gl.isContextLost()) return false
    const pipeline = pack.local && this.pipeline?.data === pack.local ? this.pipeline : null
    if (pipeline) {
      this.values.fill(0)
      if (clock < pipeline.data.start) return false
      // Skip the canvas upload and intermediate targets for identity colour correction.
      if (!hasBlocks && pipeline.identityColor) return false
    } else if (!sampleEffects(pack, clock, this.values)) return false
    const { width, height, offsetX } = stage
    const bottom = gl.drawingBufferHeight - height - stage.offsetY
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.scene)
    const size = width + 'x' + height
    if (size !== this.sceneSize) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, stage.layer)
      this.sceneSize = size
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, stage.layer)
    }
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, this.blocks)
    if (hasBlocks) {
      // 噪域在透明 WebGL 层上，清屏之前直接在 GPU 内复制实际游戏区域。
      if (size !== this.size) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
        this.size = size
      }
      gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, offsetX, bottom, width, height)
    }
    stage.beginEffect()
    gl.disable(gl.BLEND)
    gl.viewport(offsetX, bottom, width, height)
    pipeline?.begin(width, height)
    gl.useProgram(this.program)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertices)
    gl.enableVertexAttribArray(this.position)
    gl.vertexAttribPointer(this.position, 2, gl.FLOAT, false, 0, 0)
    const u = this.params
    gl.uniform1i(u.scene, 0)
    gl.uniform1i(u.blocks, 1)
    gl.uniform1i(u.hasBlocks, Number(hasBlocks))
    gl.uniform1f(u.blockOpacity, blockOpacity)
    gl.uniform1f(u.clock, clock)
    gl.uniform1f(u.aspect, width / height)
    gl.uniform1fv(u['fx[0]'], this.values)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    pipeline?.finish(clock, offsetX, bottom, effectElapsed)
    return true
  }
}

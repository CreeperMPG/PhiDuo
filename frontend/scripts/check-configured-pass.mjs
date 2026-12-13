import { chromium } from 'playwright-core'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const pack = JSON.parse(await readFile(new URL('../../docs/example.effects.json', import.meta.url), 'utf8'))
const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const page = await browser.newPage()
  await page.goto(process.env.PHI_URL ?? 'http://localhost:5173/')
  const pixels = await page.evaluate(async data => {
    const { LocalPipeline } = await import('/src/render/LocalEffects.ts')
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 4
    const gl = canvas.getContext('webgl2', { antialias: false })
    const render = new LocalPipeline(gl, data)
    const pixel = (pipeline, t, x) => {
      pipeline.begin(4, 4)
      gl.clearColor(0, 0, 0, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
      pipeline.finish(t, 0, 0)
      const rgba = new Uint8Array(4)
      gl.readPixels(x, 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
      if (gl.getError()) throw Error('WebGL error')
      return Array.from(rgba)
    }
    const result = [pixel(render, 0, 0), pixel(render, 3, 0), pixel(render, 2, 0)]
    data.customPasses.second = { ...data.customPasses.colorWash, shader: 'colorWash',
      viewport: [0,0,.5,1], blend: 'add' }
    data.passes.push('second')
    const mixed = new LocalPipeline(gl, data)
    return [...result, pixel(mixed, 3, 0), pixel(mixed, 3, 3)]
  }, pack)
  const expected = [[0,0,0], [128,102,64], [64,51,32], [255,255,160], [128,102,64]]
  expected.forEach((rgb, i) => rgb.forEach((v, j) => assert.ok(Math.abs(v - pixels[i][j]) <= 2, JSON.stringify(pixels))))
  console.log('Configured pass checks passed', pixels)
} finally {
  await browser.close()
}

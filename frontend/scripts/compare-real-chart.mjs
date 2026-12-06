/**
 * 用真实谱面 + 参考录像做逐帧比对。
 *
 * 用法：node scripts/compare-real-chart.mjs [chartPath] [times...]
 * 输出：artifacts/cmp/sim-<t>.png 与 artifacts/cmp/state-<t>.json
 */
import { chromium } from 'playwright-core'
import { mkdirSync, writeFileSync } from 'node:fs'

const CHART = process.argv[2] ?? 'tests/example_chart.json'
const TIMES = process.argv.slice(3).map(Number).filter((n) => Number.isFinite(n))
const SHOTS = TIMES.length > 0 ? TIMES : [2, 3, 5, 8, 12]
const URL = process.env.PHI_URL ?? 'http://localhost:5173/'

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
mkdirSync('artifacts/cmp', { recursive: true })

const browser = await chromium.launch({ executablePath: EDGE, headless: true })
const page = await browser.newPage({ viewport: { width: 1620, height: 1080 }, deviceScaleFactor: 1 })

const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
page.on('console', (m) => {
  if (m.type() === 'error') errors.push('console: ' + m.text())
})

await page.goto(URL, { waitUntil: 'networkidle' })
await page.waitForTimeout(200)

await page.click('.lib [data-action=import]')
await page.setInputFiles('#file', CHART)
await page.click('.import-dialog [type=submit]')
await page.waitForFunction(() => Boolean(window.__phi?.player()), undefined, {
  timeout: 120000,
})
console.log('loaded:', await page.evaluate(() => window.__phi.chart().name))

// 隐藏工具条，让舞台正好铺满 1620x1080，和录像同尺寸
await page.addStyleTag({ content: '.bar{display:none!important} .stage-host{padding:0!important}' })
await page.waitForTimeout(400)

for (const t of SHOTS) {
  const state = await page.evaluate((clock) => {
    const p = window.__phi.player()
    p.debugSeek(clock)
    const s = p.debugScene
    return {
      clock,
      width: s.width,
      height: s.height,
      lines: s.lines.map((l) => ({ x: +l.x.toFixed(1), y: +l.y.toFixed(1), a: +l.alpha.toFixed(2), ang: +(l.angle * 180 / Math.PI).toFixed(2) })),
      notes: s.notes
        .filter((n) => n.visible && n.alpha > 0.004 && !n.settled)
        .map((n) => ({ t: +n.time.toFixed(2), k: n.kind, x: Math.round(n.x), y: Math.round(n.y), a: n.above, multi: n.multi })),
    }
  }, t)
  writeFileSync(`artifacts/cmp/state-${t}.json`, JSON.stringify(state, null, 1))
  await page.screenshot({ path: `artifacts/cmp/sim-${t}.png` })
  console.log(`t=${t}s  lines=${state.lines.length}  notes=${state.notes.length}`)
}

console.log('errors:', errors.length ? errors : 'none')
await browser.close()

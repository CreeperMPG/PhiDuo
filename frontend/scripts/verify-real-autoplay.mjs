/**
 * 真实谱面完整自动播放验收：载入 → 播完 → 输出结算状态与截图。
 * 用法：node scripts/verify-real-autoplay.mjs [chartPath] [width] [height]
 */
import { chromium } from 'playwright-core'

const CHART = process.argv[2] ?? 'tests/example_chart.json'
const W = Number(process.argv[3] ?? 960)
const H = Number(process.argv[4] ?? 540)
const URL = process.env.PHI_URL ?? 'http://localhost:5173/'
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'

const browser = await chromium.launch({ executablePath: EDGE, headless: true })
const page = await browser.newPage({ viewport: { width: W, height: H } })

const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
page.on('console', (m) => {
  if (m.type() === 'error') errors.push('console: ' + m.text())
})

await page.goto(URL, { waitUntil: 'networkidle' })
await page.click('.lib [data-action=import]')
await page.setInputFiles('#file', CHART)
await page.click('.import-dialog [type=submit]')
await page.waitForFunction(() => Boolean(window.__phi?.player()), undefined, {
  timeout: 120000,
})
console.log('loaded:', await page.evaluate(() => window.__phi.chart().name))

await page.waitForTimeout(1500)
await page.addStyleTag({ content: '.bar{display:none!important} .stage-host{padding:0!important}' })

const started = Date.now()
await page.waitForFunction(
  () => window.__phi?.player()?.playState === 'ended',
  undefined,
  { timeout: 300000 },
)
console.log('elapsed wall:', ((Date.now() - started) / 1000).toFixed(1), 's')
console.log('final:', await page.evaluate(() => {
  const { perfect, good, bad, miss, score } = window.__phi.player().statsView
  return { perfect, good, bad, miss, score }
}))
console.log('errors:', errors.length ? errors.slice(0, 5) : 'none')
await page.screenshot({ path: 'artifacts/real-result.png' })
await browser.close()

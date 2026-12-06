/**
 * 无头浏览器验收：载入示例谱面 → 自动演示 → 截图中途与结算。
 * 用法：node scripts/verify-autoplay.mjs [url]
 */
import { chromium } from 'playwright-core'

const URL = process.argv[2] ?? 'http://localhost:5199/'
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'

const browser = await chromium.launch({ executablePath: EDGE, headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })

const errors = []
page.on('pageerror', (error) => errors.push(String(error)))
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(`console: ${message.text()}`)
})

await page.goto(URL, { waitUntil: 'networkidle' })
await page.waitForSelector('#file', { state: 'attached' })
await page.screenshot({ path: 'artifacts/01-idle.png' })

await page.click('.lib [data-action=import]')
await page.setInputFiles('#file', 'tests/demo/demo.json')
await page.click('.import-dialog [type=submit]')
await page.waitForFunction(() => Boolean(window.__phi?.player()))
console.log('status:', await page.evaluate(() => window.__phi.chart().name))

await page.waitForTimeout(9000)
await page.screenshot({ path: 'artifacts/02-playing.png' })

await page.waitForTimeout(3500)
await page.screenshot({ path: 'artifacts/03-hold.png' })

await page.waitForTimeout(3000)
await page.screenshot({ path: 'artifacts/04-flick.png' })

// 等到播放器进入结算状态。
await page.waitForFunction(
  () => window.__phi?.player()?.playState === 'ended',
  undefined,
  { timeout: 60000 },
)
await page.waitForTimeout(300)
await page.screenshot({ path: 'artifacts/05-result.png' })
console.log('final:', await page.evaluate(() => {
  const { perfect, good, bad, miss, score } = window.__phi.player().statsView
  return { perfect, good, bad, miss, score }
}))
console.log('errors:', errors.length === 0 ? 'none' : errors)

await browser.close()

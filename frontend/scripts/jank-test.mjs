/**
 * 掉帧压力测试：自动演示期间周期性卡死主线程，验证判定不会因此变 Good/Miss。
 *
 * 判定现在按 1/120 秒固定步长补算（Player 的子步逻辑），
 * 单帧跨 200ms 也会拆成 16 个子步逐个判定，所以仍然全 Perfect。
 *
 * 用法：node scripts/jank-test.mjs [ur]  （默认 http://localhost:5173/）
 */
import { chromium } from 'playwright-core'

const URL = process.argv[2] ?? 'http://localhost:5173/'
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const STALL_MIN = 150
const STALL_MAX = 260
const INTERVAL = 600

const browser = await chromium.launch({ executablePath: EDGE, headless: true })
const page = await browser.newPage({ viewport: { width: 1280, height: 760 } })
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))

await page.goto(URL, { waitUntil: 'networkidle' })
await page.click('.lib [data-action=import]')
await page.setInputFiles('#file', 'tests/demo/demo.json')
await page.click('.import-dialog [type=submit]')
await page.waitForFunction(() => Boolean(window.__phi?.player()))

let janks = 0
const timer = setInterval(async () => {
  try {
    await page.evaluate(
      (ms) => {
        const end = performance.now() + ms
        while (performance.now() < end) {
          /* 故意阻塞主线程，制造掉帧 */
        }
      },
      STALL_MIN + Math.random() * (STALL_MAX - STALL_MIN),
    )
    janks++
  } catch {
    // 页面关闭时忽略
  }
}, INTERVAL)

await page.waitForFunction(() => window.__phi?.player()?.playState === 'ended', undefined, {
  timeout: 90000,
})
clearInterval(timer)

const final = await page.evaluate(() => {
  const { perfect, good, bad, miss, score } = window.__phi.player().statsView
  return { perfect, good, bad, miss, score }
})
const pass = final.good === 0 && final.bad === 0 && final.miss === 0
console.log(`注入卡顿 ${janks} 次（每次 ${STALL_MIN}–${STALL_MAX}ms）`)
console.log('final:', final)
console.log('errors:', errors.length === 0 ? 'none' : errors.slice(0, 3))
console.log(pass ? '✅ 掉帧下依然全 Perfect' : '❌ 掉帧导致判定偏离')
await browser.close()
process.exit(pass ? 0 : 1)

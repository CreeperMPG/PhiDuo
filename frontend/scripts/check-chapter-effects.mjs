/**
 * 无头浏览器检查三首章节曲的特效画面（横屏）。
 * 用法：node scripts/check-chapter-effects.mjs
 */
import { chromium } from 'playwright-core'

const URL = process.env.PHI_URL ?? 'http://localhost:5173/'
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'

const browser = await chromium.launch({ executablePath: EDGE, headless: true })
const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 })
const errors = []
page.on('response', r => { if (r.status() >= 400) console.log(r.status(), r.url()) })
page.on('pageerror', (error) => errors.push(String(error)))
page.on('console', (message) => { if (message.type() === 'error') errors.push(`console: ${message.location().url} ${message.text()}`) })

await page.goto(URL, { waitUntil: 'networkidle' })

async function open(title, difficulty) {
  await page.waitForSelector('.lib__row', { timeout: 30000 })
  const tab = page.locator('.lib__tabs button', { hasText: difficulty }).first()
  await tab.click()
  const row = page.locator('.lib__row', { hasText: title }).filter({ hasText: `${difficulty} Lv.` }).first()
  await row.click()
  await page.waitForSelector('.lib__detail [data-action="play"]')
  const effects = page.locator('.lib__detail [data-effects]')
  if (await effects.count()) await effects.check()
  await page.locator('.lib__detail [data-action="play"]').click()
  await page.waitForFunction(() => Boolean(window.__phi?.player()), undefined, { timeout: 60000 })
}


for (const [name, title, level, times] of [
  ['DF', 'Distorted Fate', 'AT', [128, 142, 149]],
  ['321', 'DESTRUCTION 3,2,1', 'AT', [148.5, 152, 155.6]],
  ['Luminescence', 'Luminescence', 'IN', [136, 141, 145]],
]) {
  await open(title, level)
  await page.waitForTimeout(900)
  for (const time of times) {
    await page.evaluate(t => window.__phi.player().debugSeek(t), time)
    await page.locator('canvas:visible').first().screenshot({ path: 'artifacts/cmp/' + name + time + '.png' })
    console.log(name, time)
  }
  if (name === '321') {
    const dialog = page.waitForEvent('dialog', { timeout: 12000 })
    await page.evaluate(() => {
      const player = window.__phi.player()
      player.bgm.currentTime = 155.9
      void player.bgm.play()
      player.running = true
      requestAnimationFrame(player.loop)
    })
    const alert = await dialog
    console.log(alert.message())
    await alert.accept()
    await page.waitForFunction(() => window.__phi.player()?.state === 'ended')
  }
  if (name !== 'Luminescence') await page.reload({ waitUntil: 'networkidle' })
}
console.log(errors)
await browser.close()

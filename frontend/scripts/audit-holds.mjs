/**
 * 长条三段几何审计（不打游戏、不截图，秒级完成）。
 *
 * 用 debugSeek 跳到一串时刻，收集每一条被绘制的 Hold 的
 * 「头部可见区间 / 身体区间 / 尾部可见区间」，然后校验：
 *   1. headBottom === bodyTop      （头与身体首尾相接）
 *   2. bodyBottom === endTop       （身体与尾首尾相接）
 *   3. headW === bodyW === endW    （三段同宽）
 *
 * 用法：node scripts/audit-holds.mjs <谱面.json> [url]
 */
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'

const chartPath = process.argv[2]
const url = process.argv[3] ?? 'http://localhost:5173/'
if (!chartPath) {
  console.error('用法：node scripts/audit-holds.mjs <谱面.json> [url]')
  process.exit(1)
}
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'

const browser = await chromium.launch({ executablePath: EDGE, headless: true })
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))

await page.goto(url, { waitUntil: 'networkidle' })
await page.click('.lib [data-action=import]')
await page.setInputFiles('#file', {
  name: basename(chartPath),
  mimeType: 'application/json',
  buffer: readFileSync(chartPath),
})
await page.click('.import-dialog [type=submit]')
await page.waitForFunction(() => Boolean(window.__phi?.player()), undefined, {
  timeout: 30000,
})
const duration = await page.evaluate(() => window.__phi.chart().duration)

// 开启审计 + 逐时刻渲染（debugRender 只求值场景、不跑判定，秒级完成）
const samples = await page.evaluate(async (dur) => {
  window.__holdAudit = []
  const player = window.__phi.player()
  if (!player) throw new Error('player 未创建')
  player.stop()
  const out = []
  const seen = new Set()
  for (let t = 0; t < dur; t += 0.1) {
    window.__holdAudit.length = 0
    player.debugRender(t)
    for (const item of window.__holdAudit) {
      const key = `${item.id}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ ...item, at: +t.toFixed(2) })
    }
  }
  window.__holdAudit = null
  return out
}, duration)

const EPS = 0.01
const problems = []
for (const s of samples) {
  if (s.showHead && Math.abs(s.bodyBottom - s.headTop) > EPS) {
    problems.push(`#${s.id} @${s.at}s 头/身错位: headBottom=${s.headBottom} bodyTop=${s.bodyTop} (差 ${(s.headBottom - s.bodyTop).toFixed(3)}) multi=${s.multi} above=${s.above}`)
  }
  if (s.showEnd && Math.abs(s.bodyTop - s.endBottom) > EPS) {
    problems.push(`#${s.id} @${s.at}s 身/尾错位: bodyBottom=${s.bodyBottom} endTop=${s.endTop} (差 ${(s.bodyBottom - s.endTop).toFixed(3)}) multi=${s.multi} above=${s.above}`)
  }
  const headVis = s.headW * s.headRatioX
const bodyVis = s.bodyW * s.bodyRatioX
const endVis = s.endW * s.endRatioX
if (Math.abs(headVis - bodyVis) > 0.5) {
    problems.push(`#${s.id} @${s.at}s 头/身宽度不一致: ${s.headW} vs ${s.bodyW} multi=${s.multi}`)
  }
  if (Math.abs(headVis - endVis) > 0.5) {
    problems.push(`#${s.id} @${s.at}s 头/尾宽度不一致: ${s.headW} vs ${s.endW} multi=${s.multi}`)
  }
}

console.log(`谱面：${basename(chartPath)}  时长 ${duration.toFixed(1)}s  采样到 ${samples.length} 条 Hold`)
const multiCount = samples.filter((s) => s.multi).length
console.log(`其中 mh（双押）长条 ${multiCount} 条，普通长条 ${samples.length - multiCount} 条`)
if (problems.length === 0) {
  console.log('✅ 全部首尾相接、三段同宽')
} else {
  console.log(`❌ 发现 ${problems.length} 处问题：`)
  for (const line of problems.slice(0, 40)) console.log('  ' + line)
  if (problems.length > 40) console.log(`  … 另有 ${problems.length - 40} 处`)
}
console.log('errors:', errors.length ? errors.slice(0, 3) : 'none')
await browser.close()
process.exit(problems.length === 0 ? 0 : 2)

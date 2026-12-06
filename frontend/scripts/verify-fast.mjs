/**
 * 快速判定回归（Node 直跑，不启动浏览器、不实时播放）。
 *
 * 按 1/120 固定步长跑完整谱面，输出 P/G/B/M 与分数。
 * 一张 124s 的谱 2～5 秒出结果，取代原来 2 分钟的浏览器实时播放。
 *
 * 用法：node scripts/verify-fast.mjs [谱面.json ...]
 *      不带参数时跑演示谱面和 tests 里的三张测试谱面。
 */
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { parsePhigrosChart } from '../src/core/phigros.ts'
import { Scene } from '../src/core/scene.ts'
import { Stats } from '../src/core/stats.ts'
import { JudgementSystem, AutoplaySampler, createFrameSamples, resetFrameSamples } from '../src/core/judge.ts'

const DEFAULT_CHARTS = [
  'tests/demo/demo.json',
  'tests/demo/demo-mh.json',
  'tests/example_chart.json',
  'tests/example_chart_with_negative_speed.json',
  'tests/example_chart_with_block_area.json',
]

const charts = process.argv.slice(2)
if (charts.length === 0) charts.push(...DEFAULT_CHARTS)

const STEP = 1 / 120
let failed = 0
const startedAll = performance.now()

for (const path of charts) {
  let chart
  try {
    chart = parsePhigrosChart(JSON.parse(readFileSync(path, 'utf8')), basename(path).replace(/\.json$/i, ''))
  } catch (error) {
    console.log(`✗ ${path} 解析失败：${error instanceof Error ? error.message : String(error)}`)
    failed++
    continue
  }

  const t0 = performance.now()
  const scene = new Scene(chart)
  scene.setViewport(1280, 720)
  const stats = new Stats(chart.totalNotes)
  const judge = new JudgementSystem()
  const sampler = new AutoplaySampler()
  const samples = createFrameSamples()
  const results = []

  for (let t = 0; t < chart.duration; t += STEP) {
    scene.evaluate(t)
    resetFrameSamples(samples)
    sampler.collect(scene, t, 0.02, samples)
    results.length = 0
    judge.update(scene, t, stats, results, samples)
  }

  const ms = performance.now() - t0
  const judged = stats.judged
  const ok = stats.perfect === chart.totalNotes && stats.good === 0 && stats.bad === 0 && stats.miss === 0
  if (!ok) failed++
  const mark = ok ? '✓' : '✗'
  console.log(
    `${mark} ${basename(path)}  ${chart.totalNotes} 音符 / ${chart.duration.toFixed(1)}s  ` +
      `P${stats.perfect} G${stats.good} B${stats.bad} M${stats.miss}  ` +
      `score=${stats.score} acc=${(stats.accuracy * 100).toFixed(2)}%  ` +
      `已判定 ${judged}/${chart.totalNotes}  (${ms.toFixed(0)}ms)`,
  )
}

console.log(
  failed === 0
    ? `\n✅ 全部通过（总耗时 ${(performance.now() - startedAll).toFixed(0)}ms）`
    : `\n❌ ${failed} 张谱面未全 Perfect`,
)
process.exit(failed === 0 ? 0 : 1)

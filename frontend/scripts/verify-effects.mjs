import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { blockAppearance, channels, matchEffects, readEffects, sampleEffects, sampleTrack } from '../src/core/effectPack.ts'

test('独立特效包按歌曲匹配，AT 时间轴支持倒退和重开', () => {
  const file = new URL('../../backend/effects/DesultorySignals.effects.json', import.meta.url)
  const packs = readEffects([JSON.parse(readFileSync(file, 'utf8'))])
  const pack = packs.get('DesultorySignals.technoplanet')
  assert.deepEqual(Object.keys(pack.tracks).sort(), [...channels].sort())
  const values = new Float32Array(channels.length)
  assert.equal(sampleEffects(pack, 3, values), false)
  assert.equal(sampleEffects(pack, 108.24, values), true)
  const atBurst = values.slice()
  assert.ok(values[channels.indexOf('burst')] > 0.8)
  sampleEffects(pack, 120, values)
  assert.ok(values[channels.indexOf('grid')] > 0)
  assert.equal(values[channels.indexOf('burst')], 0)
  sampleEffects(pack, 108.24, values)
  assert.deepEqual(values, atBurst)
  assert.equal(sampleEffects(pack, 0, values), false)
  assert.ok(values.every(x => x === 0))
})

test('忽略未知或无效轨道，按起始关键帧缓动', () => {
  const raw = { version: 1, songId: 's', tracks: {
    glitch: [[1, 0], [1, 1]], grid: [[0, 2]], unknown: [[0, 1]],
  } }
  assert.equal(readEffects([null, {}, raw]).size, 0)
  raw.tracks.slash = [[1, 0, 4], [2, 1]]
  const values = new Float32Array(channels.length)
  const pack = readEffects([raw]).get('s')
  assert.equal(sampleEffects(pack, 1.5, values), true)
  assert.equal(values[channels.indexOf('slash')], 0.25)
  assert.equal(sampleEffects(pack, 2.1, values), false)
})

test('本地轨道保留负值、超出 1 的强度和端点，回退后重新采样', () => {
  const keys = [[1, -10, 0], [3, 20, 13], [4, 0, 0]]
  assert.equal(sampleTrack(keys, 0), -10)
  assert.equal(sampleTrack(keys, 3.5), 20)
  assert.equal(sampleTrack(keys, 5), 0)
  assert.equal(sampleTrack(keys, 2), 5)
})

test('同一索引可以包含仅提供本地着色器的歌曲和带兼容轨道的歌曲', () => {
  const packs = readEffects([
    { version: 1, songId: 'local', tracks: {}, localShader: true },
    { version: 1, songId: 'both', tracks: { rays: [[0, 1]] }, localShader: true },
    { version: 1, songId: 'empty', tracks: {} },
  ])
  assert.deepEqual([...packs.keys()], ['local', 'both'])
  assert.equal(packs.get('local').localShader, true)
  assert.equal(sampleEffects(packs.get('local'), 0, new Float32Array(channels.length)), false)
})

test('Message 只匹配 SP Lv.?，其他难度和数字等级不启用', () => {
  const item = { version: 1, songId: 'Message', localShader: true, difficulty: 'SP', levelText: '?', tracks: {} }
  const pack = readEffects([item]).get(item.songId)
  assert.ok(pack)
  assert.equal(matchEffects(pack, 'SP', '?'), pack)
  for (const diff of ['EZ', 'HD', 'IN', 'AT', 'Legacy']) assert.equal(matchEffects(pack, diff, '?'), undefined)
  assert.equal(matchEffects(pack, 'SP', '16'), undefined)
  assert.equal(matchEffects({ ...pack, difficulty: undefined, levelText: undefined }, 'IN', '16').songId, item.songId)
})

test('噪域外观按特效包和当前设置计算，不覆盖用户设置或下一局', () => {
  const scene = { blockArea: { style: 'reduced', opacity: 0.4 } }
  assert.deepEqual(blockAppearance(scene, false), { reduced: true, opacity: 0.4 })
  assert.deepEqual(blockAppearance(undefined, false), { reduced: false, opacity: 1 })
  assert.deepEqual(blockAppearance({ blockArea: { style: 'inherit' } }, true), { reduced: true, opacity: 1 })
  assert.equal(blockAppearance({ blockArea: { opacity: 0 } }, false).opacity, 0)
})

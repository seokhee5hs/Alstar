import assert from 'node:assert/strict'
import { test } from 'node:test'

const { planCamera, cameraAt } = await import(new URL('../public/camera-director.js', import.meta.url).href)
const { productionCue } = await import(new URL('../public/stage-production.js', import.meta.url).href)

test('each performer gets the same camera proportions and viewers get repeatable cuts', () => {
  const seed = 'sample-match'
  const short = planCamera(seed, 6_000)
  assert.deepEqual(short, planCamera(seed, 6_000))
  assert.equal(new Set(Array.from({ length: 32 }, (_, index) => JSON.stringify(planCamera(String(index), 6_000)))).size, 6)
  for (const duration of [5_000, 11_850, 35_000, 60_000]) {
    const shots = planCamera(seed, duration)
    const totals = new Map<string, number>()
    for (const [index, shot] of shots.entries()) {
      const length = (shots[index + 1]?.at ?? duration) - shot.at
      totals.set(shot.angle, (totals.get(shot.angle) ?? 0) + length)
    }
    assert.equal(totals.size, 4)
    for (const time of totals.values()) assert.ok(Math.abs(time / duration - .25) < 1e-10)
  }
})

test('music and wardrobe change framing without changing the selected angle', () => {
  const tracking = [{ angle: 'tracking', at: 0 }]
  const position = 750
  const fast = cameraAt(tracking, position, { genre: 'K-pop', bpm: 120 })
  const slow = cameraAt(tracking, position, { genre: 'R&B', bpm: 120 })
  assert.equal(fast.angle, slow.angle)
  assert.equal(fast.zoom, slow.zoom)
  assert.notEqual(fast.pan, slow.pan)
  const close = [{ angle: 'close', at: 0 }]
  assert.notEqual(cameraAt(close, 0, { outfit: 'rose' }).height, cameraAt(close, 0, { outfit: 'noir' }).height)
  assert.equal(cameraAt(close, 0, {}, true).angle, 'wide')
})

test('production applies the same chorus and reaction time budgets across different tracks', () => {
  const first = { durationMs: 10_000, chorusAtMs: 4000, genre: 'Synth pop', bpm: 120, inserts: true, angle: 'wide' }
  const second = { durationMs: 50_000, chorusAtMs: 30_000, genre: 'R&B', bpm: 84, inserts: true, angle: 'wide' }
  for (const progress of [.2, .35, .5, .78, .95]) {
    assert.equal(productionCue({ ...first, positionMs: progress * first.durationMs }).reaction,
      productionCue({ ...second, positionMs: progress * second.durationMs }).reaction)
  }
  for (const track of [first, second]) {
    let chorus = 0
    for (let index = 0; index < 100; index++) {
      const cue = productionCue({ ...track, positionMs: (index + .5) / 100 * track.durationMs })
      if (cue.section === 'chorus') chorus++
    }
    assert.equal(chorus, 20)
  }
  assert.equal(productionCue({ ...first, positionMs: 3500 }, true).reaction, null)
  assert.ok(productionCue({ ...first, positionMs: 4800 }).glow > productionCue({ ...first, positionMs: 0 }).glow)
})

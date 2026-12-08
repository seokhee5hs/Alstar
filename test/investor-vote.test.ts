import assert from 'node:assert/strict'
import { test } from 'node:test'

const { tallyDemo } = await import(new URL('../investor/scoring.js', import.meta.url).href)

test('the investor sample counts one visitor ballot in the 50:50 result', () => {
  const first = tallyDemo([9605, 9527], 0)
  assert.equal(first.totalVotes, 11)
  assert.deepEqual(first.scores.map(({ votes, viewerVotes }: { votes: number, viewerVotes: number }) => [votes, viewerVotes]),
    [[7, 1], [4, 0]])
  assert.equal(first.scores[0].share, 6364)
  assert.equal(first.scores[0].judgePoints, 4803)
  assert.equal(first.scores[0].audiencePoints, 3182)
  assert.equal(first.scores[0].total, 7984)

  const second = tallyDemo([9605, 9527], 1)
  assert.equal(second.scores[1].priorShare, 4000)
  assert.equal(second.scores[1].share, 4545)
  assert.equal(second.scores[1].audiencePoints, 2273)
  assert.equal(second.scores[1].total, 7036)
  assert.throws(() => tallyDemo([9605, 9527], undefined), RangeError)
})

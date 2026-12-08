import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import type { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createApi } from '../src/api.ts'
import { demoPerformanceDurationMs } from '../src/demo.ts'
import { issueSession, openDatabase } from '../src/db.ts'
import { calculateResult, matchInput } from '../src/domain.ts'
import example from '../examples/match.json' with { type: 'json' }

const input = matchInput.parse(example)
const startTime = Date.UTC(2026, 0, 1)

function accountCookie(db: DatabaseSync, userId: string, now: number) {
  db.prepare(`INSERT OR IGNORE INTO accounts (id, email, password_hash, created_at, email_verified_at)
    VALUES (?, ?, ?, ?, ?)`).run(userId, userId + '@example.test', 'fixture', now, now)
  const token = issueSession(db, { userId, role: 'viewer' }, now)
  return `alter_stage_session=${token}`
}

test('50:50 weighted judging can change the audience ranking', () => {
  const result = calculateResult(input, [5, 4], startTime)
  assert.equal(result.winnerSlot, 2)
  assert.deepEqual(result.slots, [
    { slot: 1, votes: 5, scoreBps: 6278, breakdown: {
      audienceShareBps: 5556, audienceContributionBps: 2778, judgeScoreBps: 7000, judgingContributionBps: 3500,
    } },
    { slot: 2, votes: 4, scoreBps: 6722, breakdown: {
      audienceShareBps: 4444, audienceContributionBps: 2222, judgeScoreBps: 9000, judgingContributionBps: 4500,
    } },
  ])
})

test('exact ties remain ties and display rounding never decides the winner', () => {
  const audienceOnly = matchInput.parse({
    ...input, rules: { ...input.rules, audienceWeightBps: 10_000 }, judging: undefined,
  })
  assert.equal(calculateResult(audienceOnly, [1, 1], startTime).outcome, 'TIE')
  const noBallots = calculateResult(audienceOnly, [0, 0], startTime)
  assert.equal(noBallots.winnerSlot, null)
  assert.deepEqual(noBallots.slots.map(slot => slot.scoreBps), [5000, 5000])
  assert.equal(noBallots.slots[0]?.breakdown.audienceShareBps, 5000)
  assert.equal(noBallots.slots[0]?.breakdown.judgeScoreBps, null)
  const nearTie = calculateResult(audienceOnly, [100_001, 100_000], startTime)
  assert.deepEqual(nearTie.slots.map(slot => slot.scoreBps), [5000, 5000])
  assert.equal(nearTie.winnerSlot, 1)
})

test('validates distinct participants and requires a versioned input for weighted judging', () => {
  assert.equal(matchInput.safeParse({ ...input, judging: undefined }).success, false)
  assert.equal(matchInput.safeParse({ ...input, entries: [input.entries[0], input.entries[0]] }).success, false)
})

test('HTTP match flow survives restart and serializes duplicate votes and finalization', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'alter-stage-test-'))
  const path = join(directory, 'test.sqlite')
  let now = startTime
  let db = openDatabase(path)
  let server = createApi(db, () => now)

  async function listen() {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    return `http://127.0.0.1:${address.port}`
  }

  async function stop() {
    if (server.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve())
      })
    }
    db.close()
  }

  t.after(async () => {
    await stop()
    rmSync(directory, { recursive: true, force: true })
  })
  let base = await listen()

  async function request(route: string, token?: string, body?: unknown) {
    const headers: Record<string, string> = {}
    if (token?.startsWith('alter_stage_session=')) headers.cookie = token
    else if (token) headers.authorization = `Bearer ${token}`
    if (body !== undefined) {
      headers['content-type'] = 'application/json'
      headers['x-alter-stage-account'] = '1'
    }
    const response = await fetch(`${base}/api/v1${route}`, {
      method: body === undefined ? 'GET' : 'POST', headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }

  const operator = issueSession(db, { userId: 'operator', role: 'operator' }, now)
  const viewerBearer = issueSession(db, { userId: 'viewer', role: 'viewer' }, now)
  const voter = accountCookie(db, 'viewer', now)
  const sameVoter = accountCookie(db, 'viewer', now)
  const lateVoter = accountCookie(db, 'late', now)
  const owner = accountCookie(db, input.entries[0].ownerId, now)
  const expired = issueSession(db, { userId: 'expired', role: 'operator' }, now - 86_400_000)
  assert.equal((await request('/admin/matches', undefined, input)).status, 401)
  assert.equal((await request('/admin/matches', expired, input)).status, 401)
  assert.equal((await request('/admin/matches', viewerBearer, input)).status, 403)

  const created = await request('/admin/matches', operator, input)
  assert.equal(created.status, 201)
  assert.equal(created.body.state, 'DRAFT')
  assert.equal(created.body.entries[0].ownerId, undefined)
  assert.equal(created.body.judging.scoresBps, undefined)
  const id = created.body.id
  const match = `/matches/${id}`
  const vote = `${match}/ballots`
  const command = (command: string, token = operator) =>
    request(`/admin/matches/${id}/commands`, token, { command, reason: 'integration test' })

  assert.equal((await command('open-voting')).status, 409)
  assert.equal((await command('start', viewerBearer)).status, 403)
  assert.equal((await request(vote, voter, { slot: 1 })).status, 409)
  const started = await command('start')
  assert.equal(started.body.state, 'PERFORMING')
  assert.equal(started.body.entries[0].songVersion, input.entries[0].songVersion)
  assert.equal((await request(`/admin/matches/${id}/commands`, operator, {
    command: 'open-voting', reason: 'invalid override', rules: { audienceWeightBps: 10000 },
  })).status, 400)

  const opened = await command('open-voting')
  const deadline = startTime + input.rules.voteSeconds * 1000
  assert.equal(opened.body.voteClosesAt, new Date(deadline).toISOString())
  assert.equal((await command('finalize')).status, 409)
  assert.equal((await request(vote, owner, { slot: 1 })).status, 403)
  assert.equal((await request(vote, voter, { slot: 3 })).status, 400)
  assert.equal((await request(vote, voter, { slot: 1, userId: 'another', role: 'operator' })).status, 400)
  assert.equal((await request(`${vote}/me`, voter)).body.ballot, null)

  now = deadline - 1
  const responses = await Promise.all([
    request(vote, voter, { slot: 1 }),
    request(vote, sameVoter, { slot: 1 }),
  ])
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 201])
  assert.deepEqual(responses[0]?.body, responses[1]?.body)
  assert.equal((await request(vote, voter, { slot: 2 })).status, 409)
  assert.equal((await request(match)).body.result, null)

  // Continue through the same HTTP entry points with a fresh server and database connection.
  await stop()
  db = openDatabase(path)
  server = createApi(db, () => now)
  base = await listen()

  now = deadline
  const atDeadline = await request(match)
  assert.equal(atDeadline.body.state, 'TALLYING')
  assert.equal(atDeadline.body.result, null)
  assert.equal((await request(vote, lateVoter, { slot: 2 })).status, 409)
  assert.equal((await request(vote, voter, { slot: 1 })).status, 200)
  assert.equal((await request(`${vote}/me`, sameVoter)).body.ballot.slot, 1)
  assert.equal((await command('open-voting')).body.voteClosesAt, opened.body.voteClosesAt)

  const [finalized, retried] = await Promise.all([command('finalize'), command('finalize')])
  assert.equal(finalized.status, 200)
  assert.equal(finalized.body.state, 'FINAL')
  assert.deepEqual(finalized.body.result, retried.body.result)
  assert.equal(finalized.body.result.winnerSlot, 1)
  assert.equal(finalized.body.result.totalVotes, 1)
  assert.equal(finalized.body.result.judging.source, 'mock')
  assert.deepEqual((await request(match)).body.result, finalized.body.result)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ballots').get()?.count, 1)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM match_results').get()?.count, 1)
  assert.deepEqual(db.prepare('SELECT to_state FROM match_events ORDER BY id').all()
    .map(event => event.to_state), ['DRAFT', 'PERFORMING', 'VOTING', 'FINAL'])
})

test('the demo opens official voting after the full performance and checks the viewer session', async t => {
  let now = startTime
  const db = openDatabase(':memory:')
  const server = createApi(db, () => now, undefined, true)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()))
    db.close()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const origin = `http://127.0.0.1:${address.port}`
  const demoPath = `${origin}/api/v1/demo/matches`
  const home = await fetch(origin)
  assert.equal(home.status, 200)
  assert.match(await home.text(), /AI 음악 경연/)
  const audio = await fetch(`${origin}/assets/show.mp3`, { headers: { range: 'bytes=0-1' } })
  assert.equal(audio.status, 206)
  assert.equal((await audio.arrayBuffer()).byteLength, 2)
  assert.equal((await fetch(demoPath, { method: 'POST' })).status, 403)
  const created = await fetch(demoPath, { method: 'POST', headers: { 'x-alter-stage-demo': '1' } })
  assert.equal(created.status, 201)
  const { match, token } = await created.json()
  assert.equal(match.state, 'PERFORMING')
  assert.equal(match.voteClosesAt, null)
  assert.equal(match.judging.source, 'ai')
  assert.equal(match.judging.assessments, undefined)
  assert.equal(match.judging.scoresBps, undefined)
  const command = (id: string, value: string) => fetch(`${demoPath}/${match.id}/${id}`, {
    method: 'POST', headers: { authorization: `Bearer ${value}` },
  })
  const otherToken = issueSession(db, { userId: 'other-viewer', role: 'viewer' }, now)
  assert.equal((await command('open-voting', otherToken)).status, 403)
  const ballotPath = `${origin}/api/v1/matches/${match.id}/ballots`
  const voter = accountCookie(db, 'demo-observer', now)
  const anonymous = await fetch(ballotPath, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-alter-stage-account': '1' },
    body: '{"slot":2}',
  })
  assert.equal(anonymous.status, 401)
  const cast = () => fetch(ballotPath, {
    method: 'POST', headers: { cookie: voter, 'content-type': 'application/json', 'x-alter-stage-account': '1' },
    body: '{"slot":2}',
  })
  assert.equal((await cast()).status, 409)
  now += demoPerformanceDurationMs - 1
  assert.equal((await command('open-voting', token)).status, 409)
  now += 1
  const voting = await command('open-voting', token)
  assert.equal(voting.status, 200)
  const votingMatch = await voting.json()
  assert.equal(votingMatch.state, 'VOTING')
  assert.equal(votingMatch.voteClosesAt, new Date(now + 30_000).toISOString())
  assert.equal((await cast()).status, 201)
  assert.equal((await command('finalize', token)).status, 409)
  now += 30_000
  assert.equal((await command('finalize', otherToken)).status, 403)
  const finalized = await command('finalize', token)
  assert.equal(finalized.status, 200)
  const result = (await finalized.json()).result
  assert.equal(result.totalVotes, 1)
  assert.equal(result.winnerSlot, 2)
  assert.equal(result.judging.source, 'ai')
  assert.equal(result.judging.model, 'CREPE Tiny')
  assert.equal(result.judging.assessments[1].criteria.length, 3)
  assert.equal(result.slots[1].breakdown.audienceContributionBps, 5000)
  assert.equal(result.slots[0].breakdown.audienceContributionBps, 0)
  const reportPage = await fetch(`${origin}/matches/${match.id}`)
  const html = await reportPage.text()
  assert.match(html, /AI 심사 항목 및 평가 이유/)
  assert.match(html, /득표율 100% × 50%/)
  assert.match(html, /기준 멜로디/)
})

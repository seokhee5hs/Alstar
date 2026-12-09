import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { once } from 'node:events'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createApi } from '../src/api.ts'
import { issueSession, openDatabase } from '../src/db.ts'
import { createMatchService } from '../src/matches.ts'
import { createStudio } from '../src/studio.ts'

function tone(hz: number) {
  const rate = 16000
  const length = rate * 6
  const wav = Buffer.alloc(44 + length * 2)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(length * 2, 40)
  for (let index = 0; index < length; index++) {
    wav.writeInt16LE(Math.round(9000 * Math.sin(2 * Math.PI * hz * index / rate)), 44 + index * 2)
  }
  return wav
}

const configured = existsSync(process.env.ALTER_STAGE_CREPE_WEIGHTS ?? 'data/studio-model/model-tiny.h5')
  && existsSync(process.env.ALTER_STAGE_STUDIO_PYTHON ?? 'data/studio-model/env/bin/python')
  && existsSync(`${process.env.ALTER_STAGE_MAGENTA_DIR ?? 'data/studio-model/magenta'}/weights_manifest.json`)

test('creator media uploads pair two owners for real AI judging and audience voting', {
  skip: configured ? false : 'Run npm run studio:setup to exercise the real upload worker',
}, async t => {
  const db = openDatabase(':memory:')
  let now = Date.UTC(2026, 0, 1)
  const verification = new Map<string, string>()
  const fixturePortrait = execFileSync('ffmpeg', ['-v', 'error', '-i', 'public/avatars/0-wave-noir.webp', '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1'])
  const googleKey = 'example_studio_google_key_for_tests'
  const server = createApi(db, () => now, undefined, true, true, {
    async send(address, purpose, token) {
      if (purpose === 'verify-email') verification.set(address, token)
    },
  }, undefined, {
    async stage(key) {
      assert.equal(key, googleKey)
      return execFileSync('ffmpeg', ['-v', 'error', '-i', 'public/stage.webp', '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1'])
    },
    async avatars(key, _prompt, _progress, framing) {
      assert.equal(key, googleKey)
      assert.equal(framing, 'full-body')
      return [fixturePortrait, fixturePortrait, fixturePortrait]
    },
    async song() { throw new Error('Expected Magenta for this test') },
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()))
    db.close()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const base = `http://127.0.0.1:${address.port}`
  const studio = '/api/v1/studio'
  async function call(path: string, method = 'GET', token?: string, body?: FormData | string, genKey?: string) {
    const headers: Record<string, string> = {}
    if (token) headers.cookie = token
    if (method === 'POST' || method === 'DELETE') headers['x-alter-stage-account'] = '1'
    if (typeof body === 'string') headers['content-type'] = 'application/json'
    if (genKey) headers['x-alter-stage-google-key'] = genKey
    return fetch(base + path, { method, headers, body })
  }
  const password = 'verified test password'
  async function sign(email: string, mode = 'register') {
    const response = await call(`/api/v1/account/${mode}`, 'POST', undefined, JSON.stringify({ email, password }))
    assert.equal(response.status, mode === 'login' ? 200 : 201)
    const cookie = response.headers.getSetCookie()[0]
    assert.ok(cookie)
    assert.ok(cookie.includes('HttpOnly'))
    assert.ok(cookie.includes('SameSite=Lax'))
    return cookie.split(';')[0]
  }
  const passwordInput = JSON.stringify({ email: 'creator-a@example.test', password })
  const noActionHeader = await fetch(base + '/api/v1/account/register', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: passwordInput,
  })
  assert.equal(noActionHeader.status, 403)
  const a = await sign('creator-a@example.test')
  assert.equal((await call('/api/v1/account/register', 'POST', undefined, passwordInput)).status, 409)
  assert.equal((await call('/api/v1/account/login', 'POST', undefined,
    JSON.stringify({ email: 'creator-a@example.test', password: 'wrong password' }))).status, 401)
  const b = await sign('creator-b@example.test')
  const voter = await sign('voter@example.test')
  const voterOtherDevice = await sign('VOTER@example.test', 'login')
  const creatorOtherDevice = await sign('creator-a@example.test', 'login')
  assert.ok(a && b && voter && voterOtherDevice && creatorOtherDevice)
  async function verify(address: string) {
    const token = verification.get(address)
    assert.ok(token)
    const response = await call('/api/v1/account/verify-email', 'POST', undefined, JSON.stringify({ token }))
    assert.equal(response.status, 200)
  }
  await verify('creator-b@example.test')
  const picture = new Blob([new Uint8Array(readFileSync(new URL('../public/stage.webp', import.meta.url)))], { type: 'image/webp' })
  const toForm = (id: string, artist: string, hz: number, photo = picture) => {
    const body = new FormData()
    body.set('id', id)
    body.set('artist', artist)
    body.set('title', `${artist} stage`)
    body.set('rights', 'confirmed')
    body.set('image', photo, 'avatar.webp')
    body.set('audio', new Blob([new Uint8Array(tone(hz))], { type: 'audio/wav' }), 'track.wav')
    return body
  }
  const uploads = studio + '/performances'
  const aId = randomUUID()
  const bId = randomUUID()
  assert.equal((await call(uploads, 'POST', a, toForm(randomUUID(), 'Invalid', 220, new Blob(['not an image'])))).status, 422)
  const generatedStage = { id: randomUUID(), prompt: 'Moonlit rooftop stage' }
  const stageGeneration = `${studio}/stages/generated`
  assert.equal((await call(stageGeneration, 'POST', a, JSON.stringify(generatedStage), googleKey)).status, 202)
  const { stage: hostStage } = await (await call(`${stageGeneration}/${generatedStage.id}`, 'GET', a)).json()
  assert.equal((await call(hostStage.image, 'GET', b)).status, 404)
  const hostPerformance = toForm(aId, 'Artist One', 220)
  hostPerformance.set('creative', JSON.stringify({ stage: { source: 'generated', id: generatedStage.id } }))
  const foreignStage = toForm(randomUUID(), 'Other artist', 220)
  foreignStage.set('creative', hostPerformance.get('creative')!)
  assert.equal((await call(uploads, 'POST', b, foreignStage)).status, 404)
  assert.equal((await call(uploads, 'POST', a, hostPerformance)).status, 201)
  assert.equal((await call(hostStage.image)).status, 200)
  const creative = studio + '/creative'
  const jobId = randomUUID()
  const generate = JSON.stringify({ id: jobId, prompt: '웨이브 헤어, 코발트 재킷', framing: 'full-body' })
  const initial = await (await call(creative, 'GET', b)).json()
  assert.equal((await call(creative + '/avatars/generate', 'POST', b, generate, googleKey)).status, 202)
  const batch = await (await call(`${creative}/avatars/jobs/${jobId}`, 'GET', b)).json()
  assert.equal(batch.state, 'complete')
  assert.equal(batch.batch.provider, 'google-gemini')
  assert.equal(batch.batch.candidates.length, 3)
  assert.equal(new Set(batch.batch.candidates.map((avatar: { identityRef: number }) => avatar.identityRef)).size, 3)
  assert.equal(batch.tokens, initial.tokens)
  assert.equal((await call(batch.batch.candidates[0].imageUrl, 'GET', a)).status, 404)
  assert.equal((await call(batch.batch.candidates[0].imageUrl, 'GET', b)).headers.get('content-type'), 'image/png')
  assert.equal((await (await call(creative + '/avatars/generate', 'POST', b, generate, googleKey)).json()).tokens, batch.tokens)
  const choose = JSON.stringify({ jobId, candidate: 0, name: 'Artist Two' })
  assert.equal((await call(creative + '/avatars/save', 'POST', a, choose)).status, 404)
  const avatar = await (await call(creative + '/avatars/save', 'POST', b, choose)).json()
  assert.equal(avatar.framing, 'full-body')
  const repeated = await (await call(creative + '/avatars/save', 'POST', b, choose)).json()
  assert.equal(repeated.id, avatar.id)
  assert.equal((await call(creative + '/avatars/save', 'POST', b, JSON.stringify({
    jobId, candidate: 1, name: 'Rejected extra',
  }))).status, 409)
  const song = await (await call(creative + '/music', 'POST', b, JSON.stringify({
    id: '00000000-0000-4000-8000-000000000001', prompt: '신스팝 야경', title: 'Synthetic Night', genre: 'Synth pop', bpm: 116, seconds: 8,
  }))).json()
  assert.equal(song.provider, 'magenta')
  assert.ok(new Set(song.melody).size > 3)
  assert.equal((await (await call(creative, 'GET', b)).json()).tokens, initial.tokens)
  const wavUrl = `${creative}/music/${song.id}/audio`
  assert.equal((await call(wavUrl, 'GET', a)).status, 404)
  const wav = await call(wavUrl, 'GET', b)
  assert.equal(wav.headers.get('content-type'), 'audio/wav')
  assert.equal(Buffer.from(await wav.arrayBuffer()).toString('ascii', 0, 4), 'RIFF')
  const legacyMotion = await (await call(creative + '/motion', 'POST', b, JSON.stringify({
    id: randomUUID(), prompt: '후렴 박자 강조', style: 'auto', bpm: song.bpm,
  }))).json()
  assert.equal(legacyMotion.style, 'pulse')
  const motionInput = JSON.stringify({ songId: song.id, genre: 'auto', bpm: 100 })
  assert.equal((await call(`${creative}/motion/recommend`, 'POST', a, motionInput)).status, 404)
  const selectedMotion = await call(`${creative}/motion/select`, 'POST', b, JSON.stringify({
    ...JSON.parse(motionInput), id: randomUUID(), candidate: 1,
  }))
  assert.equal(selectedMotion.status, 201)
  const motion = await selectedMotion.json()
  assert.equal(motion.bpm, song.bpm)
  const prepared = toForm(bId, 'Artist Two', 392)
  prepared.delete('image')
  prepared.delete('audio')
  prepared.set('creative', JSON.stringify({ avatar: { id: avatar.id, hair: 'wave', outfit: 'cobalt' },
    songId: song.id, motionId: motion.id, stage: { source: 'listing', id: 'aurora-vault' },
  }))
  assert.equal((await call(uploads, 'POST', b, prepared)).status, 403)
  const store = studio + '/stages'
  const listingForm = new FormData()
  const listingId = randomUUID()
  listingForm.set('id', listingId)
  listingForm.set('title', 'Community Garden')
  listingForm.set('rights', 'confirmed')
  listingForm.set('days', '9')
  listingForm.set('uses', '2')
  listingForm.set('image', picture, 'garden.webp')
  const published = await call(store + '/publish', 'POST', a, listingForm)
  assert.equal(published.status, 201, await published.clone().text())
  assert.equal((await call(`${store}/${listingId}/image`)).headers.get('content-type'), 'image/jpeg')
  const purchased = await (await call(store + '/buy', 'POST', b, JSON.stringify({ id: randomUUID(), listingId }))).json()
  assert.equal(purchased.entry.license.remaining, 2)
  prepared.set('creative', JSON.stringify({
    avatar: { id: avatar.id, hair: 'wave', outfit: 'cobalt' },
    songId: song.id, motionId: motion.id, stage: { source: 'listing', id: listingId },
  }))
  const registered = await call(uploads, 'POST', b, prepared)
  assert.equal(registered.status, 201, await registered.clone().text())
  const registration = await registered.json()
  assert.equal(registration.avatar.identityRef, avatar.identityRef)
  assert.equal(registration.avatar.outfit, 'cobalt')
  assert.equal(registration.avatar.framing, 'full-body')
  assert.equal(registration.trackProvider, 'magenta')
  assert.equal(registration.stage.title, 'Community Garden')
  assert.equal((await call(uploads, 'POST', b, prepared)).status, 201)
  const afterRegister = await (await call(store, 'GET', b)).json()
  assert.equal(afterRegister.listings.find((item: { id: string }) => item.id === listingId).license.remaining, 1)
  const generatedRestyle = await call(creative + '/avatars/style', 'POST', b, JSON.stringify({
    id: avatar.id, hair: 'straight', outfit: 'rose',
  }))
  assert.equal(generatedRestyle.status, 409)
  assert.equal((await generatedRestyle.json()).code, 'CREATIVE_GENERATED_STYLE_FIXED')
  const laterLibrary = await (await call(creative, 'GET', b)).json()
  assert.equal(laterLibrary.avatars[0].id, avatar.id)
  assert.equal(laterLibrary.avatars[0].imageUrl, avatar.imageUrl)
  const ownerId = (await (await call('/api/v1/account', 'GET', a)).json()).account.id
  const oldId = `studio-${randomUUID()}`
  db.prepare('UPDATE studio_performances SET owner_id = ? WHERE id = ?').run(oldId, aId)
  const oldToken = issueSession(db, { userId: oldId, role: 'viewer' }, now)
  const imported = await call('/api/v1/account/import-studio', 'POST', a, JSON.stringify({ token: oldToken }))
  assert.equal(imported.status, 200)
  assert.equal((await imported.json()).moved, 1)
  assert.equal(db.prepare('SELECT owner_id FROM studio_performances WHERE id = ?').get(aId)?.owner_id, ownerId)
  assert.equal((await call('/api/v1/account/import-studio', 'POST', b, JSON.stringify({ token: oldToken }))).status, 404)
  const otherDevice = await (await call(uploads, 'GET', creatorOtherDevice)).json()
  assert.equal(otherDevice[0].id, aId)
  assert.equal((await call(`${uploads}/${aId}/image`)).status, 404)
  const ownerImage = await call(`${uploads}/${aId}/image`, 'GET', creatorOtherDevice)
  assert.equal(ownerImage.status, 200)
  assert.equal(ownerImage.headers.get('content-type'), 'image/jpeg')
  assert.equal((await call(`${uploads}/${aId}/enter`, 'POST', b)).status, 404)
  const unverifiedEntry = await call(`${uploads}/${aId}/enter`, 'POST', a)
  assert.equal(unverifiedEntry.status, 403)
  assert.equal((await unverifiedEntry.json()).code, 'ACCOUNT_EMAIL_UNVERIFIED')
  await verify('creator-a@example.test')
  const queuedId = randomUUID()
  assert.equal((await call(uploads, 'POST', a, toForm(queuedId, 'Temporary Entry', 280))).status, 201)
  const temporary = await (await call(`${uploads}/${queuedId}/enter`, 'POST', a)).json()
  assert.equal(temporary.status, 'WAITING')
  assert.equal((await call(`${uploads}/${queuedId}`, 'DELETE', b)).status, 404)
  const withdrawn = await (await call(`${uploads}/${queuedId}/withdraw`, 'POST', a)).json()
  assert.equal(withdrawn.status, 'READY')
  assert.equal((await call(`${uploads}/${queuedId}/audio`, 'GET', a)).status, 200)
  assert.equal((await (await call(`${uploads}/${queuedId}/enter`, 'POST', a)).json()).status, 'WAITING')
  const dropped = await call(`${uploads}/${queuedId}/remove`, 'POST', a)
  assert.equal(dropped.status, 200)
  assert.deepEqual(await dropped.json(), { retained: false })
  assert.equal((await call(`${uploads}/${queuedId}/audio`, 'GET', a)).status, 404)
  assert.equal((await call(uploads, 'POST', a, toForm(queuedId, 'Temporary Entry', 280))).status, 409)
  const waiting = await (await call(`${uploads}/${aId}/open`, 'POST', a)).json()
  assert.equal(waiting.status, 'WAITING')
  assert.equal((await call(`${uploads}/${aId}/image`)).status, 404)
  assert.equal((await call('/stage-lobby')).status, 200)
  assert.equal((await call(studio + '/open-stages')).status, 401)
  assert.deepEqual(await (await call(studio + '/open-stages', 'GET', a)).json(), [])
  const openStages = await (await call(studio + '/open-stages', 'GET', b)).json()
  assert.equal(openStages[0].id, aId)
  assert.deepEqual(openStages[0].stage, hostStage)
  const anotherHost = await (await call(`${uploads}/${bId}/open`, 'POST', b)).json()
  assert.equal(anotherHost.status, 'WAITING')
  await call(`${uploads}/${bId}/withdraw`, 'POST', b)
  const closed = await call(`${uploads}/${bId}/join`, 'POST', b, JSON.stringify({ hostId: queuedId }))
  assert.equal(closed.status, 409)
  assert.equal((await closed.json()).code, 'STUDIO_STAGE_CLOSED')

  const copyForShowcase = (source: string, name: string) => {
    const id = randomUUID()
    db.prepare(`
      INSERT INTO studio_performances (id, owner_id, artist_name, title, duration_ms, image, audio,
        audio_sha, analysis_json, created_at)
      SELECT ?, ?, ?, title, duration_ms, image, audio, audio_sha, analysis_json, created_at
      FROM studio_performances WHERE id = ?
    `).run(id, 'showcase-fixture-' + name, name, source)
    return id
  }
  const samples = createStudio(db, createMatchService(db, () => now), () => now)
  const showcase = samples.createShowcase(copyForShowcase(aId, 'Aurora'), copyForShowcase(bId, 'Nova'))
  const simulate = await call(`${uploads}/${aId}/practice`, 'POST', a)
  assert.equal(simulate.status, 200)
  const trial = await simulate.json()
  const privateRoom = `${studio}/contests/${trial.matchId}`
  assert.equal((await call(privateRoom)).status, 404)
  assert.equal((await call(`/matches/${trial.matchId}`, 'GET', b)).status, 404)
  assert.equal((await call(`/api/v1/matches/${trial.matchId}`, 'GET', b)).status, 404)
  const practice = await (await call(privateRoom, 'GET', a)).json()
  assert.equal(practice.practice, true)
  assert.equal(practice.match.rules.audienceWeightBps, 0)
  assert.deepEqual(practice.stage, hostStage)
  assert.deepEqual(practice.performances.map((performance: { artist: string }) => performance.artist), ['Artist One', 'Nova'])
  const practiceMedia = `${uploads}/${practice.performances[0].id}/audio`
  assert.equal((await call(practiceMedia)).status, 404)
  assert.equal((await call(practiceMedia, 'GET', a)).status, 200)
  const library = await (await call(uploads, 'GET', a)).json()
  assert.deepEqual(library.map((performance: { id: string }) => performance.id), [aId])
  assert.equal(library[0].status, 'WAITING')
  assert.equal(library[0].practiceId, trial.matchId)
  assert.equal((await (await call(`${uploads}/${aId}/practice`, 'POST', a)).json()).matchId, trial.matchId)
  const publicRooms = await (await call(studio + '/contests')).json()
  assert.deepEqual(publicRooms.map((room: { match: { id: string } }) => room.match.id), [showcase])
  assert.equal((await call(`/api/v1/matches/${trial.matchId}/ballots`, 'POST', a, '{"slot":1}')).status, 409)
  now = Date.parse(practice.opensAt) + 1001
  const practiceFinal = await (await call(privateRoom, 'GET', a)).json()
  assert.equal(practiceFinal.match.state, 'FINAL')
  assert.equal(practiceFinal.match.result.totalVotes, 0)
  assert.match(await (await call(`/matches/${trial.matchId}`, 'GET', a)).text(), /내 가상 매칭 · AI 심사 100%/)

  const samplePath = `${uploads}/${aId}/sample-practice`
  const sampleBody = (stageId: string) => JSON.stringify({ stageId })
  assert.equal((await call(samplePath, 'POST', undefined, sampleBody('garden'))).status, 401)
  assert.equal((await call(samplePath, 'POST', b, sampleBody('garden'))).status, 404)
  assert.equal((await call(samplePath, 'POST', a, sampleBody('unknown'))).status, 400)
  const sampleIds = new Set([trial.matchId])
  const sampleRooms = []
  for (const stageId of ['rooftop', 'desert', 'garden', 'aurora-vault']) {
    const response = await call(samplePath, 'POST', a, sampleBody(stageId))
    assert.equal(response.status, 200)
    const { matchId } = await response.json()
    assert.ok(!sampleIds.has(matchId))
    sampleIds.add(matchId)
    const path = `${studio}/contests/${matchId}`
    const view = await (await call(path, 'GET', a)).json()
    assert.equal(view.sampleStage, true)
    assert.equal(view.stage.id, stageId)
    assert.equal(view.match.rules.audienceWeightBps, 5000)
    assert.deepEqual(view.simulatedAudience, { received: 0, total: 10 })
    assert.deepEqual(view.match.entries.map((entry: { sceneVersion: string }) => entry.sceneVersion),
      [`stage-v1-${stageId}-natural`, `stage-v1-${stageId}-natural`])
    assert.equal((await call(path, 'GET', b)).status, 404)
    const retry = await (await call(samplePath, 'POST', a, sampleBody(stageId))).json()
    assert.equal(retry.matchId, matchId)
    sampleRooms.push({ path, matchId, opensAt: view.opensAt })
  }
  const afterSamples = await (await call(uploads, 'GET', a)).json()
  assert.equal(afterSamples[0].status, 'WAITING')
  assert.deepEqual(afterSamples[0].stage, hostStage)
  assert.equal(afterSamples[0].practiceId, trial.matchId)
  assert.equal((await (await call(studio + '/contests')).json()).length, 1)
  const sampleOpensAt = Math.max(...sampleRooms.map(({ opensAt }) => Date.parse(opensAt)))
  now = sampleOpensAt + 2100
  const firstSample = sampleRooms[0]
  assert.ok(firstSample)
  for (const response of await Promise.all([call(firstSample.path, 'GET', a), call(firstSample.path, 'GET', a)])) {
    const view = await response.json()
    assert.equal(view.match.state, 'VOTING')
    assert.deepEqual(view.simulatedAudience, { received: 3, total: 10 })
  }
  const fakeVote = await call(`/api/v1/matches/${firstSample.matchId}/ballots`, 'POST', a, '{"slot":1}')
  assert.equal(fakeVote.status, 409)
  assert.equal((await fakeVote.json()).code, 'STUDIO_PRACTICE_NO_BALLOTS')
  now = sampleOpensAt + 8000
  for (const { path, matchId } of sampleRooms) {
    const view = await (await call(path, 'GET', a)).json()
    assert.equal(view.match.state, 'FINAL')
    assert.equal(view.match.result.totalVotes, 10)
    assert.deepEqual(view.match.result.slots.map((slot: { votes: number }) => slot.votes), [6, 4])
    assert.deepEqual(view.match.result.slots.map((slot: { breakdown: { audienceContributionBps: number } }) =>
      slot.breakdown.audienceContributionBps), [3000, 2000])
    for (const { scoreBps, breakdown } of view.match.result.slots) {
      assert.equal(breakdown.judgingContributionBps, Math.round(breakdown.judgeScoreBps / 2))
      assert.equal(scoreBps, breakdown.judgingContributionBps + breakdown.audienceContributionBps)
    }
    assert.equal(view.match.result.judging.assessments[0].criteria.length, 3)
    const resultPage = await (await call(`/matches/${matchId}`, 'GET', a)).text()
    assert.match(resultPage, /가상 관객 투표 10표 · AI 심사 50% · 가상 관객 50%/)
    assert.match(resultPage, /가상 관객 득표율 60% × 50%/)
    assert.match(resultPage, /멜로디 선명도/)
  }

  const join = JSON.stringify({ hostId: aId })
  const paired = await (await call(`${uploads}/${bId}/join`, 'POST', b, join)).json()
  assert.equal(paired.status, 'MATCHED')
  const id = paired.matchId
  assert.equal((await (await call(`${uploads}/${bId}/join`, 'POST', b, join)).json()).matchId, id)
  assert.deepEqual(await (await call(studio + '/open-stages', 'GET', b)).json(), [])
  const room = `${studio}/contests/${id}`
  const current = await (await call(room)).json()
  assert.equal(current.match.state, 'PERFORMING')
  assert.equal(current.match.judging.source, 'ai')
  assert.equal(current.match.judging.assessments, undefined)
  assert.deepEqual(current.performances.map((entry: { id: string }) => entry.id), [aId, bId])
  const playback = await call(`${uploads}/${bId}/audio`)
  assert.equal(playback.headers.get('content-type'), 'audio/mpeg')
  assert.equal(current.performances[1].avatar.outfit, 'cobalt')
  assert.equal(current.performances[1].musicGenre, 'Synth pop')
  assert.equal(current.performances[1].musicBpm, 116)
  assert.equal(current.performances[1].motion.style, 'pulse')
  assert.equal(current.performances[1].motion.fullBody, true)
  assert.equal(current.performances[1].motion.title, motion.title)
  assert.equal(current.hostArtist, 'Artist One')
  assert.deepEqual(current.stage, openStages[0].stage)
  assert.deepEqual(current.match.entries.map((entry: { sceneVersion: string }) => entry.sceneVersion), Array(2).fill(`stage-v1-${hostStage.id}-natural`))
  assert.equal(current.performances[1].stage, undefined)
  const guestLibrary = await (await call(uploads, 'GET', b)).json()
  assert.equal(guestLibrary[0].stage.id, listingId)
  const afterJoin = await (await call(store, 'GET', b)).json()
  assert.equal(afterJoin.listings.find((item: { id: string }) => item.id === listingId).license.remaining, 1)
  assert.ok((await playback.arrayBuffer()).byteLength > 1000)
  const inputs = `/api/v1/matches/${id}/ballots`
  assert.equal((await call(inputs, 'POST', voter, '{"slot":2}')).status, 403)
  now = Date.parse(current.opensAt)
  const unverifiedVote = await call(inputs, 'POST', voter, '{"slot":2}')
  assert.equal(unverifiedVote.status, 403)
  assert.equal((await unverifiedVote.json()).code, 'ACCOUNT_EMAIL_UNVERIFIED')
  await verify('voter@example.test')
  assert.equal((await call(inputs, 'POST', a, '{"slot":2}')).status, 403)
  assert.equal((await call(inputs, 'POST', voter, '{"slot":2}')).status, 201)
  assert.equal((await call(inputs, 'POST', voterOtherDevice, '{"slot":2}')).status, 200)
  assert.equal((await call(inputs, 'POST', voterOtherDevice, '{"slot":1}')).status, 409)
  assert.equal((await call(inputs, 'POST', undefined, '{"slot":1}')).status, 401)
  const logout = await call('/api/v1/account/logout', 'POST', voter)
  assert.equal(logout.status, 200)
  assert.equal((await call(inputs + '/me', 'GET', voter)).status, 401)
  assert.equal((await (await call(inputs + '/me', 'GET', voterOtherDevice)).json()).ballot.slot, 2)
  now += 300_001
  const final = await (await call(room)).json()
  assert.equal(final.match.state, 'FINAL')
  assert.equal(final.match.result.totalVotes, 1)
  const history = await (await call(uploads, 'GET', creatorOtherDevice)).json()
  assert.equal(history[0].outcome, 'LOSS')
  assert.equal(history[0].matchId, id)
  assert.equal(final.match.result.judging.rubricVersion, 'studio-audio-rubric-v1')
  assert.equal(final.match.result.judging.assessments[0].criteria.length, 3)
  assert.equal(final.match.result.slots[1].breakdown.audienceContributionBps, 5000)
  const html = await (await call(`/matches/${id}`)).text()
  assert.match(html, /멜로디 선명도/)
  assert.match(html, /득표율 100% × 50%/)
  const kept = await call(`${uploads}/${bId}`, 'DELETE', b)
  assert.deepEqual(await kept.json(), { retained: true })
  assert.deepEqual(await (await call(uploads, 'GET', b)).json(), [])
  assert.equal((await call(`${uploads}/${bId}/image`)).status, 200)
  const archive = await (await call(room, 'GET', b)).json()
  assert.equal(archive.viewerIsParticipant, true)
  assert.equal(archive.match.result.totalVotes, 1)
  assert.deepEqual(archive.stage, hostStage)
})

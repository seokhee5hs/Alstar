import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { createApi } from '../src/api.ts'
import { openDatabase } from '../src/db.ts'
import { createGoogleGeneration } from '../src/google-generation.ts'

const key = 'example_google_key_for_tests_only'
const base = '/api/v1/studio/creative'
const ffmpegReady = (() => { try { execFileSync('ffmpeg', ['-version']); return true } catch { return false } })()

test('Google generation uses the temporary key only upstream and saves reusable media', { skip: !ffmpegReady }, async t => {
  const photo = readFileSync(new URL('../public/avatars/0-wave-noir.webp', import.meta.url))
  const music = readFileSync(new URL('../public/show.mp3', import.meta.url))
  const calls: string[] = []
  const musicPrompts: string[] = []
  const google = createGoogleGeneration(async (url, init) => {
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/interactions')
    assert.equal(new Headers(init?.headers).get('x-goog-api-key'), key)
    assert.equal(init?.redirect, 'error')
    const body = JSON.parse(String(init?.body))
    assert.equal(body.store, false)
    assert.ok(!String(init?.body).includes(key))
    if (body.input.includes('moonlit stage')) assert.equal(body.response_format.aspect_ratio, '16:9')
    if (body.input.includes('a fictional singer in violet')) {
      assert.equal(body.response_format.aspect_ratio, '3:4')
      assert.match(body.input, /soles of both shoes/)
    }
    calls.push(body.model)
    if (body.model === 'lyria-3-clip-preview') musicPrompts.push(body.input)
    const output = body.model === 'gemini-3.1-flash-image'
      ? { type: 'image', mime_type: 'image/webp', data: photo.toString('base64') }
      : { type: 'audio', mime_type: 'audio/mpeg', data: music.toString('base64') }
    return Response.json({ status: 'completed', steps: [{ type: 'model_output', content: [output] }] })
  })
  const database = openDatabase(':memory:')
  const server = createApi(database, Date.now, undefined, false, true, undefined, undefined, google)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()))
    database.close()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const root = `http://127.0.0.1:${address.port}`
  let cookie = ''
  function call(path: string, data?: object, token?: string) {
    const headers: Record<string, string> = { cookie }
    if (data) Object.assign(headers, { 'content-type': 'application/json', 'x-alter-stage-account': '1' })
    if (token) headers['x-alter-stage-google-key'] = token
    return fetch(root + path, { method: data ? 'POST' : 'GET', headers, body: data ? JSON.stringify(data) : undefined })
  }
  async function finished(path: string) {
    for (let attempts = 0; attempts < 75; attempts++) {
      const response = await call(path)
      assert.equal(response.status, 200)
      const job = await response.json()
      assert.notEqual(job.state, 'failed', job.code)
      if (job.state === 'complete') return job
      await delay(80)
    }
    assert.fail('Generation did not finish')
  }
  const signup = await call('/api/v1/account/register', { email: 'google-test@example.test', password: 'strong test password' })
  assert.equal(signup.status, 201)
  cookie = signup.headers.getSetCookie()[0]!.split(';')[0]!
  const avatar = { id: randomUUID(), prompt: 'a fictional singer in violet', framing: 'full-body' }
  const missingKey = await call(base + '/avatars/generate', avatar)
  assert.equal(missingKey.status, 400)
  assert.equal((await missingKey.json()).code, 'CREATIVE_GOOGLE_KEY_REQUIRED')
  assert.deepEqual(calls, [])
  assert.equal((await call(base + '/avatars/generate', avatar, 'invalid')).status, 400)
  const started = await call(base + '/avatars/generate', avatar, key)
  assert.equal(started.status, 202)
  assert.deepEqual(await started.json(), { state: 'generating', id: avatar.id, completed: 0 })
  const { batch } = await finished(`${base}/avatars/jobs/${avatar.id}`)
  assert.equal(batch.provider, 'google-gemini')
  assert.equal(batch.framing, 'full-body')
  assert.equal(batch.candidates.length, 3)
  assert.equal((await call(batch.candidates[0].imageUrl)).headers.get('content-type'), 'image/png')
  assert.equal((await call(base + '/avatars/generate', avatar, key)).status, 200)
  const stagePath = '/api/v1/studio/stages/generated'
  const stageRequest = { id: randomUUID(), prompt: 'moonlit stage' }
  assert.equal((await call(stagePath, stageRequest)).status, 400)
  assert.equal((await call(stagePath, stageRequest, key)).status, 202)
  const { stage } = await finished(`${stagePath}/${stageRequest.id}`)
  assert.equal(stage.source, 'generated')
  assert.equal((await fetch(root + stage.image)).status, 404)
  const background = await call(stage.image)
  assert.equal(background.headers.get('content-type'), 'image/jpeg')
  assert.equal(Buffer.from(await background.arrayBuffer()).readUInt16BE(0), 0xffd8)
  assert.equal((await call(stagePath, stageRequest, key)).status, 200)
  assert.deepEqual((await (await call('/api/v1/studio/stages')).json()).generated, [stage])
  const request = { id: randomUUID(), title: 'Sample', prompt: 'an energetic instrumental', genre: 'Synth pop', bpm: 115, seconds: 10 }
  assert.equal((await call(base + '/music', request, key)).status, 202)
  const { song } = await finished(`${base}/music/${request.id}/job`)
  assert.equal(song.provider, 'google-lyria')
  const audio = await call(`${base}/music/${request.id}/audio`)
  assert.equal(audio.headers.get('content-type'), 'audio/mpeg')
  assert.ok((await audio.arrayBuffer()).byteLength > 1000)
  const extraGenres = [
    ['Korean trot', '한국 트로트', 'two-beat pulse', 'trot'],
    ['Hip-hop', '힙합', 'syncopated hi-hats', 'hiphop'],
    ['Reggae', '레게', 'one-drop groove', 'reggae'],
  ] as const
  for (const [genre, label, guidance, motionGenre] of extraGenres) {
    const track = { ...request, id: randomUUID(), genre }
    const unavailable = await call(base + '/music', track)
    assert.equal(unavailable.status, 400)
    assert.equal((await unavailable.json()).code, 'CREATIVE_MUSIC_GENRE_REQUIRES_GOOGLE')
    assert.equal((await call(base + '/music', track, key)).status, 202)
    const saved = await finished(`${base}/music/${track.id}/job`)
    assert.equal(saved.song.genre, genre)
    assert.ok(musicPrompts.at(-1)?.includes(guidance))
    const library = await (await call(base)).json()
    assert.deepEqual(library.musicGenres.find((item: { id: string }) => item.id === genre), { id: genre, label, local: false })
    const motionRequest = { songId: track.id, genre: 'auto', bpm: 80 }
    const response = await call(`${base}/motion/recommend`, motionRequest)
    assert.equal(response.status, 200)
    const motion = await response.json()
    assert.equal(motion.genre, motionGenre)
    assert.equal(motion.bpm, track.bpm)
    assert.equal(motion.candidates.length, 4)
    assert.ok(motion.candidates.every((item: { fullBody: boolean }) => item.fullBody))
    assert.equal(new Set(motion.candidates.map((item: { shot: string }) => item.shot)).size, 4)
    if (genre === 'Reggae') {
      const override = await (await call(`${base}/motion/recommend`, { ...motionRequest, genre: 'hiphop' })).json()
      assert.equal(override.label, '힙합')
      assert.equal(override.bpm, track.bpm)
      const select = { ...motionRequest, id: randomUUID(), candidate: 2 }
      const selected = await call(`${base}/motion/select`, select)
      assert.equal(selected.status, 201)
      const savedMotion = await selected.json()
      assert.equal(savedMotion.title, motion.candidates[2].title)
      const refreshed = await (await call(base)).json()
      assert.deepEqual(refreshed.motions.find((item: { id: string }) => item.id === select.id), savedMotion)
    }
  }
  assert.deepEqual(calls, [...Array<string>(4).fill('gemini-3.1-flash-image'), ...Array<string>(4).fill('lyria-3-clip-preview')])
  const rows = JSON.stringify(database.prepare('SELECT result_json FROM studio_creative_jobs').all())
  assert.ok(!rows.includes(key))
})

test('Google quota errors never include provider response content', async () => {
  const google = createGoogleGeneration(async () => new Response(key, { status: 429 }))
  await assert.rejects(google.song(key, 'test', 10), { code: 'CREATIVE_GOOGLE_QUOTA' })
})

test('Google generation distinguishes zero model quota from a retryable limit', async () => {
  const retry = { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '14s' }
  const cases = [
    [{ message: 'Quota exceeded, limit: 0, model: example-image', details: [retry] }, 'CREATIVE_GOOGLE_QUOTA_ZERO'],
    [{ details: [{ violations: [{ quotaValue: '0' }] }] }, 'CREATIVE_GOOGLE_QUOTA_ZERO'],
    [{ message: 'Quota exceeded, limit: 10', details: [retry] }, 'CREATIVE_GOOGLE_RATE_LIMIT'],
    [{ message: 'Quota exceeded' }, 'CREATIVE_GOOGLE_QUOTA'],
  ] as const
  for (const [error, code] of cases) {
    const google = createGoogleGeneration(async () => Response.json([{ error }], { status: 429 }))
    await assert.rejects(google.avatars(key, 'test'), { code })
    await assert.rejects(google.song(key, 'test', 10), { code })
  }
})

test('Google invalid-key errors are distinguished from other invalid requests', async () => {
  const invalid = createGoogleGeneration(async () => Response.json([
    { error: { details: [{ reason: 'API_KEY_INVALID' }] } },
  ], { status: 400 }))
  const rejected = createGoogleGeneration(async () => Response.json({ error: {} }, { status: 400 }))
  await assert.rejects(invalid.avatars(key, 'test'), { code: 'CREATIVE_GOOGLE_KEY_REJECTED' })
  await assert.rejects(rejected.avatars(key, 'test'), { code: 'CREATIVE_GOOGLE_REQUEST' })
})

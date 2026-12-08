import { execFile } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { createApi } from '../src/api.ts'
import { openDatabase } from '../src/db.ts'
import { createMatchService } from '../src/matches.ts'
import { createStudio } from '../src/studio.ts'

const run = promisify(execFile)
const project = fileURLToPath(new URL('../', import.meta.url))
const db = openDatabase()
let now = Date.now() - 10 * 60_000
const clock = () => now
const studio = createStudio(db, createMatchService(db, clock), clock)
const latest = studio.showcaseId()
const priorStages = latest ? studio.contest(latest).performances.map(item => item.stage?.id) : []
const existing = latest && priorStages.length === 2 && priorStages.every(Boolean) && priorStages[0] !== priorStages[1] ? latest : undefined
if (existing) {
  console.log(`/arena/${existing}`)
  db.close()
} else {
  const server = createApi(db, clock, undefined, false, true)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address !== 'object') throw new Error('Temporary showcase server unavailable')
  const origin = `http://127.0.0.1:${address.port}`
  const directory = await mkdtemp(join(tmpdir(), 'alter-stage-showcase-'))

  async function post(path: string, body: FormData | Record<string, string | number>, cookie?: string) {
    const headers: Record<string, string> = { 'x-alter-stage-account': '1' }
    if (cookie) headers.cookie = cookie
    if (!(body instanceof FormData)) headers['content-type'] = 'application/json'
    const response = await fetch(origin + path, {
      method: 'POST', headers, body: body instanceof FormData ? body : JSON.stringify(body),
    })
    if (!response.ok) {
      const error = await response.json()
      throw new Error(`Showcase ${response.status}: ${error.code}`)
    }
    return response
  }

  async function fictionalAccount() {
    const response = await post('/api/v1/account/register', {
      email: `showcase-${randomUUID()}@example.invalid`,
      password: randomBytes(24).toString('base64url'),
    })
    const { account } = await response.json()
    // Synthetic accounts cannot receive mail. Only these isolated showcase identities are marked as fixtures.
    db.prepare('UPDATE accounts SET email_verified_at = ? WHERE id = ?').run(now, account.id)
    const cookie = response.headers.getSetCookie()[0]?.split(';')[0]
    if (!cookie) throw new Error('Showcase login session unavailable')
    return cookie
  }

  async function register(artist: string, title: string, column: number, audioStart: string, stage: string, movement: string) {
    const image = join(directory, `${column}.jpg`)
    const audio = join(directory, `${column}.wav`)
    await run('ffmpeg', ['-v', 'error', '-threads', '1', '-i', join(project, 'public/performers.webp'),
      '-vf', `crop=512:1024:${512 * column}:0`, '-frames:v', '1', image])
    await run('ffmpeg', ['-v', 'error', '-ss', audioStart, '-i', join(project, 'public/show.mp3'),
      '-t', '9.5', '-c:a', 'pcm_s16le', audio])
    const id = randomUUID()
    const form = new FormData()
    form.set('id', id)
    form.set('artist', artist)
    form.set('title', title)
    form.set('rights', 'confirmed')
    form.set('image', new Blob([new Uint8Array(await readFile(image))]), 'avatar.jpg')
    form.set('audio', new Blob([new Uint8Array(await readFile(audio))]), 'performance.wav')
    const session = await fictionalAccount()
    const motionId = randomUUID()
    await post('/api/v1/studio/creative/motion', {
      id: motionId, prompt: '시연 공연 안무', style: movement, bpm: 120,
    }, session)
    form.set('creative', JSON.stringify({ stage: { source: 'preset', id: stage, lighting: 'natural' }, motionId }))
    await post('/api/v1/studio/performances', form, session)
    return id
  }

  try {
    const first = await register('Aurora', 'Neon Heart', 1, '8.22', 'rooftop', 'pulse')
    const second = await register('Nova', 'Gravity', 2, '18.22', 'desert', 'glide')
    const id = studio.createShowcase(first, second)
    const current = studio.contest(id)
    now = Date.parse(current.opensAt)
    const ballots = `/api/v1/matches/${id}/ballots`
    for (const slot of [1, 2, 2]) await post(ballots, { slot }, await fictionalAccount())
    now += 300_000
    const result = studio.contest(id).match.result
    if (!result || result.totalVotes !== 3 || result.judging?.source !== 'ai') {
      throw new Error('Showcase did not finalize')
    }
    console.log(`/arena/${id}`)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
    db.close()
  }
}

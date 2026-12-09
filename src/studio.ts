import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { z } from 'zod'
import { writeTransaction } from './db.ts'
import { createCreative, creativeSelection } from './creative.ts'
import { createStages } from './stages.ts'
import { assessment, DomainError, matchInput, recordedRubric } from './domain.ts'
import type { Actor } from './domain.ts'
import type { createMatchService } from './matches.ts'

const run = promisify(execFile)
const project = fileURLToPath(new URL('../', import.meta.url))
const imageLimit = 3 * 1024 * 1024
const audioLimit = 12 * 1024 * 1024
const bodyLimit = imageLimit + audioLimit + 16_384
const uploadLimit = 10
const contestVoteSeconds = 300
const sampleVoteIntervalMs = 700
const sampleBallots = [1, 2, 1, 1, 2, 1, 2, 1, 2, 1] as const
const contestRules = {
  official: { version: 'studio-50-50-v1', voteSeconds: contestVoteSeconds, audienceWeightBps: 5000 },
  practice: { version: 'studio-practice-ai-v1', voteSeconds: 1, audienceWeightBps: 0 },
  sample: { version: 'studio-sample-50-50-v1', voteSeconds: 8, audienceWeightBps: 5000 },
}
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const metadata = z.strictObject({
  id: z.uuid(),
  artist: z.string().trim().min(1).max(48),
  title: z.string().trim().min(1).max(80),
  rights: z.literal('confirmed'),
})
const analysis = assessment.omit({ performanceVersion: true }).extend({
  durationMs: z.number().int().min(5000).max(60_000),
  estimatedBpm: z.number().int().min(72).max(150).nullish(),
  chorusAtMs: z.number().int().min(0).max(60_000).nullish(),
  modelSha256: digest,
  audioSha256: digest,
  scoreBps: z.number().int().min(0).max(10_000),
})
const validationCodes = z.enum([
  'STUDIO_IMAGE_FORMAT', 'STUDIO_IMAGE_DIMENSIONS', 'STUDIO_AUDIO_FORMAT',
  'STUDIO_AUDIO_DURATION', 'STUDIO_AUDIO_SILENT', 'STUDIO_AUDIO_NO_MELODY',
])
type Analysis = z.infer<typeof analysis>
type Practice = {
  match_id: string
  original_id: string
  participant_copy_id: string
  opponent_copy_id: string
  opponent_original_id: string
  sample_stage_id: string
  simulated_audience: number
}

type PerformanceRow = {
  id: string
  owner_id: string
  artist_name: string
  title: string
  duration_ms: number
  audio_sha: string
  analysis_json: string
  match_id: string | null
  entered_at: number | null
  slot: number | null
  creative_json: string | null
}
const columns = `p.id, p.owner_id, p.artist_name, p.title, p.duration_ms, p.audio_sha, p.analysis_json,
  e.match_id, e.entered_at, e.slot,
  (SELECT snapshot_json FROM studio_performance_creative c WHERE c.performance_id = p.id) AS creative_json`
const operator: Actor = { userId: 'studio-system', role: 'operator' }
const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')

async function readUpload(request: IncomingMessage) {
  const type = request.headers['content-type']
  if (!type?.toLowerCase().startsWith('multipart/form-data;')) throw new DomainError(415, 'STUDIO_MULTIPART')
  if (Number(request.headers['content-length']) > bodyLimit) {
    request.resume()
    throw new DomainError(413, 'STUDIO_FILE_TOO_LARGE')
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > bodyLimit) {
      request.resume()
      throw new DomainError(413, 'STUDIO_FILE_TOO_LARGE')
    }
    chunks.push(chunk)
  }
  let form: FormData
  try {
    form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': type } }).formData()
  } catch {
    throw new DomainError(400, 'STUDIO_MULTIPART')
  }
  const info = metadata.parse({
    id: form.get('id'), artist: form.get('artist'), title: form.get('title'), rights: form.get('rights'),
  })
  const readFileField = (key: string) => {
    const value = form.get(key)
    return value instanceof File && value.size ? value : undefined
  }
  const image = readFileField('image')
  const audio = readFileField('audio')
  const selection = form.get('creative')
  let parsed: unknown = {}
  if (selection !== null) {
    try {
      if (typeof selection !== 'string' || selection.length > 2048) throw new Error('Invalid creative selection')
      parsed = JSON.parse(selection)
    } catch {
      throw new DomainError(400, 'INVALID_INPUT')
    }
  }
  const creative = creativeSelection.parse(parsed)
  if ((!image && !creative.avatar) || (!audio && !creative.songId)) {
    throw new DomainError(400, 'STUDIO_MEDIA_REQUIRED')
  }
  if ((image?.size ?? 0) > imageLimit || (audio?.size ?? 0) > audioLimit) throw new DomainError(413, 'STUDIO_FILE_TOO_LARGE')
  return { ...info, image, audio, creative }
}

async function prepare(image: File, audio: File) {
  const directory = await mkdtemp(join(tmpdir(), 'alter-stage-studio-'))
  try {
    await Promise.all([
      image.arrayBuffer().then(input => writeFile(join(directory, 'image'), Buffer.from(input))),
      audio.arrayBuffer().then(input => writeFile(join(directory, 'audio'), Buffer.from(input))),
    ])
    let output
    try {
      output = await run(process.env.ALTER_STAGE_STUDIO_PYTHON ?? join(project, 'data/studio-model/env/bin/python'), [
        join(project, 'scripts/prepare-performance.py'), directory,
      ], {
        env: {
          ...process.env,
          OPENBLAS_NUM_THREADS: '2',
          ALTER_STAGE_CREPE_WEIGHTS: process.env.ALTER_STAGE_CREPE_WEIGHTS ?? join(project, 'data/studio-model/model-tiny.h5'),
        },
        timeout: 45_000,
        maxBuffer: 32_768,
      })
    } catch (error) {
      console.error('Studio media worker failed:', error instanceof Error ? error.name : 'unknown error')
      throw new DomainError(503, 'STUDIO_ANALYSIS_UNAVAILABLE')
    }
    const decoded: unknown = JSON.parse(output.stdout)
    const rejected = z.object({ error: validationCodes }).safeParse(decoded)
    if (rejected.success) throw new DomainError(422, rejected.data.error)
    const report = analysis.parse(decoded)
    const [photo, recording] = await Promise.all([
      readFile(join(directory, 'avatar.jpg')), readFile(join(directory, 'recording.mp3')),
    ])
    if (hash(recording) !== report.audioSha256) throw new DomainError(503, 'STUDIO_ANALYSIS_UNAVAILABLE')
    return { photo, recording, report }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

type Snapshot = Awaited<ReturnType<ReturnType<typeof createCreative>['resolvePerformance']>>['snapshot'] & {
  stage?: ReturnType<ReturnType<typeof createStages>['resolve']>
}

function creativeSnapshot(row: PerformanceRow): Snapshot | undefined {
  return row.creative_json ? JSON.parse(row.creative_json) as Snapshot : undefined
}

function summary(row: PerformanceRow) {
  const snapshot = creativeSnapshot(row)
  const motion = snapshot?.motion
  const audioAnalysis = JSON.parse(row.analysis_json) as Analysis
  return {
    id: row.id, artist: row.artist_name, title: row.title, durationMs: row.duration_ms,
    avatar: snapshot?.avatar,
    trackProvider: snapshot?.song?.provider,
    musicGenre: snapshot?.song?.genre,
    musicBpm: snapshot?.song?.bpm ?? audioAnalysis.estimatedBpm ?? undefined,
    chorusAtMs: audioAnalysis.chorusAtMs ?? undefined,
    stage: snapshot?.stage,
    motion: motion ? { title: motion.title, fullBody: motion.fullBody, style: motion.style, bpm: motion.bpm, periodMs: motion.periodMs, keyframes: motion.keyframes } : undefined,
    matchId: row.match_id, status: row.match_id ? 'MATCHED' : row.entered_at === null ? 'READY' : 'WAITING',
  }
}

function matchEntry(row: PerformanceRow, sceneVersion: string) {
  const snapshot = creativeSnapshot(row)
  const avatar = snapshot?.avatar
  return {
    artistId: row.id,
    ownerId: row.owner_id,
    name: row.artist_name,
    performanceVersion: `studio-${row.id}`,
    avatarVersion: avatar ? `studio-${avatar.id}-${avatar.hair}-${avatar.outfit}` : `studio-${row.id}-photo`,
    songVersion: `studio-${row.audio_sha}`,
    choreographyVersion: snapshot?.motion ? `studio-motion-${snapshot.motion.id}` : 'studio-photo-motion-v1',
    sceneVersion,
  }
}

export function createStudio(db: DatabaseSync, matches: ReturnType<typeof createMatchService>, clock: () => number, creative = createCreative(db, clock), stages = createStages(db, clock)) {
  let working = 0

  function find(id: string): PerformanceRow | undefined {
    return db.prepare(`
      SELECT ${columns} FROM studio_performances p LEFT JOIN studio_entries e ON e.performance_id = p.id
      WHERE p.id = ?
    `).get(id) as PerformanceRow | undefined
  }

  function removed(id: string) {
    return db.prepare('SELECT owner_id, retained FROM studio_removed_performances WHERE performance_id = ?')
      .get(id) as { owner_id: string; retained: number } | undefined
  }

  function own(id: string, actor: Actor) {
    const row = find(id)
    if (!row || row.owner_id !== actor.userId || (row.match_id && practiceMatch(row.match_id))) throw new DomainError(404, 'STUDIO_PERFORMANCE_NOT_FOUND')
    return row
  }

  function requireCapacity(actor: Actor) {
    const count = db.prepare(`SELECT count(*) AS count FROM studio_performances p WHERE owner_id = ?
      AND NOT EXISTS (SELECT 1 FROM studio_practice_matches q WHERE q.participant_copy_id = p.id)`)
      .get(actor.userId)?.count as number
    if (count >= uploadLimit) throw new DomainError(409, 'STUDIO_UPLOAD_LIMIT')
  }

  function pair(first: PerformanceRow, second: PerformanceRow, now: number, mode: keyof typeof contestRules = 'official') {
    const practice = mode !== 'official'
    const stage = creativeSnapshot(first)?.stage
    const scene = stage ? `stage-v1-${stage.id}-${stage.lighting}` : 'studio-2d-v1'
    const entries = [matchEntry(first, scene), matchEntry(second, scene)] as const
    const a = analysis.parse(JSON.parse(first.analysis_json))
    const b = analysis.parse(JSON.parse(second.analysis_json))
    if (a.modelSha256 !== b.modelSha256 || a.audioSha256 !== first.audio_sha || b.audioSha256 !== second.audio_sha) {
      throw new DomainError(503, 'STUDIO_ANALYSIS_UNAVAILABLE')
    }
    const sourceHash = hash(`${a.audioSha256}:${b.audioSha256}`)
    const input = matchInput.parse({
      entries,
      rules: contestRules[mode],
      judging: {
        source: 'ai', model: 'CREPE Tiny', rubricVersion: recordedRubric,
        inputVersion: `studio-${sourceHash.slice(0, 24)}`, audioSha256: sourceHash, modelSha256: a.modelSha256,
        scoresBps: [a.scoreBps, b.scoreBps],
        assessments: [
          { performanceVersion: entries[0].performanceVersion, criteria: a.criteria },
          { performanceVersion: entries[1].performanceVersion, criteria: b.criteria },
        ],
      },
    })
    const { id } = matches.create(input, operator)
    matches.command(id, operator, 'start', practice ? '개인 가상 상대 시연 편성' : '사용자 공연 두 건 경연 편성')
    const clockWindow = now + (practice ? 0 : 15_000) + first.duration_ms + second.duration_ms
    db.prepare('INSERT INTO studio_matches VALUES (?, ?)').run(id, clockWindow)
    if (practice) {
      const insert = db.prepare('INSERT INTO studio_entries (performance_id, owner_id, entered_at, match_id, slot) VALUES (?, ?, ?, ?, ?)')
      insert.run(first.id, first.owner_id, now, id, 1)
      insert.run(second.id, second.owner_id, now, id, 2)
    } else {
      const update = db.prepare('UPDATE studio_entries SET match_id = ?, slot = ? WHERE performance_id = ?')
      update.run(id, 1, first.id)
      update.run(id, 2, second.id)
    }
    return id
  }

  function sync(id: string) {
    const schedule = db.prepare('SELECT vote_opens_at FROM studio_matches WHERE match_id = ?').get(id)
    if (!schedule) return undefined
    const scheduledOpenAt = schedule.vote_opens_at as number
    if (clock() >= scheduledOpenAt) {
      const state = matches.readMatch(id).state
      const simulated = practiceMatch(id)?.simulated_audience
      if (state === 'FINAL' || (state === 'VOTING' && !simulated)) return scheduledOpenAt
      writeTransaction(db, () => {
        const current = matches.readMatch(id)
        if (current.state === 'FINAL') return
        const updated = current.state === 'PERFORMING'
          ? matches.command(id, operator, 'open-voting', '공연 관람 시간 종료', scheduledOpenAt) : current
        if (simulated) {
          const now = clock()
          const insert = db.prepare(`
            INSERT INTO ballots (match_id, voter_id, slot, submitted_at) VALUES (?, ?, ?, ?)
            ON CONFLICT(match_id, voter_id) DO NOTHING
          `)
          sampleBallots.forEach((slot, index) => {
            const submittedAt = scheduledOpenAt + (index + 1) * sampleVoteIntervalMs
            if (submittedAt <= now) insert.run(id, `studio-virtual-audience-${index + 1}`, slot, submittedAt)
          })
        }
        if (updated.state === 'TALLYING') matches.command(id, operator, 'finalize', '경연 투표 마감')
      })
    }
    return scheduledOpenAt
  }

  function practiceMatch(id: string) {
    return db.prepare('SELECT * FROM studio_practice_matches WHERE match_id = ?').get(id) as Practice | undefined
  }

  function requireContestAccess(id: string, viewer?: Actor) {
    const practice = practiceMatch(id)
    if (practice && (!viewer || find(practice.original_id)?.owner_id !== viewer.userId)) {
      throw new DomainError(404, 'STUDIO_CONTEST_NOT_FOUND')
    }
    return practice
  }

  function cloneForPractice(source: PerformanceRow, owner: string, name: string, now: number, stage?: Snapshot['stage']) {
    const id = randomUUID()
    // Practice references the immutable originals for playback instead of duplicating the media.
    db.prepare(`
      INSERT INTO studio_performances
        (id, owner_id, artist_name, title, duration_ms, image, audio, audio_sha, analysis_json, created_at)
      VALUES (?, ?, ?, ?, ?, X'', X'', ?, ?, ?)
    `).run(id, owner, name, source.title, source.duration_ms, source.audio_sha, source.analysis_json, now)
    const snapshot = stage ? JSON.stringify({ ...creativeSnapshot(source), stage }) : source.creative_json
    if (snapshot) {
      db.prepare('INSERT INTO studio_performance_creative VALUES (?, ?)').run(id, snapshot)
    }
    return find(id)!
  }

  function isShowcase(id: string) {
    return Boolean(db.prepare('SELECT 1 FROM studio_showcases WHERE match_id = ?').get(id))
  }

  function contest(id: string, viewer?: Actor) {
    const practice = requireContestAccess(id, viewer)
    const opening = sync(id)
    if (opening === undefined) throw new DomainError(404, 'STUDIO_CONTEST_NOT_FOUND')
    const rows = db.prepare(`
      SELECT ${columns} FROM studio_entries e JOIN studio_performances p ON p.id = e.performance_id
      WHERE e.match_id = ? ORDER BY e.slot
    `).all(id) as PerformanceRow[]
    return {
      match: matches.readMatch(id),
      opensAt: new Date(opening).toISOString(),
      simulation: Boolean(practice) || isShowcase(id),
      practice: Boolean(practice),
      sampleStage: Boolean(practice?.sample_stage_id),
      simulatedAudience: practice?.simulated_audience ? {
        received: db.prepare('SELECT count(*) AS count FROM ballots WHERE match_id = ?').get(id)?.count,
        total: sampleBallots.length,
      } : undefined,
      viewerIsParticipant: viewer ? rows.some(row => row.owner_id === viewer.userId) : false,
      hostArtist: rows[0]?.artist_name,
      stage: rows[0] ? creativeSnapshot(rows[0])?.stage ?? null : null,
      performances: rows.map(row => {
        const { stage: _storedStage, ...performance } = summary(row)
        return { ...performance, slot: row.slot }
      }),
    }
  }

  return {
    sync,
    contest,

    isShowcase,
    requireContestAccess,

    showcaseId() {
      return db.prepare('SELECT match_id FROM studio_showcases ORDER BY rowid DESC LIMIT 1').get()?.match_id as string | undefined
    },

    createShowcase(firstId: string, secondId: string) {
      return writeTransaction(db, () => {
        const first = find(firstId)
        const second = find(secondId)
        if (!first || !second || first.owner_id === second.owner_id || first.entered_at !== null || second.entered_at !== null) {
          throw new DomainError(409, 'STUDIO_SHOWCASE_NOT_READY')
        }
        const now = clock()
        const entry = db.prepare('INSERT INTO studio_entries (performance_id, owner_id, entered_at) VALUES (?, ?, ?)')
        entry.run(first.id, first.owner_id, now)
        entry.run(second.id, second.owner_id, now)
        const id = pair(first, second, now)
        db.prepare('INSERT INTO studio_showcases (match_id) VALUES (?)').run(id)
        return id
      })
    },

    list(actor: Actor) {
      return (db.prepare(`
        SELECT ${columns} FROM studio_performances p LEFT JOIN studio_entries e ON e.performance_id = p.id
        WHERE p.owner_id = ? AND NOT EXISTS (
          SELECT 1 FROM studio_removed_performances r WHERE r.performance_id = p.id
        ) AND NOT EXISTS (SELECT 1 FROM studio_practice_matches q WHERE q.participant_copy_id = p.id)
        ORDER BY p.created_at DESC
      `).all(actor.userId) as PerformanceRow[]).map(row => {
        const practiceId = db.prepare("SELECT match_id FROM studio_practice_matches WHERE original_id = ? AND sample_stage_id = ''")
          .get(row.id)?.match_id as string | undefined
        if (!row.match_id) return { ...summary(row), practiceId }
        sync(row.match_id)
        const match = matches.readMatch(row.match_id)
        const score = match.result?.slots.find(slot => slot.slot === row.slot)
        return {
          ...summary(row), practiceId, matchState: match.state,
          outcome: match.result ? match.result.winnerSlot === null ? 'TIE'
            : match.result.winnerSlot === row.slot ? 'WIN' : 'LOSS' : null,
          scoreBps: score?.scoreBps ?? null,
        }
      })
    },

    contests() {
      const ids = db.prepare(`SELECT m.match_id FROM studio_matches m
        WHERE NOT EXISTS (SELECT 1 FROM studio_practice_matches p WHERE p.match_id = m.match_id)
        ORDER BY m.vote_opens_at DESC LIMIT 30`).all()
      return ids.map(row => contest(row.match_id as string))
    },

    openStages(actor: Actor) {
      const rows = db.prepare(`
        SELECT ${columns} FROM studio_entries e JOIN studio_performances p ON p.id = e.performance_id
        WHERE e.match_id IS NULL AND e.owner_id <> ? ORDER BY e.entered_at, p.id LIMIT 30
      `).all(actor.userId) as PerformanceRow[]
      return rows.map(row => ({ id: row.id, artist: row.artist_name, title: row.title, stage: creativeSnapshot(row)?.stage ?? null }))
    },

    async upload(actor: Actor, request: IncomingMessage) {
      if (working >= 2) {
        request.resume()
        throw new DomainError(429, 'STUDIO_WORKER_BUSY')
      }
      working++
      try {
        const upload = await readUpload(request)
        if (removed(upload.id)) throw new DomainError(409, 'STUDIO_PERFORMANCE_REMOVED')
        if (find(upload.id)) return summary(own(upload.id, actor))
        requireCapacity(actor)
        if (upload.creative.stage) stages.resolve(actor.userId, upload.creative.stage)
        const selected = await creative.resolvePerformance(actor.userId, upload.creative)
        const image = selected.image ?? upload.image
        const audio = selected.audio ?? upload.audio
        if (!image || !audio) throw new DomainError(400, 'STUDIO_MEDIA_REQUIRED')
        const { photo, recording, report } = await prepare(image, audio)
        return writeTransaction(db, () => {
          if (removed(upload.id)) throw new DomainError(409, 'STUDIO_PERFORMANCE_REMOVED')
          if (find(upload.id)) return summary(own(upload.id, actor))
          requireCapacity(actor)
          db.prepare(`
            INSERT INTO studio_performances
              (id, owner_id, artist_name, title, duration_ms, image, audio, audio_sha, analysis_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(upload.id, actor.userId, upload.artist, upload.title, report.durationMs, photo, recording,
            report.audioSha256, JSON.stringify(report), clock())
          const stage = upload.creative.stage ? stages.resolve(actor.userId, upload.creative.stage, true) : undefined
          if (selected.snapshot.avatar || selected.snapshot.song || selected.snapshot.motion || stage) {
            db.prepare('INSERT INTO studio_performance_creative VALUES (?, ?)')
              .run(upload.id, JSON.stringify({ ...selected.snapshot, stage }))
          }
          return summary(own(upload.id, actor))
        })
      } finally {
        working--
      }
    },

    remove(id: string, actor: Actor) {
      return writeTransaction(db, () => {
        const prior = removed(id)
        const priorOwner = prior?.retained ? find(id)?.owner_id : prior?.owner_id
        if (prior && priorOwner === actor.userId) return { retained: Boolean(prior.retained) }
        const row = own(id, actor)
        const retained = Boolean(row.match_id)
        if (!retained) {
          db.prepare('DELETE FROM studio_entries WHERE performance_id = ? AND match_id IS NULL').run(id)
          db.prepare('DELETE FROM studio_performance_creative WHERE performance_id = ?').run(id)
          db.prepare('DELETE FROM studio_performances WHERE id = ?').run(id)
        }
        db.prepare('INSERT INTO studio_removed_performances VALUES (?, ?, ?, ?)')
          .run(id, actor.userId, clock(), Number(retained))
        return { retained }
      })
    },

    withdraw(id: string, actor: Actor) {
      return writeTransaction(db, () => {
        const row = own(id, actor)
        if (removed(id)) throw new DomainError(409, 'STUDIO_PERFORMANCE_REMOVED')
        if (row.match_id) throw new DomainError(409, 'STUDIO_ALREADY_MATCHED')
        db.prepare('DELETE FROM studio_entries WHERE performance_id = ? AND match_id IS NULL').run(id)
        return summary(own(id, actor))
      })
    },

    practice(id: string, actor: Actor, sampleId?: Parameters<typeof stages.sample>[0]) {
      return writeTransaction(db, () => {
        const original = own(id, actor)
        if (removed(id)) throw new DomainError(409, 'STUDIO_PERFORMANCE_REMOVED')
        const simulatedAudience = sampleId ? 1 : 0
        const existing = db.prepare(`SELECT match_id FROM studio_practice_matches
          WHERE original_id = ? AND sample_stage_id = ? AND simulated_audience = ?`).get(id, sampleId ?? '', simulatedAudience)
        if (existing) return { matchId: existing.match_id as string }
        const reference = db.prepare(`
          SELECT e.performance_id FROM studio_showcases s
          JOIN studio_entries e ON e.match_id = s.match_id AND e.slot = 2
          ORDER BY s.rowid DESC LIMIT 1
        `).get()
        const opponent = reference && find(reference.performance_id as string)
        if (!opponent) throw new DomainError(503, 'STUDIO_PRACTICE_UNAVAILABLE')
        const now = clock()
        const first = cloneForPractice(original, actor.userId, original.artist_name, now, sampleId ? stages.sample(sampleId) : undefined)
        const second = cloneForPractice(opponent, 'studio-system-practice', opponent.artist_name, now)
        const matchId = pair(first, second, now, sampleId ? 'sample' : 'practice')
        db.prepare(`INSERT INTO studio_practice_matches
          (match_id, original_id, participant_copy_id, opponent_copy_id, opponent_original_id, sample_stage_id, simulated_audience)
          VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .run(matchId, id, first.id, second.id, opponent.id, sampleId ?? '', simulatedAudience)
        return { matchId }
      })
    },

    enter(id: string, actor: Actor, mode: 'auto' | 'open' | { hostId: string } = 'auto') {
      return writeTransaction(db, () => {
        const row = own(id, actor)
        if (removed(id)) throw new DomainError(409, 'STUDIO_PERFORMANCE_REMOVED')
        if (row.entered_at !== null) {
          if (typeof mode !== 'object') return summary(row)
          const host = find(mode.hostId)
          const sameMatch = row.match_id && row.slot === 2 && host?.slot === 1 && host.match_id === row.match_id
          if (sameMatch) return summary(row)
          throw new DomainError(409, row.match_id ? 'STUDIO_ALREADY_MATCHED' : 'STUDIO_ALREADY_WAITING')
        }
        const pending = db.prepare('SELECT 1 FROM studio_entries WHERE owner_id = ? AND match_id IS NULL')
          .get(actor.userId)
        if (pending) throw new DomainError(409, 'STUDIO_ALREADY_WAITING')
        const candidate = typeof mode === 'object' ? find(mode.hostId) : mode === 'open' ? undefined : db.prepare(`
          SELECT ${columns} FROM studio_entries e JOIN studio_performances p ON p.id = e.performance_id
          WHERE e.match_id IS NULL AND e.owner_id <> ? ORDER BY e.entered_at, p.id LIMIT 1
        `).get(actor.userId) as PerformanceRow | undefined
        if (typeof mode === 'object' && (!candidate || candidate.owner_id === actor.userId || candidate.entered_at === null || candidate.match_id)) {
          throw new DomainError(409, 'STUDIO_STAGE_CLOSED')
        }
        const now = clock()
        db.prepare('INSERT INTO studio_entries (performance_id, owner_id, entered_at) VALUES (?, ?, ?)')
          .run(id, actor.userId, now)
        if (candidate) pair(candidate, row, now)
        return summary(own(id, actor))
      })
    },

    media(id: string, kind: 'image' | 'audio', actor?: Actor) {
      const row = find(id)
      if (!row || (!row.match_id && row.owner_id !== actor?.userId)) {
        throw new DomainError(404, 'STUDIO_PERFORMANCE_NOT_FOUND')
      }
      const practice = row.match_id ? requireContestAccess(row.match_id, actor) : undefined
      const source = practice
        ? practice.participant_copy_id === id ? practice.original_id : practice.opponent_original_id
        : id
      const item = kind === 'image'
        ? db.prepare('SELECT image AS bytes FROM studio_performances WHERE id = ?').get(source)
        : db.prepare('SELECT audio AS bytes FROM studio_performances WHERE id = ?').get(source)
      if (!item) throw new DomainError(404, 'STUDIO_PERFORMANCE_NOT_FOUND')
      return Buffer.from(item?.bytes as Uint8Array)
    },
  }
}

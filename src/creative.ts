import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { writeTransaction } from './db.ts'
import { DomainError } from './domain.ts'
import { localGeneration } from './generation.ts'
import type { Generation } from './generation.ts'
import { avatarFraming, createGoogleGeneration } from './google-generation.ts'
import type { AvatarFraming, GoogleGeneration } from './google-generation.ts'
import { stageSelection } from './stages.ts'
import { tokenBalance } from './studio-tokens.ts'
import { choreographyStyles, recommendChoreography } from './choreography.ts'
import type { choreographyRequest, saveChoreography } from './choreography.ts'

const request = z.uuid()
const name = z.string().trim().min(1).max(48)
const prompt = z.string().trim().min(3).max(400)
export const hairStyles = ['straight', 'swept', 'wave'] as const
export const outfits = ['noir', 'rose', 'cobalt'] as const
export const moveStyles = ['sway', 'pulse', 'glide'] as const
const style = { hair: z.enum(hairStyles), outfit: z.enum(outfits) }
export const avatarPrompt = z.strictObject({ id: request, prompt, framing: avatarFraming.default('portrait') })
export const saveAvatar = z.strictObject({ jobId: request, candidate: z.number().int().min(0).max(2), name })
const genreStyles = {
  'Synth pop': { label: '신스팝', guidance: 'Layer melodic synthesizers and a steady electronic beat.', local: true },
  'K-pop': { label: 'K-pop', guidance: 'Build a rhythmic verse and a distinct, memorable pop hook.', local: true },
  'R&B': { label: 'R&B', guidance: 'Use a laid-back groove, syncopation, and soulful extended harmony.', local: true },
  'Korean trot': { label: '한국 트로트', guidance: 'Use the characteristic Korean trot two-beat pulse, a singable refrain, and expressive melodic bends.' },
  'Hip-hop': { label: '힙합', guidance: 'Anchor the track with a heavy kick, crisp snare, syncopated hi-hats, and space for rhythmic vocal phrasing.' },
  'Reggae': { label: '레게', guidance: 'Use offbeat guitar or organ chords, prominent melodic bass, and a relaxed one-drop groove.' },
  'Ballad': { label: '발라드', guidance: 'Center a lyrical melody over piano or guitar, with a gradual dynamic build.' },
  'Rock': { label: '록', guidance: 'Use electric guitar riffs, bass, and a live-kit backbeat.' },
  'Jazz': { label: '재즈', guidance: 'Use extended chord voicings and an improvisatory lead over a swinging rhythm section.' },
  'EDM': { label: 'EDM', guidance: 'Use a four-on-the-floor kick, electronic textures, and a buildup into a short drop.' },
  'Latin pop': { label: '라틴 팝', guidance: 'Use syncopated Latin percussion and a catchy pop melody.' },
  'Korean traditional fusion': { label: '국악 퓨전', guidance: 'Blend Korean traditional melodic phrasing and instruments such as gayageum or janggu with a contemporary arrangement.' },
} satisfies Record<string, { label: string; guidance: string; local?: boolean }>
const genreIds = Object.keys(genreStyles) as (keyof typeof genreStyles)[]
const musicGenres = genreIds.map(id => ({ id, label: genreStyles[id].label, local: 'local' in genreStyles[id] }))
export const musicPrompt = z.strictObject({
  id: request, prompt, title: name, genre: z.enum(genreIds),
  bpm: z.number().int().min(72).max(150), seconds: z.number().int().min(8).max(30),
})
export const motionPrompt = z.strictObject({
  id: request, prompt, style: z.enum(['auto', ...moveStyles]), bpm: z.number().int().min(72).max(150),
})
export const updateAvatarStyle = z.strictObject({ id: request, ...style })
export const creativeSelection = z.strictObject({
  avatar: z.strictObject({ id: request, ...style }).optional(),
  songId: request.optional(),
  motionId: request.optional(),
  stage: stageSelection.optional(),
})

type Style = { hair: typeof hairStyles[number]; outfit: typeof outfits[number] }
type Motion = { id: string; bpm: number; prompt?: string; title?: string; fullBody?: boolean; shot?: string;
  style: typeof moveStyles[number]; provider: 'mock' | 'preset'; periodMs: number;
  keyframes: { x: number; y: number; scale: number; rotate?: number; at?: number }[] }
type SynthSong = z.infer<typeof musicPrompt> & ({ provider: 'suno-mock' } | { provider: 'magenta'; melody: number[] })
type Song = SynthSong | (z.infer<typeof musicPrompt> & { provider: 'google-lyria' })
type Avatar = { id: string; name: string; identityRef: number; imageUrl?: string | null; framing?: AvatarFraming | null } & Style
type Candidate = { identityRef: number; style: Style; imageUrl?: string }
type AvatarBatch = { id: string; prompt: string; framing?: AvatarFraming; provider: 'mock' | 'bk-sdm' | 'google-gemini'; candidates: Candidate[] }
type BackgroundJob = { owner: string; kind: 'avatar' | 'music'; error?: string; completed?: number }

const seed = (value: string) => createHash('sha256').update(value).digest().readUInt32LE(0)
const generatedPortrait = (id: string, candidate: number) => `/api/v1/studio/creative/avatars/jobs/${id}/${candidate}/image`
const avatarColumns = `a.id, a.name, a.identity_ref AS identityRef, a.hair, a.outfit,
  json_extract(j.result_json, '$.framing') AS framing,
  CASE WHEN p.job_id IS NOT NULL THEN '/api/v1/studio/creative/avatars/jobs/' || a.job_id || '/' || a.candidate || '/image' END AS imageUrl`
const avatarRows = `studio_avatars a JOIN studio_creative_jobs j ON j.id = a.job_id
  LEFT JOIN studio_generated_portraits p ON p.job_id = a.job_id AND p.candidate = a.candidate`
const trace = {
  sway: [{ x: -2, y: 0, scale: 1.06 }, { x: 2, y: -1, scale: 1.09 }, { x: -2, y: 0, scale: 1.06 }],
  pulse: [{ x: 0, y: 0, scale: 1.025 }, { x: 0, y: -1.5, scale: 1.12 }, { x: 0, y: 0, scale: 1.025 }],
  glide: [{ x: -3, y: -1, scale: 1.10 }, { x: 3, y: 0, scale: 1.12 }, { x: -3, y: -1, scale: 1.10 }],
} as const

export const portraitUrl = (identity: number, appearance: Style) =>
  `/assets/avatars/${identity}-${appearance.hair}-${appearance.outfit}.webp`

export function createCreative(db: DatabaseSync, clock: () => number, generation: Generation = localGeneration, google: GoogleGeneration = createGoogleGeneration()) {
  const jobs = new Map<string, BackgroundJob>()
  let activeAvatarJob: string | undefined
  let activeMelodies = 0
  function findJob<T>(id: string, owner: string, kind: string): T | undefined {
    const row = db.prepare('SELECT result_json FROM studio_creative_jobs WHERE id = ? AND account_id = ? AND kind = ?')
      .get(id, owner, kind)
    return row ? JSON.parse(row.result_json as string) as T : undefined
  }

  function requireJob<T>(id: string, owner: string, kind: string) {
    const job = findJob<T>(id, owner, kind)
    if (!job) throw new DomainError(404, 'CREATIVE_ASSET_NOT_FOUND')
    return job
  }

  function requireJobSpace(id: string, owner: string) {
    if (db.prepare('SELECT 1 FROM studio_creative_jobs WHERE id = ?').get(id)) throw new DomainError(409, 'CREATIVE_DUPLICATE_REQUEST')
    const count = db.prepare('SELECT COUNT(*) AS count FROM studio_creative_jobs WHERE account_id = ?').get(owner)?.count as number
    if (count >= 150) throw new DomainError(409, 'CREATIVE_LIMIT')
  }

  function startJob(id: string, owner: string, kind: BackgroundJob['kind'], work: (job: BackgroundJob) => Promise<void>, done: () => void) {
    const job: BackgroundJob = { owner, kind }
    jobs.set(id, job)
    void work(job).then(() => jobs.delete(id)).catch(error => {
      job.error = error instanceof DomainError ? error.code : 'CREATIVE_GENERATION_FAILED'
      setTimeout(() => { if (jobs.get(id) === job) jobs.delete(id) }, 60_000).unref()
    }).finally(done)
  }

  function pendingJob(owner: string, id: string, kind: BackgroundJob['kind']) {
    const job = jobs.get(id)
    if (job?.owner !== owner || job.kind !== kind) throw new DomainError(404, 'CREATIVE_ASSET_NOT_FOUND')
    return job.error ? { state: 'failed' as const, id, code: job.error } : { state: 'generating' as const, id, completed: job.completed }
  }

  function saveJob<T extends { id: string }>(owner: string, kind: string, result: T) {
    return writeTransaction(db, () => {
      const prior = findJob<T>(result.id, owner, kind)
      if (prior) return prior
      requireJobSpace(result.id, owner)
      db.prepare('INSERT INTO studio_creative_jobs VALUES (?, ?, ?, ?, ?)').run(
        result.id, owner, kind, JSON.stringify(result), clock(),
      )
      return result
    })
  }

  function findAvatar(owner: string, id: string) {
    return db.prepare(`SELECT ${avatarColumns} FROM ${avatarRows} WHERE a.id = ? AND a.account_id = ?`).get(id, owner) as Avatar | undefined
  }

  function avatarJob(owner: string, id: string) {
    const batch = findJob<AvatarBatch>(id, owner, 'avatar')
    if (batch) return { state: 'complete' as const, batch, tokens: tokenBalance(db, owner) }
    return pendingJob(owner, id, 'avatar')
  }

  function musicJob(owner: string, id: string) {
    const song = findJob<Song>(id, owner, 'music')
    if (song) return { state: 'complete' as const, song }
    return pendingJob(owner, id, 'music')
  }

  function trackAudio(song: Song) {
    if (song.provider !== 'google-lyria') return { bytes: renderSong(song), type: 'audio/wav' }
    const row = db.prepare('SELECT mp3 FROM studio_generated_tracks WHERE job_id = ?').get(song.id)
    if (!row) throw new DomainError(404, 'CREATIVE_ASSET_NOT_FOUND')
    return { bytes: Buffer.from(row.mp3 as Uint8Array), type: 'audio/mpeg' }
  }

  function avatarImage(owner: string, id: string, candidate: number) {
    const result = db.prepare(`SELECT p.png FROM studio_generated_portraits p JOIN studio_creative_jobs j ON j.id = p.job_id
      WHERE p.job_id = ? AND p.candidate = ? AND j.account_id = ?`).get(id, candidate, owner)
    if (!result) throw new DomainError(404, 'CREATIVE_ASSET_NOT_FOUND')
    return Buffer.from(result.png as Uint8Array)
  }

  function motionRecommendations(owner: string, input: z.infer<typeof choreographyRequest>) {
    const song = input.songId ? requireJob<Song>(input.songId, owner, 'music') : undefined
    return recommendChoreography(input, song)
  }

  return {
    library(owner: string) {
      const avatars = db.prepare(`
        SELECT ${avatarColumns} FROM ${avatarRows} WHERE a.account_id = ? ORDER BY a.created_at DESC
      `).all(owner) as Avatar[]
      const recent = db.prepare(`
        SELECT kind, result_json FROM studio_creative_jobs WHERE account_id = ? ORDER BY created_at DESC LIMIT 50
      `).all(owner)
      const latest = recent.find(row => row.kind === 'avatar')
      const lastBatch = latest ? JSON.parse(latest.result_json as string) as AvatarBatch : null
      const lastBatchSaved = lastBatch
        ? Boolean(db.prepare('SELECT 1 FROM studio_avatars WHERE account_id = ? AND job_id = ?').get(owner, lastBatch.id))
        : false
      return {
        tokens: tokenBalance(db, owner), avatarCost: 0, avatars, musicGenres, choreographyStyles,
        activeAvatarJob: activeAvatarJob && jobs.get(activeAvatarJob)?.owner === owner ? activeAvatarJob : null,
        activeMusicJob: [...jobs].find(([, job]) => job.kind === 'music' && job.owner === owner && !job.error)?.[0] ?? null,
        songs: recent.filter(row => row.kind === 'music').map(row => JSON.parse(row.result_json as string) as Song),
        motions: recent.filter(row => row.kind === 'motion').map(row => JSON.parse(row.result_json as string) as Motion),
        lastBatch, lastBatchSaved,
      }
    },

    avatarJob,
    avatarImage,
    musicJob,

    generateAvatars(owner: string, input: z.infer<typeof avatarPrompt>, key?: string) {
      if (!key) throw new DomainError(400, 'CREATIVE_GOOGLE_KEY_REQUIRED')
      if (findJob<AvatarBatch>(input.id, owner, 'avatar') || (jobs.has(input.id) && !jobs.get(input.id)?.error)) {
        return avatarJob(owner, input.id)
      }
      if (activeAvatarJob) throw new DomainError(429, 'CREATIVE_GENERATOR_BUSY')
      requireJobSpace(input.id, owner)
      const preferred: Style = {
        hair: /웨이브|곱슬|wavy|wave/i.test(input.prompt) ? 'wave'
          : /올림|포니|가르마|swept|ponytail/i.test(input.prompt) ? 'swept' : 'straight',
        outfit: /블루|파랑|코발트|blue/i.test(input.prompt) ? 'cobalt'
          : /핑크|분홍|장미|rose|pink/i.test(input.prompt) ? 'rose' : 'noir',
      }
      const batch: AvatarBatch = {
        ...input, provider: 'google-gemini',
        candidates: [0, 1, 2].map(index => ({ identityRef: index, style: preferred, imageUrl: generatedPortrait(input.id, index) })),
      }
      activeAvatarJob = input.id
      startJob(input.id, owner, 'avatar', async job => {
        job.completed = 0
        const images = await google.avatars(key, input.prompt, completed => { job.completed = completed }, input.framing)
        if (images.length !== batch.candidates.length) throw new Error('Incomplete portrait batch')
        writeTransaction(db, () => {
          saveJob(owner, 'avatar', batch)
          const insert = db.prepare('INSERT INTO studio_generated_portraits (job_id, candidate, png) VALUES (?, ?, ?)')
          images.forEach((image, index) => insert.run(input.id, index, image))
        })
      }, () => { activeAvatarJob = undefined })
      return avatarJob(owner, input.id)
    },

    addAvatar(owner: string, input: z.infer<typeof saveAvatar>) {
      const batch = requireJob<AvatarBatch>(input.jobId, owner, 'avatar')
      const choice = batch.candidates[input.candidate]
      if (!choice) throw new DomainError(404, 'CREATIVE_ASSET_NOT_FOUND')
      return writeTransaction(db, () => {
        db.prepare(`INSERT INTO studio_avatars (id, account_id, job_id, candidate, identity_ref, name, hair, outfit, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(account_id, job_id) DO NOTHING`)
          .run(randomUUID(), owner, input.jobId, input.candidate, choice.identityRef, input.name, choice.style.hair, choice.style.outfit, clock())
        const saved = db.prepare(`
          SELECT ${avatarColumns} FROM ${avatarRows} WHERE a.account_id = ? AND a.job_id = ? AND a.candidate = ?
        `).get(owner, input.jobId, input.candidate) as Avatar | undefined
        if (!saved) throw new DomainError(409, 'CREATIVE_CANDIDATE_ALREADY_SAVED')
        return saved
      })
    },

    updateStyle(owner: string, input: z.infer<typeof updateAvatarStyle>) {
      if (findAvatar(owner, input.id)?.imageUrl) throw new DomainError(409, 'CREATIVE_GENERATED_STYLE_FIXED')
      const updated = db.prepare('UPDATE studio_avatars SET hair = ?, outfit = ? WHERE id = ? AND account_id = ?')
        .run(input.hair, input.outfit, input.id, owner)
      if (!updated.changes) throw new DomainError(404, 'CREATIVE_ASSET_NOT_FOUND')
      return db.prepare('SELECT id, name, identity_ref AS identityRef, hair, outfit FROM studio_avatars WHERE id = ?')
        .get(input.id) as Avatar
    },

    async generateSong(owner: string, input: z.infer<typeof musicPrompt>) {
      if (!('local' in genreStyles[input.genre])) throw new DomainError(400, 'CREATIVE_MUSIC_GENRE_REQUIRES_GOOGLE')
      const existing = findJob<Song>(input.id, owner, 'music')
      if (existing) return existing
      requireJobSpace(input.id, owner)
      if (jobs.has(input.id) && !jobs.get(input.id)?.error) throw new DomainError(409, 'CREATIVE_DUPLICATE_REQUEST')
      if (activeMelodies >= 2) throw new DomainError(429, 'CREATIVE_GENERATOR_BUSY')
      activeMelodies++
      try {
        const steps = Math.ceil(input.seconds * input.bpm / 15)
        const minor = input.genre === 'R&B' || /슬프|어둡|차분|dark|slow|sad|minor/i.test(input.prompt)
        const melody = await generation.melody(seed(`${input.prompt}:${input.genre}:${input.id}`), steps, minor)
        return saveJob<Song>(owner, 'music', { ...input, provider: 'magenta', melody })
      } catch (error) {
        if (error instanceof DomainError) throw error
        throw new DomainError(503, 'CREATIVE_GENERATION_FAILED')
      } finally {
        activeMelodies--
      }
    },

    generateGoogleSong(owner: string, input: z.infer<typeof musicPrompt>, key: string) {
      if (findJob<Song>(input.id, owner, 'music') || (jobs.has(input.id) && !jobs.get(input.id)?.error)) return musicJob(owner, input.id)
      requireJobSpace(input.id, owner)
      if (activeMelodies >= 2 || [...jobs.values()].some(job => job.owner === owner && job.kind === 'music' && !job.error)) {
        throw new DomainError(429, 'CREATIVE_GENERATOR_BUSY')
      }
      activeMelodies++
      startJob(input.id, owner, 'music', async () => {
        const prompt = `Compose an original studio track in ${input.genre} with a target tempo of ${input.bpm} BPM. ${genreStyles[input.genre].guidance} Use these musical directions, including vocals if specified: ${input.prompt}`
        const bytes = await google.song(key, prompt, input.seconds)
        writeTransaction(db, () => {
          saveJob<Song>(owner, 'music', { ...input, provider: 'google-lyria' })
          db.prepare('INSERT INTO studio_generated_tracks VALUES (?, ?)').run(input.id, bytes)
        })
      }, () => { activeMelodies-- })
      return musicJob(owner, input.id)
    },

    generateMotion(owner: string, input: z.infer<typeof motionPrompt>) {
      const movement = input.style !== 'auto' ? input.style
        : /후렴|박자|강조|강렬|pulse/i.test(input.prompt) ? 'pulse'
        : /부드럽|카메라|이동|glide/i.test(input.prompt) ? 'glide' : 'sway'
      return saveJob<Motion>(owner, 'motion', {
        ...input, style: movement, provider: 'mock',
        periodMs: Math.round((movement === 'pulse' ? 2 : 4) * 60_000 / input.bpm),
        keyframes: [...trace[movement]],
      })
    },

    motionRecommendations,

    saveRecommendedMotion(owner: string, input: z.infer<typeof saveChoreography>) {
      const prior = findJob<Motion>(input.id, owner, 'motion')
      if (prior) return prior
      const { title, style, bpm, periodMs, fullBody, keyframes, shot } = motionRecommendations(owner, input).candidates[input.candidate]!
      return saveJob<Motion>(owner, 'motion', { id: input.id, provider: 'preset', title, style, bpm, periodMs, fullBody, keyframes, shot })
    },

    songAudio(owner: string, id: string) {
      return trackAudio(requireJob<Song>(id, owner, 'music'))
    },

    async resolvePerformance(owner: string, selection: z.infer<typeof creativeSelection>) {
      let image, audio
      let avatar, song, motion
      if (selection.avatar) {
        const provided = selection.avatar
        const stored = findAvatar(owner, provided.id)
        if (!stored) throw new DomainError(404, 'CREATIVE_ASSET_NOT_FOUND')
        const { imageUrl, ...record } = stored
        if (imageUrl) {
          const source = db.prepare('SELECT job_id, candidate FROM studio_avatars WHERE id = ?').get(record.id)!
          image = new File([new Uint8Array(avatarImage(owner, source.job_id as string, source.candidate as number))], 'avatar.png', { type: 'image/png' })
          avatar = record
        } else {
          const photo = await readFile(new URL(`../public${portraitUrl(record.identityRef, provided).replace('/assets', '')}`, import.meta.url))
          image = new File([new Uint8Array(photo)], 'avatar.webp', { type: 'image/webp' })
          avatar = { ...record, hair: provided.hair, outfit: provided.outfit }
        }
      }
      if (selection.songId) {
        song = requireJob<Song>(selection.songId, owner, 'music')
        const track = trackAudio(song)
        audio = new File([new Uint8Array(track.bytes)], song.provider === 'google-lyria' ? 'studio-track.mp3' : 'studio-track.wav', { type: track.type })
      }
      if (selection.motionId) motion = requireJob<Motion>(selection.motionId, owner, 'motion')
      return { image, audio, snapshot: { avatar, song, motion } }
    },
  }
}

// Render stored melody events, and preserve the sound of tracks saved before the generator changed.
function renderSong(song: SynthSong) {
  const rate = 16000
  const samples = song.seconds * rate
  const wav = Buffer.alloc(44 + samples * 2)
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
  wav.writeUInt32LE(samples * 2, 40)

  const key = seed(song.prompt + song.genre)
  const root = 57 + key % 9
  const sequence = song.genre === 'R&B' ? [0, 3, 7, 10, 7, 3, 5, 2] : [0, 4, 7, 9, 7, 4, 2, 5]
  const notes = sequence.map(interval => 440 * 2 ** ((root + interval - 69) / 12))
  const step = 60 / song.bpm
  const beatNotes = song.provider === 'magenta' ? song.melody.map(pitch => pitch ? 440 * 2 ** ((pitch - 69) / 12) : 0) : undefined
  let segment = -1
  let noteStart = 0
  let noteEnd = 0
  let note = 440
  for (let sample = 0; sample < samples; sample++) {
    const time = sample / rate
    const beat = Math.floor(time / step)
    const position = time - beat * step
    const bassNote = notes[(beat + (key >>> 8) % 8) % sequence.length] ?? 440
    let elapsed = position
    let remaining = step - position
    if (beatNotes) {
      const index = Math.floor(time / (step / 4))
      if (index !== segment && index >= noteEnd) {
        segment = index
        note = beatNotes[index] ?? 0
        noteStart = index * step / 4
        noteEnd = index + 1
        while (noteEnd < beatNotes.length && beatNotes[noteEnd] === note) noteEnd++
      }
      elapsed = time - noteStart
      remaining = noteEnd * step / 4 - time
    } else note = bassNote
    const phase = 2 * Math.PI * note * elapsed + .19 * Math.sin(2 * Math.PI * 5 * elapsed)
    const envelope = Math.min(1, elapsed / .035, remaining / (beatNotes ? .055 : .07))
    const lead = note ? (.35 * Math.sin(phase) + .13 * Math.sin(2 * phase) + .08 * Math.sin(3 * phase)) * envelope : 0
    const bass = .095 * Math.sin(Math.PI * bassNote / 2 * position) * Math.sin(Math.PI * position / step)
    const drum = .16 * Math.sin(2 * Math.PI * (52 * position + (1 - Math.exp(-18 * position)))) * Math.exp(-30 * position)
    const fade = Math.min(1, time / .08, (song.seconds - time) / .12)
    wav.writeInt16LE(Math.round((lead + bass + drum) * fade * 29_000), 44 + sample * 2)
  }
  return wav
}

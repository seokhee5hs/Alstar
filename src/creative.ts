import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { writeTransaction } from './db.ts'
import { DomainError } from './domain.ts'
import { localGeneration } from './generation.ts'
import type { Generation } from './generation.ts'
import { stageSelection } from './stages.ts'
import { tokenBalance } from './studio-tokens.ts'

const request = z.uuid()
const name = z.string().trim().min(1).max(48)
const prompt = z.string().trim().min(3).max(400)
export const hairStyles = ['straight', 'swept', 'wave'] as const
export const outfits = ['noir', 'rose', 'cobalt'] as const
export const moveStyles = ['sway', 'pulse', 'glide'] as const
const style = { hair: z.enum(hairStyles), outfit: z.enum(outfits) }
export const avatarPrompt = z.strictObject({ id: request, prompt })
export const saveAvatar = z.strictObject({ jobId: request, candidate: z.number().int().min(0).max(2), name })
export const musicPrompt = z.strictObject({
  id: request, prompt, title: name, genre: z.enum(['K-pop', 'Synth pop', 'R&B']),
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
type Motion = Omit<z.infer<typeof motionPrompt>, 'style'> & { style: typeof moveStyles[number]; provider: 'mock'; periodMs: number; keyframes: { x: number; y: number; scale: number }[] }
type Song = z.infer<typeof musicPrompt> & ({ provider: 'suno-mock' } | { provider: 'magenta'; melody: number[] })
type Avatar = { id: string; name: string; identityRef: number; imageUrl?: string | null } & Style
type Candidate = { identityRef: number; style: Style; imageUrl?: string }
type AvatarBatch = { id: string; prompt: string; provider: 'mock' | 'bk-sdm'; candidates: Candidate[] }
type AvatarJob = { owner: string; failed?: boolean }

const seed = (value: string) => createHash('sha256').update(value).digest().readUInt32LE(0)
const generatedPortrait = (id: string, candidate: number) => `/api/v1/studio/creative/avatars/jobs/${id}/${candidate}/image`
const avatarColumns = `a.id, a.name, a.identity_ref AS identityRef, a.hair, a.outfit,
  CASE WHEN p.job_id IS NOT NULL THEN '/api/v1/studio/creative/avatars/jobs/' || a.job_id || '/' || a.candidate || '/image' END AS imageUrl`
const avatarRows = 'studio_avatars a LEFT JOIN studio_generated_portraits p ON p.job_id = a.job_id AND p.candidate = a.candidate'
const trace = {
  sway: [{ x: -2, y: 0, scale: 1.06 }, { x: 2, y: -1, scale: 1.09 }, { x: -2, y: 0, scale: 1.06 }],
  pulse: [{ x: 0, y: 0, scale: 1.025 }, { x: 0, y: -1.5, scale: 1.12 }, { x: 0, y: 0, scale: 1.025 }],
  glide: [{ x: -3, y: -1, scale: 1.10 }, { x: 3, y: 0, scale: 1.12 }, { x: -3, y: -1, scale: 1.10 }],
} as const

export const portraitUrl = (identity: number, appearance: Style) =>
  `/assets/avatars/${identity}-${appearance.hair}-${appearance.outfit}.webp`

export function createCreative(db: DatabaseSync, clock: () => number, generation: Generation = localGeneration) {
  const avatarJobs = new Map<string, AvatarJob>()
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
    const job = avatarJobs.get(id)
    if (job?.owner !== owner) throw new DomainError(404, 'CREATIVE_ASSET_NOT_FOUND')
    return { state: job.failed ? 'failed' as const : 'generating' as const, id }
  }

  function avatarImage(owner: string, id: string, candidate: number) {
    const result = db.prepare(`SELECT p.png FROM studio_generated_portraits p JOIN studio_creative_jobs j ON j.id = p.job_id
      WHERE p.job_id = ? AND p.candidate = ? AND j.account_id = ?`).get(id, candidate, owner)
    if (!result) throw new DomainError(404, 'CREATIVE_ASSET_NOT_FOUND')
    return Buffer.from(result.png as Uint8Array)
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
        tokens: tokenBalance(db, owner), avatarCost: 0, avatars,
        activeAvatarJob: activeAvatarJob && avatarJobs.get(activeAvatarJob)?.owner === owner ? activeAvatarJob : null,
        songs: recent.filter(row => row.kind === 'music').map(row => JSON.parse(row.result_json as string) as Song),
        motions: recent.filter(row => row.kind === 'motion').map(row => JSON.parse(row.result_json as string) as Motion),
        lastBatch, lastBatchSaved,
      }
    },

    avatarJob,
    avatarImage,

    generateAvatars(owner: string, input: z.infer<typeof avatarPrompt>) {
      if (findJob<AvatarBatch>(input.id, owner, 'avatar') || (avatarJobs.has(input.id) && !avatarJobs.get(input.id)?.failed)) {
        return avatarJob(owner, input.id)
      }
      if (activeAvatarJob) throw new DomainError(429, 'CREATIVE_GENERATOR_BUSY')
      requireJobSpace(input.id, owner)
      if (!generation.avatarsReady()) throw new DomainError(503, 'CREATIVE_MODEL_MISSING')
      const preferred: Style = {
        hair: /웨이브|곱슬|wavy|wave/i.test(input.prompt) ? 'wave'
          : /올림|포니|가르마|swept|ponytail/i.test(input.prompt) ? 'swept' : 'straight',
        outfit: /블루|파랑|코발트|blue/i.test(input.prompt) ? 'cobalt'
          : /핑크|분홍|장미|rose|pink/i.test(input.prompt) ? 'rose' : 'noir',
      }
      const batch: AvatarBatch = {
        ...input, provider: 'bk-sdm',
        candidates: [0, 1, 2].map(index => ({ identityRef: index, style: preferred, imageUrl: generatedPortrait(input.id, index) })),
      }
      const job: AvatarJob = { owner }
      avatarJobs.set(input.id, job)
      activeAvatarJob = input.id
      const description = `${input.prompt}, ${preferred.hair} hair, ${preferred.outfit === 'noir' ? 'black' : preferred.outfit} stage jacket`
      void generation.avatars(description, seed(input.id)).then(images => {
        if (images.length !== batch.candidates.length) throw new Error('Incomplete portrait batch')
        writeTransaction(db, () => {
          saveJob(owner, 'avatar', batch)
          const insert = db.prepare('INSERT INTO studio_generated_portraits (job_id, candidate, png) VALUES (?, ?, ?)')
          images.forEach((image, index) => insert.run(input.id, index, image))
        })
        avatarJobs.delete(input.id)
      }).catch(error => {
        job.failed = true
        console.error('Avatar generation failed:', error instanceof Error ? error.name : 'unknown error')
        setTimeout(() => { if (avatarJobs.get(input.id) === job) avatarJobs.delete(input.id) }, 60_000).unref()
      }).finally(() => { activeAvatarJob = undefined })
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
      const existing = findJob<Song>(input.id, owner, 'music')
      if (existing) return existing
      requireJobSpace(input.id, owner)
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

    songAudio(owner: string, id: string) {
      return renderSong(requireJob<Song>(id, owner, 'music'))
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
        audio = new File([new Uint8Array(renderSong(song))], 'studio-track.wav', { type: 'audio/wav' })
      }
      if (selection.motionId) motion = requireJob<Motion>(selection.motionId, owner, 'motion')
      return { image, audio, snapshot: { avatar, song, motion } }
    },
  }
}

// Render stored melody events, and preserve the sound of tracks saved before the generator changed.
function renderSong(song: Song) {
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

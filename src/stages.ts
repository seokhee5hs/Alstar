import { execFile } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { z } from 'zod'
import { writeTransaction } from './db.ts'
import { DomainError } from './domain.ts'
import { createGoogleGeneration } from './google-generation.ts'
import type { GoogleGeneration } from './google-generation.ts'
import { creditStudioTokens, spendStudioTokens, tokenBalance } from './studio-tokens.ts'

const run = promisify(execFile)
const project = fileURLToPath(new URL('../', import.meta.url))
const byteLimit = 3 * 1024 * 1024
const daysMs = 86_400_000
const premiumId = 'aurora-vault'

const presetIds = ['rooftop', 'desert', 'garden'] as const
export const sampleStageId = z.enum([...presetIds, premiumId])
const lights = ['natural', 'violet', 'amber', 'aqua'] as const
const listingId = z.union([z.uuid(), z.literal(premiumId)])
export const stageSelection = z.discriminatedUnion('source', [
  z.strictObject({ source: z.enum(['preset', 'prompt', 'random']), id: z.enum(presetIds), lighting: z.enum(lights) }),
  z.strictObject({ source: z.literal('listing'), id: listingId }),
  z.strictObject({ source: z.literal('generated'), id: z.uuid() }),
])
export const stageRequest = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('prompt'), prompt: z.string().trim().min(3).max(400) }),
  z.strictObject({ mode: z.literal('random'), prior: z.enum(presetIds).optional() }),
])
export const licenseRequest = z.strictObject({ id: z.uuid(), listingId })
export const generatedStageRequest = z.strictObject({ id: z.uuid(), prompt: z.string().trim().min(3).max(400) })
const listingInput = z.strictObject({
  id: z.uuid(), title: z.string().trim().min(1).max(60), rights: z.literal('confirmed'),
  days: z.coerce.number().int().min(1).max(30), uses: z.coerce.number().int().min(1).max(10),
})

type StageSelection = z.infer<typeof stageSelection>
type Listing = { id: string; seller_id: string | null; title: string; tokens: number; days: number; uses: number }
type License = { id: string; buyer_id: string; listing_id: string; remaining: number; expires_at: number }
type GeneratedStage = { id: string; title: string; owner_id: string }
type GenerationJob = { owner: string; error?: string }

const catalog = {
  rooftop: { title: '네온 루프탑', description: '비 내린 도시 · 마젠타 조명' },
  desert: { title: '황혼 협곡', description: '넓은 사막 원형 무대 · 골드 조명' },
  garden: { title: '달빛 정원', description: '대나무와 등불 · 비취빛 무대' },
} as const
const imageUrl = (id: string) => id === premiumId
  ? '/assets/stages/aurora-vault.webp' : `/api/v1/studio/stages/${id}/image`
const generatedStageView = (stage: GeneratedStage) => ({
  source: 'generated' as const, id: stage.id, title: stage.title, lighting: 'natural' as const,
  image: `/api/v1/studio/stages/generated/${stage.id}/image`,
})

function withStage(selection: Extract<StageSelection, { id: typeof presetIds[number] }>) {
  const stage = catalog[selection.id]
  return { ...selection, ...stage, image: `/assets/stages/${selection.id}.webp` }
}

function licenseView(license: License | undefined) {
  return license ? { remaining: license.remaining, expiresAt: new Date(license.expires_at).toISOString() } : null
}

async function uploadStageImage(request: IncomingMessage) {
  const type = request.headers['content-type']
  if (!type?.toLowerCase().startsWith('multipart/form-data;')) throw new DomainError(415, 'STUDIO_MULTIPART')
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    if (bytes > byteLimit + 16_384) {
      request.resume()
      throw new DomainError(413, 'STAGE_IMAGE_TOO_LARGE')
    }
    chunks.push(chunk)
  }
  let form: FormData
  try {
    form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': type } }).formData()
  } catch {
    throw new DomainError(400, 'STUDIO_MULTIPART')
  }
  const input = listingInput.parse({
    id: form.get('id'), title: form.get('title'), rights: form.get('rights'), days: form.get('days'), uses: form.get('uses'),
  })
  const image = form.get('image')
  if (!(image instanceof File) || !image.size) throw new DomainError(400, 'STAGE_IMAGE_REQUIRED')
  if (image.size > byteLimit) throw new DomainError(413, 'STAGE_IMAGE_TOO_LARGE')
  return { ...input, image }
}

async function normalize(image: File) {
  const directory = await mkdtemp(join(tmpdir(), 'alter-stage-background-'))
  try {
    const source = join(directory, 'upload')
    const output = join(directory, 'stage.jpg')
    await writeFile(source, Buffer.from(await image.arrayBuffer()))
    const result = await run(process.env.ALTER_STAGE_STUDIO_PYTHON ?? join(project, 'data/studio-model/env/bin/python'), [
      join(project, 'scripts/prepare-performance.py'), '--stage-image', source, output,
    ], { timeout: 15_000, maxBuffer: 4096, env: { ...process.env, OPENBLAS_NUM_THREADS: '1' } })
    if (!JSON.parse(result.stdout).ok) throw new DomainError(422, 'STAGE_IMAGE_FORMAT')
    return await readFile(output)
  } catch (error) {
    if (error instanceof DomainError) throw error
    throw new DomainError(503, 'STAGE_IMAGE_WORKER')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

export function createStages(db: DatabaseSync, clock: () => number, google: Pick<GoogleGeneration, 'stage'> = createGoogleGeneration()) {
  db.prepare(`INSERT OR IGNORE INTO studio_stage_listings VALUES (?, NULL, ?, NULL, 1, 7, 3, 0)`)
    .run(premiumId, '오로라 볼트')
  let uploadsInFlight = 0
  const generationJobs = new Map<string, GenerationJob>()

  function findGenerated(id: string) {
    return db.prepare('SELECT id, title, owner_id FROM studio_generated_stages WHERE id = ?').get(id) as GeneratedStage | undefined
  }

  function generationJob(owner: string, id: string) {
    const saved = findGenerated(id)
    if (saved?.owner_id === owner) return { state: 'complete' as const, stage: generatedStageView(saved) }
    const job = generationJobs.get(id)
    if (job?.owner !== owner) throw new DomainError(404, 'STAGE_NOT_FOUND')
    return job.error ? { state: 'failed' as const, id, code: job.error } : { state: 'generating' as const, id }
  }

  function findListing(id: string) {
    return db.prepare('SELECT id, seller_id, title, tokens, days, uses FROM studio_stage_listings WHERE id = ?')
      .get(id) as Listing | undefined
  }

  function listing(id: string) {
    const found = findListing(id)
    if (!found) throw new DomainError(404, 'STAGE_NOT_FOUND')
    return found
  }

  function activeLicense(owner: string, id: string) {
    return db.prepare(`
      SELECT * FROM studio_stage_licenses
      WHERE buyer_id = ? AND listing_id = ? AND remaining > 0 AND expires_at > ?
      ORDER BY expires_at DESC LIMIT 1
    `).get(owner, id, clock()) as License | undefined
  }

  function storeEntry(row: Listing, owner: string) {
    return {
      id: row.id, title: row.title, image: imageUrl(row.id), tokens: row.tokens, days: row.days, uses: row.uses,
      own: row.seller_id === owner, source: row.seller_id ? 'community' : 'catalog',
      license: licenseView(activeLicense(owner, row.id)),
    }
  }

  return {
    sample(id: z.infer<typeof sampleStageId>) {
      if (id !== premiumId) return withStage({ source: 'preset', id, lighting: 'natural' })
      return { source: 'listing' as const, id, title: listing(id).title, image: imageUrl(id), lighting: 'natural' as const }
    },

    list(owner: string) {
      const rows = db.prepare(`SELECT id, seller_id, title, tokens, days, uses FROM studio_stage_listings
        ORDER BY created_at DESC LIMIT 30`).all() as Listing[]
      // Keep every purchased stage available in the buyer's library, even if it leaves the catalog page.
      const owned = db.prepare(`
        SELECT DISTINCT s.id, s.seller_id, s.title, s.tokens, s.days, s.uses FROM studio_stage_listings s
        LEFT JOIN studio_stage_licenses l ON l.listing_id = s.id AND l.buyer_id = ? AND l.remaining > 0 AND l.expires_at > ?
        WHERE s.seller_id = ? OR l.id IS NOT NULL
      `).all(owner, clock(), owner) as Listing[]
      const unique = [...new Map([...rows, ...owned].map(row => [row.id, row])).values()]
      const generated = db.prepare('SELECT id, title, owner_id FROM studio_generated_stages WHERE owner_id = ? ORDER BY created_at DESC, rowid DESC').all(owner) as GeneratedStage[]
      return { presets: presetIds.map(id => withStage({ source: 'preset', id, lighting: 'natural' })),
        generated: generated.map(generatedStageView),
        activeGeneration: [...generationJobs].find(([, job]) => job.owner === owner && !job.error)?.[0] ?? null,
        listings: unique.map(row => storeEntry(row, owner)), tokens: tokenBalance(db, owner) }
    },

    generationJob,

    generate(owner: string, input: z.infer<typeof generatedStageRequest>, key?: string) {
      if (!key) throw new DomainError(400, 'CREATIVE_GOOGLE_KEY_REQUIRED')
      const saved = findGenerated(input.id)
      const pending = generationJobs.get(input.id)
      if ((saved && saved.owner_id !== owner) || (pending && pending.owner !== owner)) {
        throw new DomainError(409, 'CREATIVE_DUPLICATE_REQUEST')
      }
      if (saved || (pending && !pending.error)) return generationJob(owner, input.id)
      const running = [...generationJobs.values()].filter(job => !job.error)
      if (running.length >= 2 || running.some(job => job.owner === owner)) throw new DomainError(429, 'CREATIVE_GENERATOR_BUSY')
      const count = db.prepare('SELECT COUNT(*) AS count FROM studio_generated_stages WHERE owner_id = ?').get(owner)?.count as number
      if (count >= 30) throw new DomainError(409, 'STAGE_GENERATION_LIMIT')
      const job: GenerationJob = { owner }
      generationJobs.set(input.id, job)
      const title = Array.from(input.prompt.replace(/\s+/g, ' ')).slice(0, 40).join('')
      void google.stage(key, input.prompt).then(image => {
        db.prepare('INSERT INTO studio_generated_stages (id, owner_id, title, image, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(input.id, owner, title, image, clock())
        generationJobs.delete(input.id)
      }).catch(error => {
        job.error = error instanceof DomainError ? error.code : 'CREATIVE_GENERATION_FAILED'
        setTimeout(() => { if (generationJobs.get(input.id) === job) generationJobs.delete(input.id) }, 60_000).unref()
      })
      return generationJob(owner, input.id)
    },

    compose(input: z.infer<typeof stageRequest>) {
      if (input.mode === 'random') {
        const pool = presetIds.filter(id => id !== input.prior)
        return withStage({ source: 'random', id: pool[randomInt(pool.length)]!, lighting: lights[randomInt(lights.length)]! })
      }
      const { prompt } = input
      const id = /사막|협곡|모래|desert|canyon/i.test(prompt) ? 'desert'
        : /정원|대나무|숲|등불|garden|forest/i.test(prompt) ? 'garden' : 'rooftop'
      const lighting = /보라|바이올렛|violet|purple/i.test(prompt) ? 'violet'
        : /황금|노을|gold|amber/i.test(prompt) ? 'amber'
        : /민트|푸른|물빛|aqua|teal/i.test(prompt) ? 'aqua' : 'natural'
      return withStage({ source: 'prompt', id, lighting })
    },

    buy(owner: string, input: z.infer<typeof licenseRequest>) {
      return writeTransaction(db, () => {
        const row = listing(input.listingId)
        const same = db.prepare('SELECT * FROM studio_stage_licenses WHERE id = ?').get(input.id) as License | undefined
        if (same && (same.buyer_id !== owner || same.listing_id !== row.id)) {
          throw new DomainError(409, 'CREATIVE_DUPLICATE_REQUEST')
        }
        if (same || row.seller_id === owner || activeLicense(owner, row.id)) {
          return { entry: storeEntry(row, owner), tokens: tokenBalance(db, owner) }
        }
        spendStudioTokens(db, owner, row.tokens)
        if (row.seller_id) creditStudioTokens(db, row.seller_id, row.tokens)
        const now = clock()
        db.prepare('INSERT INTO studio_stage_licenses VALUES (?, ?, ?, ?, ?, ?)')
          .run(input.id, row.id, owner, now, now + row.days * daysMs, row.uses)
        return { entry: storeEntry(row, owner), tokens: tokenBalance(db, owner) }
      })
    },

    resolve(owner: string, selection: StageSelection, consume = false) {
      if (selection.source === 'generated') {
        const stage = findGenerated(selection.id)
        if (stage?.owner_id !== owner) throw new DomainError(404, 'STAGE_NOT_FOUND')
        if (consume) db.prepare('UPDATE studio_generated_stages SET used_in_performance = 1 WHERE id = ?').run(stage.id)
        return generatedStageView(stage)
      }
      if (selection.source !== 'listing') return withStage(selection)
      const row = listing(selection.id)
      if (row.seller_id !== owner) {
        const license = activeLicense(owner, row.id)
        if (!license) throw new DomainError(403, 'STAGE_LICENSE_REQUIRED')
        if (consume) {
          const used = db.prepare(`UPDATE studio_stage_licenses SET remaining = remaining - 1
            WHERE id = ? AND remaining > 0 AND expires_at > ?`).run(license.id, clock())
          if (!used.changes) throw new DomainError(403, 'STAGE_LICENSE_REQUIRED')
        }
      }
      return { source: 'listing' as const, id: row.id, title: row.title, image: imageUrl(row.id), lighting: 'natural' as const }
    },

    async publish(owner: string, request: IncomingMessage) {
      if (uploadsInFlight >= 2) {
        request.resume()
        throw new DomainError(429, 'STUDIO_WORKER_BUSY')
      }
      uploadsInFlight++
      try {
        const input = await uploadStageImage(request)
        const existing = findListing(input.id)
        if (existing) {
          if (existing.seller_id !== owner) throw new DomainError(409, 'CREATIVE_DUPLICATE_REQUEST')
          return storeEntry(existing, owner)
        }
        const image = await normalize(input.image)
        return writeTransaction(db, () => {
          const saved = findListing(input.id)
          if (saved) {
            if (saved.seller_id !== owner) throw new DomainError(409, 'CREATIVE_DUPLICATE_REQUEST')
            return storeEntry(saved, owner)
          }
          const count = db.prepare('SELECT COUNT(*) AS count FROM studio_stage_listings WHERE seller_id = ?').get(owner)?.count as number
          if (count >= 10) throw new DomainError(409, 'STAGE_LISTING_LIMIT')
          db.prepare('INSERT INTO studio_stage_listings VALUES (?, ?, ?, ?, 1, ?, ?, ?)')
            .run(input.id, owner, input.title, image, input.days, input.uses, clock())
          return storeEntry(listing(input.id), owner)
        })
      } finally {
        uploadsInFlight--
      }
    },

    image(id: string) {
      const row = db.prepare('SELECT image FROM studio_stage_listings WHERE id = ?').get(id)
      if (!row?.image) throw new DomainError(404, 'STAGE_NOT_FOUND')
      return Buffer.from(row.image as Uint8Array)
    },

    generatedImage(id: string, owner?: string) {
      const row = db.prepare(`SELECT image FROM studio_generated_stages
        WHERE id = ? AND (used_in_performance = 1 OR owner_id = ?)`).get(id, owner ?? null)
      if (!row) throw new DomainError(404, 'STAGE_NOT_FOUND')
      return Buffer.from(row.image as Uint8Array)
    },
  }
}

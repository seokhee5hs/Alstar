import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { DomainError } from './domain.ts'

const endpoint = 'https://generativelanguage.googleapis.com/v1beta/interactions'
const imageModel = 'gemini-3.1-flash-image'
const audioModel = 'lyria-3-clip-preview'
const responseLimit = 16 * 1024 * 1024
const run = promisify(execFile)
const interaction = z.object({
  status: z.string().optional(),
  steps: z.array(z.object({ type: z.string(), content: z.array(z.unknown()).optional() })),
})
const media = z.object({ type: z.string(), mime_type: z.string(), data: z.base64() })
const providerErrors = z.array(z.object({ error: z.object({
  message: z.string().optional(),
  details: z.array(z.object({
    '@type': z.string().optional(),
    reason: z.string().optional(),
    violations: z.array(z.object({ quotaValue: z.union([z.string(), z.number()]).optional() })).optional(),
  })).optional(),
}) }))

export const googleApiKey = z.string().regex(/^[A-Za-z0-9._-]{16,200}$/)
export const avatarFraming = z.enum(['portrait', 'full-body'])
export type AvatarFraming = z.infer<typeof avatarFraming>

export type GoogleGeneration = {
  avatars: (key: string, prompt: string, onProgress?: (completed: number) => void, framing?: AvatarFraming) => Promise<Buffer[]>
  stage: (key: string, prompt: string) => Promise<Buffer>
  song: (key: string, prompt: string, seconds: number) => Promise<Buffer>
}

async function parseResponse(response: Response, limit: number): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new DomainError(502, 'CREATIVE_GOOGLE_OUTPUT')
  const chunks: Buffer[] = []
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > limit) {
        await reader.cancel()
        throw new DomainError(502, 'CREATIVE_GOOGLE_OUTPUT')
      }
      chunks.push(Buffer.from(value))
    }
    return JSON.parse(Buffer.concat(chunks, length).toString('utf8'))
  } finally {
    reader.releaseLock()
  }
}

async function readProviderErrors(response: Response) {
  const payload = await parseResponse(response, 16_384).catch(() => null)
  const parsed = providerErrors.safeParse(Array.isArray(payload) ? payload : [payload])
  return parsed.success ? parsed.data.map(item => item.error) : []
}

async function generationError(response: Response) {
  if (response.status === 400 || response.status === 429) {
    const errors = await readProviderErrors(response)
    const details = errors.flatMap(error => error.details ?? [])
    if (response.status === 400) {
      return details.some(detail => detail.reason === 'API_KEY_INVALID')
        ? new DomainError(400, 'CREATIVE_GOOGLE_KEY_REJECTED')
        : new DomainError(422, 'CREATIVE_GOOGLE_REQUEST')
    }
    const zeroQuota = details.some(detail => detail.violations?.some(violation => violation.quotaValue === '0' || violation.quotaValue === 0))
      || errors.some(error => /\blimit:\s*0(?=\s*[,.;\n]|\s*$)/i.test(error.message ?? ''))
    if (zeroQuota) return new DomainError(429, 'CREATIVE_GOOGLE_QUOTA_ZERO')
    if (details.some(detail => detail['@type'] === 'type.googleapis.com/google.rpc.RetryInfo')) {
      return new DomainError(429, 'CREATIVE_GOOGLE_RATE_LIMIT')
    }
    return new DomainError(429, 'CREATIVE_GOOGLE_QUOTA')
  }
  await response.body?.cancel()
  if ([401, 403].includes(response.status)) return new DomainError(403, 'CREATIVE_GOOGLE_ACCESS')
  if (response.status === 404) return new DomainError(422, 'CREATIVE_GOOGLE_REQUEST')
  return new DomainError(502, 'CREATIVE_GOOGLE_UNAVAILABLE')
}

async function normalize(input: Buffer, format: string, filename: string, encoding: string[]) {
  const directory = await mkdtemp(join(tmpdir(), 'alter-stage-google-'))
  try {
    const source = join(directory, 'source')
    const output = join(directory, filename)
    await writeFile(source, input)
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-f', format, '-i', source, ...encoding, output],
      { timeout: 15_000, maxBuffer: 4_096 })
    const bytes = await readFile(output)
    if (bytes.length === 0 || bytes.length > 3 * 1024 * 1024) throw new Error('Invalid normalized media')
    return bytes
  } catch {
    throw new DomainError(502, 'CREATIVE_GOOGLE_OUTPUT')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

export function createGoogleGeneration(request = fetch): GoogleGeneration {
  async function generate(key: string, model: string, prompt: string, kind: 'image' | 'audio', aspectRatio?: '3:4' | '16:9') {
    try {
      const response = await request(endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(100_000),
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key, 'Api-Revision': '2026-05-20' },
        body: JSON.stringify({ model, input: prompt, store: false,
          ...(aspectRatio ? { response_format: { type: 'image', aspect_ratio: aspectRatio } } : {}) }),
      })
      if (!response.ok) throw await generationError(response)
      const parsed = interaction.safeParse(await parseResponse(response, responseLimit).catch(() => null))
      if (!parsed.success) throw new DomainError(502, 'CREATIVE_GOOGLE_OUTPUT')
      const result = parsed.data
      const outputs = result.steps.filter(step => step.type === 'model_output').flatMap(step => step.content ?? [])
      for (const output of outputs) {
        const parsed = media.safeParse(output)
        if (parsed.success && parsed.data.type === kind) return parsed.data
      }
      throw new DomainError(502, 'CREATIVE_GOOGLE_OUTPUT')
    } catch (error) {
      if (error instanceof DomainError) throw error
      throw new DomainError(502, 'CREATIVE_GOOGLE_UNAVAILABLE')
    }
  }

  async function image(key: string, prompt: string, aspectRatio: '3:4' | '16:9', filename: string, encoding: string[]) {
    const result = await generate(key, imageModel, prompt, 'image', aspectRatio)
    const format = { 'image/png': 'png_pipe', 'image/jpeg': 'jpeg_pipe', 'image/webp': 'webp_pipe' }[result.mime_type]
    if (!format) throw new DomainError(502, 'CREATIVE_GOOGLE_OUTPUT')
    return normalize(Buffer.from(result.data, 'base64'), format, filename, encoding)
  }

  return {
    async avatars(key, prompt, onProgress, framing = 'portrait') {
      const images = []
      const composition = framing === 'full-body'
        ? 'Create one photorealistic full-body photograph of a fictional adult music artist standing alone in a front-facing performance pose. Show the entire person from the top of their hair to the soles of both shoes, with clear space above the head, below both feet, and on both sides. Keep all limbs inside the frame. Use a plain, evenly lit backdrop that contrasts with the clothing.'
        : 'Create one photorealistic, chest-up portrait of a fictional adult music artist. Single centered face, plain backdrop.'
      for (const variation of ['natural side lighting', 'warm studio lighting', 'cool studio lighting']) {
        images.push(await image(key, `${composition} Lighting: ${variation}. No lettering. Art direction: ${prompt}. Keep the requested framing even if the art direction mentions a different crop.`,
          '3:4', 'avatar.png', ['-frames:v', '1', '-vf', 'scale=768:768:force_original_aspect_ratio=decrease', '-c:v', 'png']))
        onProgress?.(images.length)
      }
      return images
    },
    stage(key, prompt) {
      return image(key, `Create a wide 16:9 background plate for a music competition stage, viewed straight on from the audience at eye level. Leave a clear central floor area for a performer to be composited later. Show an empty stage with no people, no lettering, and no logos. Art direction: ${prompt}`,
        '16:9', 'stage.jpg', ['-frames:v', '1', '-vf', 'scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,setsar=1', '-c:v', 'mjpeg', '-q:v', '3'])
    },
    async song(key, prompt, seconds) {
      const result = await generate(key, audioModel, prompt, 'audio')
      if (!['audio/mpeg', 'audio/mp3'].includes(result.mime_type)) throw new DomainError(502, 'CREATIVE_GOOGLE_OUTPUT')
      return normalize(Buffer.from(result.data, 'base64'), 'mp3', 'track.mp3',
        ['-vn', '-t', String(seconds), '-af', `afade=t=out:st=${seconds - .4}:d=0.4`, '-c:a', 'libmp3lame', '-b:a', '192k'])
    },
  }
}

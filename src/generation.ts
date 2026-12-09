import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { z } from 'zod'
import { DomainError } from './domain.ts'

const run = promisify(execFile)
const project = fileURLToPath(new URL('../', import.meta.url))
const modelDir = join(project, 'data/studio-model')
const portraitCli = process.env.ALTER_STAGE_DIFFUSION_CLI ?? join(modelDir, 'diffusion/sd-cli')
const portraitWeights = process.env.ALTER_STAGE_DIFFUSION_WEIGHTS ?? join(modelDir, 'diffusion/avatar.gguf')
const melodyWeights = process.env.ALTER_STAGE_MAGENTA_DIR ?? join(modelDir, 'magenta')
const python = process.env.ALTER_STAGE_STUDIO_PYTHON ?? join(modelDir, 'env/bin/python')

export type Generation = {
  avatarsReady: () => boolean
  avatars: (prompt: string, seed: number) => Promise<Buffer[]>
  melody: (seed: number, steps: number, minor: boolean) => Promise<number[]>
}

export const localGeneration: Generation = {
  avatarsReady: () => existsSync(portraitCli) && existsSync(portraitWeights),
  async avatars(prompt, seed) {
    const directory = await mkdtemp(join(tmpdir(), 'alter-stage-avatar-'))
    try {
      await run(portraitCli, [
        '--model', portraitWeights, '--prompt', `Photo of one fictional adult music artist, centered chest-up studio portrait, clear face, plain background, ${prompt}`,
        '--negative-prompt', 'multiple people, collage, text, watermark, blur', '--width', '320', '--height', '384',
        '--steps', '8', '--threads', '4', '--batch-count', '3', '--seed', String(seed),
        '--diffusion-conv-direct', '--vae-conv-direct',
        '--output', join(directory, 'avatar-%d.png'), '--output-begin-idx', '0',
      ], { timeout: 420_000, maxBuffer: 256 * 1024, env: { ...process.env, LD_LIBRARY_PATH: [dirname(portraitCli), process.env.LD_LIBRARY_PATH].filter(Boolean).join(':') } })
      const portraits = await Promise.all([0, 1, 2].map(index => readFile(join(directory, `avatar-${index}.png`))))
      if (portraits.some(image => image.length > 3 * 1024 * 1024 || image.readUInt32BE(0) !== 0x89504e47)) {
        throw new Error('Invalid generated portrait')
      }
      return portraits
    } finally {
      await rm(directory, { force: true, recursive: true })
    }
  },
  async melody(seed, steps, minor) {
    if (!existsSync(join(melodyWeights, 'weights_manifest.json'))) throw new DomainError(503, 'CREATIVE_MODEL_MISSING')
    const result = await run(python, [join(project, 'scripts/generate-melody.py'), melodyWeights, String(seed), String(steps), minor ? 'minor' : 'major'],
      { timeout: 20_000, maxBuffer: 16_384, env: { ...process.env, OPENBLAS_NUM_THREADS: '1' } })
    return z.array(z.number().int().min(0).max(83)).length(steps).parse(JSON.parse(result.stdout))
  },
}

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { z } from 'zod'
import { DomainError } from './domain.ts'

const run = promisify(execFile)
const project = fileURLToPath(new URL('../', import.meta.url))
const modelDir = join(project, 'data/studio-model')
const melodyWeights = process.env.ALTER_STAGE_MAGENTA_DIR ?? join(modelDir, 'magenta')
const python = process.env.ALTER_STAGE_STUDIO_PYTHON ?? join(modelDir, 'env/bin/python')

export type Generation = {
  melody: (seed: number, steps: number, minor: boolean) => Promise<number[]>
}

export const localGeneration: Generation = {
  async melody(seed, steps, minor) {
    if (!existsSync(join(melodyWeights, 'weights_manifest.json'))) throw new DomainError(503, 'CREATIVE_MODEL_MISSING')
    const result = await run(python, [join(project, 'scripts/generate-melody.py'), melodyWeights, String(seed), String(steps), minor ? 'minor' : 'major'],
      { timeout: 20_000, maxBuffer: 16_384, env: { ...process.env, OPENBLAS_NUM_THREADS: '1' } })
    return z.array(z.number().int().min(0).max(83)).length(steps).parse(JSON.parse(result.stdout))
  },
}

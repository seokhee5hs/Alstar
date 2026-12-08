import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { issueSession } from './db.ts'
import { aiJudging, DomainError, matchInput } from './domain.ts'
import type { Actor } from './domain.ts'
import type { createMatchService } from './matches.ts'

const show = JSON.parse(readFileSync(new URL('../public/show.json', import.meta.url), 'utf8')) as { durationMs: number }
export const demoPerformanceDurationMs = show.durationMs

const operator: Actor = { userId: 'demo-system', role: 'operator' }
const entries = [
  { artistId: 'aurora', name: 'Aurora', ownerId: 'demo-creator-a' },
  { artistId: 'nova', name: 'Nova', ownerId: 'demo-creator-b' },
].map(artist => ({
  ...artist,
  performanceVersion: `demo-${artist.artistId}-performance-v3`,
  avatarVersion: `demo-${artist.artistId}-avatar-photo-v1`,
  songVersion: `demo-${artist.artistId}-song-v2`,
  choreographyVersion: `demo-${artist.artistId}-motion-photo-v1`,
  sceneVersion: 'demo-night-stage-photo-v1',
}))

function demoInput() {
  try {
    const file = readFileSync(new URL('../examples/ai-evaluation.json', import.meta.url), 'utf8')
    const judging = aiJudging.parse(JSON.parse(file))
    const audio = readFileSync(new URL('../public/show.mp3', import.meta.url))
    if (createHash('sha256').update(audio).digest('hex') !== judging.audioSha256) {
      throw new Error('Judging report is for a different soundtrack')
    }
    return matchInput.parse({
      entries,
      rules: { version: 'pilot-50-50-v1', audienceWeightBps: 5000, voteSeconds: 30 },
      judging,
    })
  } catch (error) {
    console.error('Demo AI assessment unavailable:', error instanceof Error ? error.message : 'unknown error')
    throw new DomainError(503, 'DEMO_AI_ASSESSMENT_UNAVAILABLE')
  }
}

export const demoViewerId = (matchId: string) => `demo-viewer-${matchId}`

export function startDemo(db: DatabaseSync, matches: ReturnType<typeof createMatchService>, now: number) {
  const { id } = matches.create(demoInput(), operator)
  const match = matches.command(id, operator, 'start', '시연 경기 시작')
  const token = issueSession(db, { userId: demoViewerId(id), role: 'viewer' }, now)
  return { match, token }
}

export function finishDemo(matches: ReturnType<typeof createMatchService>, id: string) {
  return matches.command(id, operator, 'finalize', '시연 투표 마감')
}

export function openDemoVoting(matches: ReturnType<typeof createMatchService>, id: string) {
  const match = matches.readMatch(id)
  if (!match.startedAt || !match.serverTime || Date.parse(match.serverTime) < Date.parse(match.startedAt) + demoPerformanceDurationMs) {
    throw new DomainError(409, 'DEMO_PERFORMANCE_IN_PROGRESS')
  }
  return matches.command(id, operator, 'open-voting', '시연 공연 종료 후 투표 시작')
}

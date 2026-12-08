import { z } from 'zod'

const version = z.string().trim().min(1).max(120)
export const identity = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/)
export const roles = z.enum(['operator', 'viewer'])
const bps = z.number().int().min(0).max(10_000)

const performance = z.strictObject({
  artistId: identity,
  ownerId: identity,
  name: z.string().trim().min(1).max(100),
  performanceVersion: version,
  avatarVersion: version,
  songVersion: version,
  choreographyVersion: version,
  sceneVersion: version,
})

const digest = z.string().regex(/^[a-f0-9]{64}$/)
export const recordedRubric = 'studio-audio-rubric-v1'
const judgingRubrics = {
  'vocal-audio-rubric-v1': { pitch: 4500, timing: 3000, stability: 2500 },
  [recordedRubric]: { melodicClarity: 4000, pitchSteadiness: 3500, signalHeadroom: 2500 },
} as const

export const assessment = z.strictObject({
  performanceVersion: version,
  criteria: z.array(z.strictObject({
    id: z.enum(['pitch', 'timing', 'stability', 'melodicClarity', 'pitchSteadiness', 'signalHeadroom']),
    weightBps: bps,
    scoreBps: bps,
    reason: z.string().trim().min(1).max(500),
  })).length(3),
})

export const aiJudging = z.strictObject({
  source: z.literal('ai'),
  rubricVersion: version,
  inputVersion: version,
  scoresBps: z.tuple([bps, bps]),
  model: version,
  modelSha256: digest,
  audioSha256: digest,
  assessments: z.tuple([assessment, assessment]),
}).superRefine((input, ctx) => {
  input.assessments.forEach(({ criteria }, index) => {
    const rubric = judgingRubrics[input.rubricVersion as keyof typeof judgingRubrics] as Record<string, number> | undefined
    const weightMatches = criteria.every(item => item.weightBps === rubric?.[item.id])
    const distinct = new Set(criteria.map(item => item.id)).size === 3
    const computed = Math.round(criteria.reduce((sum, item) => sum + item.weightBps * item.scoreBps, 0) / 10_000)
    if (!weightMatches || !distinct || computed !== input.scoresBps[index]) {
      ctx.addIssue({ code: 'custom', path: ['assessments', index], message: 'Invalid AI rubric scores' })
    }
  })
})

const suppliedJudging = z.strictObject({
  source: z.enum(['manual', 'mock']),
  rubricVersion: version,
  inputVersion: version,
  scoresBps: z.tuple([bps, bps]),
})

export const matchInput = z.strictObject({
  entries: z.tuple([performance, performance]),
  rules: z.strictObject({
    version,
    voteSeconds: z.number().int().min(1).max(86_400),
    audienceWeightBps: bps,
  }),
  judging: z.discriminatedUnion('source', [suppliedJudging, aiJudging]).optional(),
}).superRefine((input, ctx) => {
  if (input.entries[0].artistId === input.entries[1].artistId) {
    ctx.addIssue({ code: 'custom', path: ['entries'], message: 'Two distinct artists are required' })
  }
  if (input.judging?.source === 'ai') {
    const aligned = input.judging.assessments.every((item, index) =>
      item.performanceVersion === input.entries[index]?.performanceVersion)
    if (!aligned) ctx.addIssue({ code: 'custom', path: ['judging'], message: 'Assessment version mismatch' })
  }
  if (input.rules.audienceWeightBps < 10_000 && !input.judging) {
    ctx.addIssue({ code: 'custom', path: ['judging'], message: 'Judging input is required for a positive judging weight' })
  }
})

export const ballotInput = z.strictObject({ slot: z.literal([1, 2]) })
export type Slot = z.infer<typeof ballotInput>['slot']
export type MatchInput = z.infer<typeof matchInput>
export type Actor = { userId: string; role: z.infer<typeof roles> }

export class DomainError extends Error {
  status: number
  code: string

  constructor(status: number, code: string) {
    super(code)
    this.status = status
    this.code = code
  }
}

export function calculateResult(input: MatchInput, votes: [number, number], finalizedAt: number) {
  const totalVotes = votes[0] + votes[1]
  const audienceWeight = BigInt(input.rules.audienceWeightBps)
  const judgingWeight = 10_000n - audienceWeight
  const denominator = BigInt(totalVotes || 2)
  const judgeScores = input.judging?.scoresBps

  const scale = 10_000n * denominator
  const round = (value: bigint, divisor: bigint) => Number((value + divisor / 2n) / divisor)

  // Keep the comparison exact even when two displayed scores round to the same value.
  function tallySlot(slot: Slot) {
    const index = slot === 1 ? 0 : 1
    const rawJudge = judgeScores?.[index]
    const shareNumerator = BigInt(totalVotes === 0 ? 1 : votes[index])
    const audience = shareNumerator * 10_000n * audienceWeight
    const judge = BigInt(rawJudge ?? 0) * judgingWeight * denominator
    return {
      exact: audience + judge,
      standing: {
        slot,
        votes: votes[index],
        scoreBps: round(audience + judge, scale),
        breakdown: {
          audienceShareBps: round(shareNumerator * 10_000n, denominator),
          audienceContributionBps: round(audience, scale),
          judgeScoreBps: judgingWeight > 0n ? rawJudge ?? null : null,
          judgingContributionBps: round(judge, scale),
        },
      },
    }
  }

  const first = tallySlot(1)
  const second = tallySlot(2)
  const winnerSlot: Slot | null = first.exact === second.exact ? null : first.exact > second.exact ? 1 : 2

  return {
    outcome: winnerSlot === null ? 'TIE' as const : 'WIN' as const,
    winnerSlot,
    slots: [first.standing, second.standing],
    totalVotes,
    ruleVersion: input.rules.version,
    judging: judgingWeight > 0n ? input.judging : undefined,
    finalizedAt: new Date(finalizedAt).toISOString(),
  }
}

export type MatchResult = ReturnType<typeof calculateResult>

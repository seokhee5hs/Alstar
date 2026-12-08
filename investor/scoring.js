export const virtualBallots = [0, 1, 0, 0, 1, 0, 1, 0, 1, 0]

export function tallyDemo(judgeScores, viewerSlot) {
  if (viewerSlot !== 0 && viewerSlot !== 1) throw new RangeError('Choose one performer before tallying')
  const virtual = [0, 0]
  for (const slot of virtualBallots) virtual[slot]++
  const totalVotes = virtualBallots.length + 1
  const scores = virtual.map((virtualVotes, slot) => {
    const viewerVotes = Number(slot === viewerSlot)
    const votes = virtualVotes + viewerVotes
    const raw = judgeScores[slot]
    const exact = raw * totalVotes + votes * 10_000
    return {
      slot, votes, virtualVotes, viewerVotes, raw, exact,
      priorShare: Math.round(virtualVotes * 10_000 / virtualBallots.length),
      share: Math.round(votes * 10_000 / totalVotes),
      judgePoints: Math.round(raw / 2),
      audiencePoints: Math.round(votes * 5000 / totalVotes),
      total: Math.round(exact / (totalVotes * 2)),
    }
  })
  const lead = scores[0].exact - scores[1].exact
  return { scores, totalVotes, winner: lead === 0 ? null : lead > 0 ? 0 : 1 }
}

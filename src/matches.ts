import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { writeTransaction } from './db.ts'
import { calculateResult, DomainError } from './domain.ts'
import type { Actor, MatchInput, MatchResult, Slot } from './domain.ts'

type StoredState = 'DRAFT' | 'PERFORMING' | 'VOTING' | 'FINAL'
type MatchRow = {
  id: string
  state: StoredState
  input_json: string
  started_at: number | null
  vote_opens_at: number | null
  vote_closes_at: number | null
  result_json: string | null
}
type BallotRow = { slot: Slot; submitted_at: number }

function currentState(row: MatchRow, now: number) {
  if (row.state === 'VOTING' && row.vote_closes_at !== null && now >= row.vote_closes_at) {
    return 'TALLYING'
  }
  return row.state
}

function requireOperator(actor: Actor) {
  if (actor.role !== 'operator') throw new DomainError(403, 'OPERATOR_REQUIRED')
}

function timestamp(value: number | null) {
  return value === null ? null : new Date(value).toISOString()
}

function receipt(row: BallotRow) {
  return { slot: row.slot, submittedAt: new Date(row.submitted_at).toISOString() }
}

export function createMatchService(db: DatabaseSync, clock = Date.now) {
  function findMatch(id: string) {
    const row = db.prepare(`
      SELECT matches.*, match_results.result_json
      FROM matches LEFT JOIN match_results ON match_results.match_id = matches.id
      WHERE matches.id = ?
    `).get(id) as MatchRow | undefined
    if (!row) throw new DomainError(404, 'MATCH_NOT_FOUND')
    return row
  }

  function readMatch(id: string) {
    const row = findMatch(id)
    const now = clock()
    const input = JSON.parse(row.input_json) as MatchInput
    return {
      id: row.id,
      state: currentState(row, now),
      serverTime: timestamp(now),
      startedAt: timestamp(row.started_at),
      voteOpensAt: timestamp(row.vote_opens_at),
      voteClosesAt: timestamp(row.vote_closes_at),
      entries: input.entries.map(({ ownerId, ...performance }, index) => ({
        slot: index + 1,
        ...performance,
      })),
      rules: input.rules,
      judging: input.judging && {
        source: input.judging.source,
        rubricVersion: input.judging.rubricVersion,
        inputVersion: input.judging.inputVersion,
      },
      result: row.result_json ? JSON.parse(row.result_json) as MatchResult : null,
    }
  }

  function recordEvent(
    id: string,
    actor: Actor,
    from: StoredState | 'TALLYING' | null,
    to: StoredState,
    now: number,
    reason: string,
  ) {
    db.prepare(`
      INSERT INTO match_events (match_id, actor_id, from_state, to_state, occurred_at, reason)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, actor.userId, from, to, now, reason)
  }

  function findBallot(id: string, userId: string) {
    return db.prepare(
      `SELECT slot, submitted_at FROM ballots WHERE match_id = ? AND
        (voter_id = ? OR voter_id IN (SELECT legacy_id FROM account_legacy_owners WHERE account_id = ?))
        ORDER BY submitted_at LIMIT 1`,
    ).get(id, userId, userId) as BallotRow | undefined
  }

  return {
    readMatch,

    create(input: MatchInput, actor: Actor) {
      requireOperator(actor)
      const id = randomUUID()
      writeTransaction(db, () => {
        db.prepare("INSERT INTO matches (id, state, input_json) VALUES (?, 'DRAFT', ?)").run(
          id, JSON.stringify(input),
        )
        const insertSlot = db.prepare(
          'INSERT INTO match_slots (match_id, slot, artist_id) VALUES (?, ?, ?)',
        )
        input.entries.forEach((entry, index) => insertSlot.run(id, index + 1, entry.artistId))
        recordEvent(id, actor, null, 'DRAFT', clock(), '경기 생성')
      })
      return readMatch(id)
    },

    command(id: string, actor: Actor, command: 'start' | 'open-voting' | 'finalize', reason: string, scheduledOpenAt?: number) {
      requireOperator(actor)
      writeTransaction(db, () => {
        const row = findMatch(id)
        const now = clock()
        const state = currentState(row, now)
        const input = JSON.parse(row.input_json) as MatchInput

        switch (command) {
          case 'start':
            if (row.started_at !== null) return
            if (state !== 'DRAFT') throw new DomainError(409, 'INVALID_MATCH_STATE')
            db.prepare("UPDATE matches SET state = 'PERFORMING', started_at = ? WHERE id = ?").run(now, id)
            recordEvent(id, actor, state, 'PERFORMING', now, reason)
            break
          case 'open-voting':
            if (row.vote_opens_at !== null) return
            if (state !== 'PERFORMING') throw new DomainError(409, 'INVALID_MATCH_STATE')
            const opensAt = scheduledOpenAt ?? now
            if (opensAt > now) throw new DomainError(409, 'INVALID_MATCH_STATE')
            db.prepare(`
              UPDATE matches SET state = 'VOTING', vote_opens_at = ?, vote_closes_at = ?
              WHERE id = ?
            `).run(opensAt, opensAt + input.rules.voteSeconds * 1000, id)
            recordEvent(id, actor, state, 'VOTING', now, reason)
            break
          case 'finalize': {
            if (state === 'FINAL') return
            if (state !== 'TALLYING') throw new DomainError(409, 'INVALID_MATCH_STATE')
            const votes: [number, number] = [0, 0]
            const counts = db.prepare(`
              SELECT slot, COUNT(*) AS count FROM ballots WHERE match_id = ? GROUP BY slot
            `).all(id) as { slot: Slot; count: number }[]
            for (const { slot, count } of counts) votes[slot === 1 ? 0 : 1] = count
            const result = calculateResult(input, votes, now)
            db.prepare('INSERT INTO match_results VALUES (?, ?)').run(id, JSON.stringify(result))
            db.prepare("UPDATE matches SET state = 'FINAL' WHERE id = ?").run(id)
            recordEvent(id, actor, state, 'FINAL', now, reason)
            break
          }
        }
      })
      return readMatch(id)
    },

    castBallot(id: string, actor: Actor, slot: Slot) {
      return writeTransaction(db, () => {
        const row = findMatch(id)
        const prior = findBallot(id, actor.userId)
        if (prior) {
          if (prior.slot !== slot) throw new DomainError(409, 'BALLOT_ALREADY_CAST')
          return { created: false, ballot: receipt(prior) }
        }

        const now = clock()
        if (currentState(row, now) !== 'VOTING') throw new DomainError(409, 'VOTING_NOT_OPEN')
        const input = JSON.parse(row.input_json) as MatchInput
        const linked = db.prepare('SELECT legacy_id FROM account_legacy_owners WHERE account_id = ?').all(actor.userId)
        const ownedIds = new Set([actor.userId, ...linked.map(record => record.legacy_id)])
        if (input.entries.some(entry => ownedIds.has(entry.ownerId))) {
          throw new DomainError(403, 'PARTICIPANT_CANNOT_VOTE')
        }
        db.prepare('INSERT INTO ballots (match_id, voter_id, slot, submitted_at) VALUES (?, ?, ?, ?)')
          .run(id, actor.userId, slot, now)
        return { created: true, ballot: receipt({ slot, submitted_at: now }) }
      })
    },

    readBallot(id: string, actor: Actor) {
      findMatch(id)
      const row = findBallot(id, actor.userId)
      return row ? receipt(row) : null
    },
  }
}

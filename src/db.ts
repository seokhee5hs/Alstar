import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { Actor } from './domain.ts'

const practiceTable = `
  CREATE TABLE IF NOT EXISTS studio_practice_matches (
    match_id TEXT PRIMARY KEY REFERENCES studio_matches(match_id),
    original_id TEXT NOT NULL,
    participant_copy_id TEXT NOT NULL UNIQUE REFERENCES studio_performances(id),
    opponent_copy_id TEXT NOT NULL UNIQUE REFERENCES studio_performances(id),
    opponent_original_id TEXT NOT NULL REFERENCES studio_performances(id),
    sample_stage_id TEXT NOT NULL DEFAULT '',
    simulated_audience INTEGER NOT NULL DEFAULT 0 CHECK (simulated_audience IN (0, 1)),
    UNIQUE (original_id, sample_stage_id, simulated_audience)
  ) STRICT;
`

export function openDatabase(path = process.env.DATABASE_PATH ?? 'data/alter-stage.sqlite') {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      email_verified_at INTEGER
    ) STRICT;
    CREATE TABLE IF NOT EXISTS account_action_tokens (
      token_hash TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      purpose TEXT NOT NULL CHECK (purpose IN ('verify-email', 'reset-password')),
      issued_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS account_action_tokens_by_account ON account_action_tokens(account_id, purpose, issued_at);
    CREATE TABLE IF NOT EXISTS account_legacy_owners (
      legacy_id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      linked_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS account_legacy_owners_by_account ON account_legacy_owners (account_id);
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('operator', 'viewer')),
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY,
      state TEXT NOT NULL CHECK (state IN ('DRAFT', 'PERFORMING', 'VOTING', 'FINAL')),
      input_json TEXT NOT NULL,
      started_at INTEGER,
      vote_opens_at INTEGER,
      vote_closes_at INTEGER
    ) STRICT;
    CREATE TABLE IF NOT EXISTS match_slots (
      match_id TEXT NOT NULL REFERENCES matches(id),
      slot INTEGER NOT NULL CHECK (slot IN (1, 2)),
      artist_id TEXT NOT NULL,
      PRIMARY KEY (match_id, slot),
      UNIQUE (match_id, artist_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS ballots (
      match_id TEXT NOT NULL,
      voter_id TEXT NOT NULL,
      slot INTEGER NOT NULL,
      submitted_at INTEGER NOT NULL,
      PRIMARY KEY (match_id, voter_id),
      FOREIGN KEY (match_id, slot) REFERENCES match_slots(match_id, slot)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS match_results (
      match_id TEXT PRIMARY KEY REFERENCES matches(id),
      result_json TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS studio_creative_balance (
      account_id TEXT PRIMARY KEY REFERENCES accounts(id),
      remaining INTEGER NOT NULL CHECK (remaining >= 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS studio_creative_jobs (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      kind TEXT NOT NULL CHECK (kind IN ('avatar', 'music', 'motion')),
      result_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS studio_creative_jobs_owner ON studio_creative_jobs(account_id, created_at);
    CREATE TABLE IF NOT EXISTS studio_generated_portraits (
      job_id TEXT NOT NULL REFERENCES studio_creative_jobs(id),
      candidate INTEGER NOT NULL CHECK (candidate BETWEEN 0 AND 2),
      png BLOB NOT NULL,
      PRIMARY KEY (job_id, candidate)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS studio_generated_tracks (
      job_id TEXT PRIMARY KEY REFERENCES studio_creative_jobs(id),
      mp3 BLOB NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS studio_avatars (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      job_id TEXT NOT NULL REFERENCES studio_creative_jobs(id),
      candidate INTEGER NOT NULL,
      identity_ref INTEGER NOT NULL CHECK (identity_ref BETWEEN 0 AND 2),
      name TEXT NOT NULL,
      hair TEXT NOT NULL,
      outfit TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE (account_id, job_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS studio_stage_listings (
      id TEXT PRIMARY KEY,
      seller_id TEXT REFERENCES accounts(id),
      title TEXT NOT NULL,
      image BLOB,
      tokens INTEGER NOT NULL CHECK (tokens > 0),
      days INTEGER NOT NULL CHECK (days > 0),
      uses INTEGER NOT NULL CHECK (uses > 0),
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS studio_stage_licenses (
      id TEXT PRIMARY KEY,
      listing_id TEXT NOT NULL REFERENCES studio_stage_listings(id),
      buyer_id TEXT NOT NULL REFERENCES accounts(id),
      purchased_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      remaining INTEGER NOT NULL CHECK (remaining >= 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS studio_stage_licenses_buyer
      ON studio_stage_licenses (buyer_id, listing_id, expires_at);
    CREATE TABLE IF NOT EXISTS studio_generated_stages (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES accounts(id),
      title TEXT NOT NULL,
      image BLOB NOT NULL,
      created_at INTEGER NOT NULL,
      used_in_performance INTEGER NOT NULL DEFAULT 0 CHECK (used_in_performance IN (0, 1))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS studio_generated_stages_owner ON studio_generated_stages(owner_id, created_at);
    CREATE TABLE IF NOT EXISTS studio_performances (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      artist_name TEXT NOT NULL,
      title TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      image BLOB NOT NULL,
      audio BLOB NOT NULL,
      audio_sha TEXT NOT NULL,
      analysis_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS studio_performance_creative (
      performance_id TEXT PRIMARY KEY REFERENCES studio_performances(id),
      snapshot_json TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS studio_removed_performances (
      performance_id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      removed_at INTEGER NOT NULL,
      retained INTEGER NOT NULL CHECK (retained IN (0, 1))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS studio_entries (
      performance_id TEXT PRIMARY KEY REFERENCES studio_performances(id),
      owner_id TEXT NOT NULL,
      entered_at INTEGER NOT NULL,
      match_id TEXT REFERENCES matches(id),
      slot INTEGER CHECK (slot IN (1, 2)),
      UNIQUE (match_id, slot)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS studio_one_waiting_per_owner
      ON studio_entries (owner_id) WHERE match_id IS NULL;
    CREATE TABLE IF NOT EXISTS studio_matches (
      match_id TEXT PRIMARY KEY REFERENCES matches(id),
      vote_opens_at INTEGER NOT NULL
    ) STRICT;
    ${practiceTable}
    CREATE TABLE IF NOT EXISTS studio_showcases (
      match_id TEXT PRIMARY KEY REFERENCES studio_matches(match_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS match_events (
      id INTEGER PRIMARY KEY,
      match_id TEXT NOT NULL REFERENCES matches(id),
      actor_id TEXT NOT NULL,
      from_state TEXT,
      to_state TEXT NOT NULL,
      occurred_at INTEGER NOT NULL,
      reason TEXT NOT NULL
    ) STRICT;
  `)
  writeTransaction(db, () => {
    const columns = db.prepare('PRAGMA table_info(accounts)').all()
    if (!columns.some(column => column.name === 'email_verified_at')) {
      db.exec('ALTER TABLE accounts ADD COLUMN email_verified_at INTEGER')
    }
    const practiceColumns = db.prepare('PRAGMA table_info(studio_practice_matches)').all()
    if (!practiceColumns.some(column => column.name === 'simulated_audience')) {
      const sampleStage = practiceColumns.some(column => column.name === 'sample_stage_id') ? 'sample_stage_id' : "''"
      db.exec(`
        ALTER TABLE studio_practice_matches RENAME TO previous_studio_practice_matches;
        ${practiceTable}
        INSERT INTO studio_practice_matches
          (match_id, original_id, participant_copy_id, opponent_copy_id, opponent_original_id, sample_stage_id)
          SELECT match_id, original_id, participant_copy_id, opponent_copy_id, opponent_original_id, ${sampleStage}
          FROM previous_studio_practice_matches;
        DROP TABLE previous_studio_practice_matches;
      `)
    }
  })
  return db
}

export function writeTransaction<T>(db: DatabaseSync, write: () => T): T {
  const nested = db.isTransaction
  db.exec(nested ? 'SAVEPOINT stage_write' : 'BEGIN IMMEDIATE')
  try {
    const result = write()
    db.exec(nested ? 'RELEASE stage_write' : 'COMMIT')
    return result
  } catch (error) {
    db.exec(nested ? 'ROLLBACK TO stage_write; RELEASE stage_write' : 'ROLLBACK')
    throw error
  }
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

export function issueSession(db: DatabaseSync, actor: Actor, now = Date.now(), lifetimeMs = 24 * 60 * 60 * 1000) {
  const token = randomBytes(32).toString('base64url')
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run(
    hashToken(token), actor.userId, actor.role, now + lifetimeMs,
  )
  return token
}

export function resolveSession(db: DatabaseSync, authorization: string | undefined, now: number) {
  const token = authorization?.match(/^Bearer ([a-zA-Z0-9_-]{43})$/i)?.[1]
  if (!token) return undefined

  const session = db.prepare(
    'SELECT user_id, role FROM sessions WHERE token_hash = ? AND expires_at > ?',
  ).get(hashToken(token), now) as { user_id: string; role: Actor['role'] } | undefined
  if (session) return { userId: session.user_id, role: session.role }
}

export function revokeSession(db: DatabaseSync, token: string) {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token))
}

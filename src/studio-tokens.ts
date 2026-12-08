import type { DatabaseSync } from 'node:sqlite'
import { DomainError } from './domain.ts'

const studioAllowance = 5

export function tokenBalance(db: DatabaseSync, owner: string) {
  const row = db.prepare('SELECT remaining FROM studio_creative_balance WHERE account_id = ?').get(owner) as { remaining: number } | undefined
  return row?.remaining ?? studioAllowance
}

export function spendStudioTokens(db: DatabaseSync, owner: string, cost: number) {
  if (!db.isTransaction) throw new Error('Token spending requires a transaction')
  db.prepare('INSERT OR IGNORE INTO studio_creative_balance VALUES (?, ?)').run(owner, studioAllowance)
  const paid = db.prepare('UPDATE studio_creative_balance SET remaining = remaining - ? WHERE account_id = ? AND remaining >= ?')
    .run(cost, owner, cost)
  if (!paid.changes) throw new DomainError(409, 'CREATIVE_NO_TOKENS')
}

export function creditStudioTokens(db: DatabaseSync, owner: string, amount: number) {
  if (!db.isTransaction) throw new Error('Token credit requires a transaction')
  db.prepare(`INSERT INTO studio_creative_balance VALUES (?, ?)
    ON CONFLICT(account_id) DO UPDATE SET remaining = remaining + ?`).run(owner, studioAllowance + amount, amount)
}

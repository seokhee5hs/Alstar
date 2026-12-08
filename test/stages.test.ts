import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { openDatabase, writeTransaction } from '../src/db.ts'
import { DomainError } from '../src/domain.ts'
import { createStages } from '../src/stages.ts'
import { tokenBalance } from '../src/studio-tokens.ts'

test('stage licenses charge once, enforce limits, and never consume a rolled-back placement', () => {
  const db = openDatabase(':memory:')
  try {
    let now = Date.UTC(2026, 0, 1)
    const stages = createStages(db, () => now)
    for (const owner of ['buyer', 'seller']) {
      db.prepare('INSERT INTO accounts (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)')
        .run(owner, owner + '@example.test', 'fixture', now)
    }
    const listingId = randomUUID()
    db.prepare('INSERT INTO studio_stage_listings VALUES (?, ?, ?, NULL, ?, ?, ?, ?)')
      .run(listingId, 'seller', 'Gallery', 1, 2, 1, now)
    const selection = { source: 'listing', id: listingId } as const
    const notLicensed = (error: unknown) => error instanceof DomainError && error.code === 'STAGE_LICENSE_REQUIRED'
    assert.throws(() => stages.resolve('buyer', selection), notLicensed)
    const purchase = { id: randomUUID(), listingId }
    assert.equal(stages.buy('buyer', purchase).tokens, 4)
    assert.equal(stages.buy('buyer', purchase).tokens, 4)
    assert.equal(stages.buy('buyer', { ...purchase, id: randomUUID() }).tokens, 4)
    assert.equal(tokenBalance(db, 'seller'), 6)
    assert.throws(() => writeTransaction(db, () => {
      stages.resolve('buyer', selection, true)
      throw new Error('Use rolled back')
    }), /rolled back/)
    assert.equal(stages.resolve('buyer', selection).title, 'Gallery')
    writeTransaction(db, () => stages.resolve('buyer', selection, true))
    assert.throws(() => stages.resolve('buyer', selection), notLicensed)

    const renewal = { id: randomUUID(), listingId }
    assert.equal(stages.buy('buyer', renewal).tokens, 3)
    now += 2 * 86_400_000
    assert.throws(() => stages.resolve('buyer', selection), notLicensed)
    assert.equal(stages.resolve('seller', selection).title, 'Gallery')
    assert.equal(stages.compose({ mode: 'prompt', prompt: '보라색 조명이 비치는 사막' }).id, 'desert')
    assert.notEqual(stages.compose({ mode: 'random', prior: 'desert' }).id, 'desert')
  } finally {
    db.close()
  }
})

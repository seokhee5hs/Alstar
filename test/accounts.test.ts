import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import type { MailPurpose } from '../src/account-mail.ts'
import { createApi } from '../src/api.ts'
import { openDatabase } from '../src/db.ts'

test('the email migration leaves existing accounts unverified', () => {
  const directory = mkdtempSync(join(tmpdir(), 'alter-stage-account-test-'))
  const path = join(directory, 'test.sqlite')
  const before = new DatabaseSync(path)
  before.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
    INSERT INTO accounts VALUES ('old', 'old@example.test', 'fixture', 1);
  `)
  before.close()
  const after = openDatabase(path)
  assert.equal(after.prepare("SELECT email_verified_at FROM accounts WHERE id = 'old'").get()?.email_verified_at, null)
  after.close()
  rmSync(directory, { recursive: true, force: true })
})

test('verification and password reset are expiring, one-use flows with server-side session revocation', async t => {
  const db = openDatabase(':memory:')
  let now = Date.UTC(2026, 0, 1)
  const mail: { address: string; purpose: MailPurpose; token: string }[] = []
  const server = createApi(db, () => now, undefined, false, false, {
    async send(address, purpose, token) {
      mail.push({ address, purpose, token })
    },
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()))
    db.close()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const base = `http://127.0.0.1:${address.port}/api/v1/account`
  function get(cookie: string) {
    return fetch(base, { headers: { cookie } }).then(response => response.json())
  }
  async function post(route: string, body: object = {}, cookie?: string) {
    const headers: Record<string, string> = {
      'content-type': 'application/json', 'x-alter-stage-account': '1',
    }
    if (cookie) headers.cookie = cookie
    const response = await fetch(`${base}/${route}`, { method: 'POST', headers, body: JSON.stringify(body) })
    return { status: response.status, body: await response.json(), cookie: response.headers.getSetCookie()[0]?.split(';')[0] }
  }
  const loginInfo = { email: 'artist@example.test', password: 'correct-demo-password' }
  const signup = await post('register', loginInfo)
  assert.equal(signup.status, 201)
  assert.equal(signup.body.verificationEmailSent, true)
  assert.equal(signup.body.account.emailVerified, false)
  assert.ok(signup.cookie)
  const first = mail[0]
  assert.equal(first?.purpose, 'verify-email')
  assert.ok(first && !JSON.stringify(signup.body).includes(first.token))
  assert.equal(db.prepare('SELECT count(*) AS count FROM account_action_tokens WHERE token_hash = ?').get(first.token)?.count, 0)
  assert.equal((await post('resend-verification', {}, signup.cookie)).body.sent, false)
  assert.equal(mail.length, 1)
  assert.equal((await post('reset-password', { token: first.token, password: 'replacement password' })).status, 400)

  now += 24 * 60 * 60_000 + 1
  assert.equal((await post('verify-email', { token: first.token })).status, 400)
  assert.equal((await post('resend-verification', {}, signup.cookie)).body.sent, true)
  const next = mail[1]
  assert.ok(next)
  const uses = await Promise.all([post('verify-email', { token: next.token }), post('verify-email', { token: next.token })])
  assert.deepEqual(uses.map(item => item.status).sort(), [200, 400])
  assert.equal((await get(signup.cookie)).account.emailVerified, true)
  const secondDevice = await post('login', loginInfo)
  assert.ok(secondDevice.cookie)
  assert.equal(secondDevice.body.account.emailVerified, true)

  const unknown = await post('forgot-password', { email: 'unknown@example.test' })
  const known = await post('forgot-password', { email: loginInfo.email })
  assert.equal(unknown.status, 202)
  assert.equal(known.status, 202)
  assert.deepEqual(known.body, unknown.body)
  const reset = mail.find(item => item.purpose === 'reset-password')
  assert.ok(reset)
  assert.equal(reset.address, loginInfo.email)
  assert.equal((await post('verify-email', { token: reset.token })).status, 400)
  now += 20 * 60_000 + 1
  assert.equal((await post('reset-password', { token: reset.token, password: 'replacement password' })).status, 400)
  await post('forgot-password', { email: loginInfo.email })
  const valid = mail.at(-1)
  assert.ok(valid && valid.token !== reset.token)
  const newPassword = 'replacement password'
  assert.equal((await post('reset-password', { token: valid.token, password: newPassword })).status, 200)
  assert.equal((await post('reset-password', { token: valid.token, password: newPassword })).status, 400)
  assert.equal((await get(signup.cookie)).account, null)
  assert.equal((await get(secondDevice.cookie)).account, null)
  assert.equal((await post('login', loginInfo)).status, 401)
  const recovered = await post('login', { ...loginInfo, password: newPassword })
  assert.equal(recovered.status, 200)
  assert.equal(recovered.body.account.emailVerified, true)
})

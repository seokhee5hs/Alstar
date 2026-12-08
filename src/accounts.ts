import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { issueSession, resolveSession, revokeSession, writeTransaction } from './db.ts'
import { DomainError } from './domain.ts'
import type { AccountMail, MailPurpose } from './account-mail.ts'

const tokenFormat = /^[a-zA-Z0-9_-]{43}$/
const cookieName = 'alter_stage_session'
const days = 30
const second = 1000
const credentialsExpiry = days * 24 * 60 * 60 * second
const throttleExpiry = 15 * 60 * second
const fallbackPassword = `${'0'.repeat(32)}.${'0'.repeat(128)}`

const email = z.string().trim().toLowerCase().pipe(z.email().max(254))
export const registerInput = z.strictObject({ email, password: z.string().min(10).max(128) })
export const loginInput = z.strictObject({ email, password: z.string().min(1).max(128) })
export const claimInput = z.strictObject({ token: z.string().regex(tokenFormat) })
export const forgotInput = z.strictObject({ email })
export const resetInput = claimInput.extend({ password: z.string().min(10).max(128) })
const actionLifetimes = { 'verify-email': 24 * 60 * 60 * second, 'reset-password': 20 * 60 * second }
const resendCooldown = 60 * second
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')
type Credentials = z.infer<typeof loginInput>

function cookieToken(request: IncomingMessage) {
  const entry = request.headers.cookie?.split(/;\s*/).find(value => value.startsWith(`${cookieName}=`))
  const token = entry?.slice(cookieName.length + 1)
  return token && tokenFormat.test(token) ? token : undefined
}

export function sessionCookie(token = '', secure = false) {
  return `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? credentialsExpiry / second : 0}${secure ? '; Secure' : ''}`
}

export function createAccounts(db: DatabaseSync, clock: () => number, mail?: AccountMail) {
  const attempts = new Map<string, { count: number; expires: number }>()
  let activeHashes = 0

  function limit(key: string, threshold: number) {
    const now = clock()
    if (attempts.size >= 3000) {
      for (const [id, item] of attempts) if (item.expires <= now) attempts.delete(id)
      if (attempts.size >= 3000 && !attempts.has(key)) throw new DomainError(429, 'ACCOUNT_RETRY_LATER')
    }
    const prior = attempts.get(key)
    if (!prior || prior.expires <= now) {
      attempts.set(key, { count: 1, expires: now + throttleExpiry })
    } else {
      if (prior.count >= threshold) throw new DomainError(429, 'ACCOUNT_RETRY_LATER')
      prior.count++
    }
  }

  async function derive(password: string, salt: string) {
    if (activeHashes >= 4) throw new DomainError(429, 'ACCOUNT_RETRY_LATER')
    activeHashes++
    try {
      return await new Promise<Buffer>((resolve, reject) => {
        scrypt(password, Buffer.from(salt, 'hex'), 64, {
          N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024,
        }, (error, key) => error ? reject(error) : resolve(key))
      })
    } finally {
      activeHashes--
    }
  }

  function session(id: string, emailAddress: string, request: IncomingMessage) {
    const prior = cookieToken(request)
    if (prior) revokeSession(db, prior)
    return { account: { id, email: emailAddress, emailVerified: isVerified(id) }, token: issueSession(db, { userId: id, role: 'viewer' }, clock(), credentialsExpiry) }
  }

  function identify(request: IncomingMessage) {
    const token = cookieToken(request)
    const actor = resolveSession(db, token && `Bearer ${token}`, clock())
    if (!actor) return undefined
    const row = db.prepare('SELECT id, email, email_verified_at FROM accounts WHERE id = ?').get(actor.userId)
    if (!row) return undefined
    return { actor, account: { id: actor.userId, email: row.email as string, emailVerified: row.email_verified_at !== null } }
  }

  function requireAccount(request: IncomingMessage) {
    const actor = identify(request)?.actor
    if (!actor) throw new DomainError(401, 'ACCOUNT_REQUIRED')
    return actor
  }

  function isVerified(id: string) {
    const row = db.prepare('SELECT email_verified_at FROM accounts WHERE id = ?').get(id)
    return Boolean(row && row.email_verified_at !== null)
  }

  async function sendAction(accountId: string, address: string, purpose: MailPurpose) {
    if (!mail) return false
    const now = clock()
    const token = randomBytes(32).toString('base64url')
    const hash = hashToken(token)
    const issued = writeTransaction(db, () => {
      const recent = db.prepare(`
        SELECT 1 FROM account_action_tokens WHERE account_id = ? AND purpose = ? AND issued_at > ?
        LIMIT 1
      `).get(accountId, purpose, now - resendCooldown)
      if (recent || (purpose === 'verify-email' && isVerified(accountId))) return false
      db.prepare('DELETE FROM account_action_tokens WHERE expires_at <= ?').run(now)
      db.prepare('INSERT INTO account_action_tokens VALUES (?, ?, ?, ?, ?)')
        .run(hash, accountId, purpose, now, now + actionLifetimes[purpose])
      return true
    })
    if (!issued) return false
    try {
      await mail.send(address, purpose, token)
      return true
    } catch {
      db.prepare('DELETE FROM account_action_tokens WHERE token_hash = ?').run(hash)
      console.error('Account email delivery failed', purpose)
      return false
    }
  }

  function actionAccount(token: string, purpose: MailPurpose) {
    const row = db.prepare(`
      SELECT account_id FROM account_action_tokens WHERE token_hash = ? AND purpose = ? AND expires_at > ?
    `).get(hashToken(token), purpose, clock())
    if (!row) throw new DomainError(400, 'ACCOUNT_LINK_INVALID')
    return row.account_id as string
  }

  return {
    identify,
    requireAccount,

    requireVerifiedAccount(request: IncomingMessage) {
      const identity = identify(request)
      if (!identity) throw new DomainError(401, 'ACCOUNT_REQUIRED')
      if (!identity.account.emailVerified) throw new DomainError(403, 'ACCOUNT_EMAIL_UNVERIFIED')
      return identity.actor
    },

    async register(input: Credentials, request: IncomingMessage) {
      limit(`register:${request.socket.remoteAddress}`, 20)
      const salt = randomBytes(16).toString('hex')
      const hashed = await derive(input.password, salt)
      const createdAccount = writeTransaction(db, () => {
        const id = `account-${randomUUID()}`
        const created = db.prepare(`INSERT INTO accounts (id, email, password_hash, created_at)
          VALUES (?, ?, ?, ?) ON CONFLICT(email) DO NOTHING`)
          .run(id, input.email, `${salt}.${hashed.toString('hex')}`, clock())
        if (!created.changes) throw new DomainError(409, 'ACCOUNT_EXISTS')
        return session(id, input.email, request)
      })
      const verificationEmailSent = await sendAction(createdAccount.account.id, input.email, 'verify-email')
      return { ...createdAccount, verificationEmailSent }
    },

    async login(input: Credentials, request: IncomingMessage) {
      limit(`login-ip:${request.socket.remoteAddress}`, 120)
      const emailKey = `login-email:${input.email}`
      limit(emailKey, 12)
      const row = db.prepare('SELECT id, password_hash FROM accounts WHERE email = ?').get(input.email)
      const [salt, stored] = ((row?.password_hash as string | undefined) ?? fallbackPassword).split('.')
      const computed = await derive(input.password, salt ?? '')
      if (!timingSafeEqual(computed, Buffer.from(stored ?? '', 'hex')) || !row) {
        throw new DomainError(401, 'ACCOUNT_INVALID_CREDENTIALS')
      }
      attempts.delete(emailKey)
      return writeTransaction(db, () => {
        const samePassword = db.prepare('SELECT 1 FROM accounts WHERE id = ? AND password_hash = ?')
          .get(row.id as string, row.password_hash as string)
        if (!samePassword) throw new DomainError(401, 'ACCOUNT_INVALID_CREDENTIALS')
        return session(row.id as string, input.email, request)
      })
    },

    async resendVerification(request: IncomingMessage) {
      const identity = identify(request)
      if (!identity) throw new DomainError(401, 'ACCOUNT_REQUIRED')
      limit(`verify:${identity.account.id}`, 10)
      if (!mail) throw new DomainError(503, 'ACCOUNT_MAIL_UNAVAILABLE')
      if (identity.account.emailVerified) return { alreadyVerified: true, sent: false }
      const sent = await sendAction(identity.account.id, identity.account.email, 'verify-email')
      return { alreadyVerified: false, sent }
    },

    verifyEmail(token: string) {
      return writeTransaction(db, () => {
        const id = actionAccount(token, 'verify-email')
        db.prepare('UPDATE accounts SET email_verified_at = ? WHERE id = ? AND email_verified_at IS NULL').run(clock(), id)
        db.prepare("DELETE FROM account_action_tokens WHERE account_id = ? AND purpose = 'verify-email'").run(id)
        return { verified: true }
      })
    },

    requestReset(address: string, request: IncomingMessage) {
      limit(`reset-ip:${request.socket.remoteAddress}`, 30)
      // Return the same response before delivery for both known and unknown addresses.
      if (mail) setImmediate(() => {
        try {
          const row = db.prepare('SELECT id FROM accounts WHERE email = ?').get(address)
          if (row) void sendAction(row.id as string, address, 'reset-password').catch(() => {
            console.error('Account reset email could not be prepared')
          })
        } catch {
          console.error('Account reset email could not be prepared')
        }
      })
      return { accepted: true }
    },

    async resetPassword(token: string, password: string) {
      actionAccount(token, 'reset-password')
      const salt = randomBytes(16).toString('hex')
      const hashed = await derive(password, salt)
      return writeTransaction(db, () => {
        const id = actionAccount(token, 'reset-password')
        db.prepare('UPDATE accounts SET password_hash = ? WHERE id = ?').run(`${salt}.${hashed.toString('hex')}`, id)
        db.prepare("DELETE FROM account_action_tokens WHERE account_id = ? AND purpose = 'reset-password'").run(id)
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id)
        return { reset: true }
      })
    },

    logout(request: IncomingMessage) {
      const token = cookieToken(request)
      if (token) revokeSession(db, token)
    },

    claim(token: string, accountId: string) {
      return writeTransaction(db, () => {
        const legacy = resolveSession(db, `Bearer ${token}`, clock())
        if (!legacy || !/^studio-[0-9a-f-]{36}$/.test(legacy.userId)) {
          throw new DomainError(404, 'ACCOUNT_LEGACY_SESSION_UNAVAILABLE')
        }
        const old = legacy.userId
        const pending = db.prepare('SELECT owner_id FROM studio_entries WHERE owner_id IN (?, ?) AND match_id IS NULL')
          .all(old, accountId)
        if (pending.length > 1) throw new DomainError(409, 'ACCOUNT_TRANSFER_WAITING_CONFLICT')
        const claimed = db.prepare('INSERT INTO account_legacy_owners VALUES (?, ?, ?) ON CONFLICT(legacy_id) DO NOTHING')
          .run(old, accountId, clock())
        if (!claimed.changes) throw new DomainError(409, 'ACCOUNT_LEGACY_ALREADY_LINKED')
        const moved = db.prepare('UPDATE studio_performances SET owner_id = ? WHERE owner_id = ?').run(accountId, old)
        db.prepare('UPDATE studio_entries SET owner_id = ? WHERE owner_id = ?').run(accountId, old)
        // Keep historical results, and prevent duplicate or self votes in unfinalized matches.
        db.prepare(`
          DELETE FROM ballots WHERE voter_id = ? AND match_id IN (SELECT id FROM matches WHERE state <> 'FINAL')
            AND match_id IN (SELECT match_id FROM ballots WHERE voter_id = ? OR voter_id IN
              (SELECT legacy_id FROM account_legacy_owners WHERE account_id = ? AND legacy_id <> ?))
        `).run(old, accountId, accountId, old)
        db.prepare(`
          DELETE FROM ballots WHERE (voter_id = ? OR voter_id IN
            (SELECT legacy_id FROM account_legacy_owners WHERE account_id = ?))
            AND match_id IN (SELECT e.match_id FROM studio_entries e JOIN matches m ON m.id = e.match_id
              WHERE e.owner_id = ? AND m.state <> 'FINAL')
        `).run(accountId, accountId, accountId)
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(old)
        return { moved: Number(moved.changes) }
      })
    },
  }
}

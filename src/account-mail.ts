import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import nodemailer from 'nodemailer'

export type MailPurpose = 'verify-email' | 'reset-password'
export type AccountMail = {
  send: (email: string, purpose: MailPurpose, token: string) => Promise<void>
}

const mailText = {
  'verify-email': {
    subject: '[ALTER STAGE] 이메일 주소 인증',
    instruction: '아래 링크를 열어 이메일 주소를 인증해 주세요. 링크는 24시간 동안 유효합니다.',
  },
  'reset-password': {
    subject: '[ALTER STAGE] 비밀번호 재설정',
    instruction: '아래 링크를 열어 새 비밀번호를 설정해 주세요. 링크는 20분 동안 유효합니다.',
  },
}

export function createAccountMail(): AccountMail | undefined {
  const publicOrigin = process.env.AUTH_PUBLIC_ORIGIN
  const smtp = process.env.AUTH_SMTP_URL
  const from = process.env.AUTH_MAIL_FROM
  const outbox = process.env.AUTH_MAIL_OUTBOX_DIR
  if (!publicOrigin || (!outbox && (!smtp || !from))) return undefined
  const base = new URL(publicOrigin)
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)
  if (outbox && !loopback) throw new Error('AUTH_MAIL_OUTBOX_DIR is only supported for a loopback origin')
  if (base.protocol !== 'https:' && !(outbox && base.protocol === 'http:')) {
    throw new Error('AUTH_PUBLIC_ORIGIN must use HTTPS for email delivery')
  }
  if (base.pathname !== '/' || base.search || base.hash || base.username || base.password) {
    throw new Error('AUTH_PUBLIC_ORIGIN must be an origin')
  }

  function message(email: string, purpose: MailPurpose, token: string) {
    const link = new URL('/account', base)
    link.searchParams.set('mode', purpose === 'verify-email' ? 'verify' : 'reset')
    link.hash = new URLSearchParams({ token }).toString()
    const { subject, instruction } = mailText[purpose]
    return {
      to: email,
      subject,
      text: `ALTER STAGE\n\n${instruction}\n\n${link.href}\n\n직접 요청하지 않았다면 이 메일을 무시하셔도 됩니다.`,
    }
  }

  if (outbox) {
    return {
      async send(email, purpose, token) {
        await mkdir(outbox, { recursive: true, mode: 0o700 })
        await writeFile(join(outbox, `${randomUUID()}.json`),
          JSON.stringify(message(email, purpose, token)), { flag: 'wx', mode: 0o600 })
      },
    }
  }
  if (!smtp || !from) return undefined
  const target = new URL(smtp)
  if (!['smtp:', 'smtps:'].includes(target.protocol) || target.search || target.hash) {
    throw new Error('AUTH_SMTP_URL must be an SMTP connection URL')
  }
  const secure = target.protocol === 'smtps:'
  const transport = nodemailer.createTransport({
    host: target.hostname,
    port: target.port ? Number(target.port) : secure ? 465 : 587,
    secure,
    requireTLS: !secure,
    auth: target.username ? { user: decodeURIComponent(target.username), pass: decodeURIComponent(target.password) } : undefined,
    connectionTimeout: 6000,
    greetingTimeout: 6000,
    socketTimeout: 12000,
  })
  return {
    async send(email, purpose, token) {
      const delivery = await transport.sendMail({ from, ...message(email, purpose, token) })
      if (delivery.accepted.length === 0) throw new Error('SMTP recipient rejected')
    },
  }
}

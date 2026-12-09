import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { claimInput, createAccounts, forgotInput, loginInput, registerInput, resetInput, sessionCookie } from './accounts.ts'
import { resolveSession } from './db.ts'
import { ballotInput, DomainError, matchInput } from './domain.ts'
import { createMatchService } from './matches.ts'
import { renderPreview } from './preview.ts'
import { respondAsset, serveWebsite } from './website.ts'
import { createAccountMail } from './account-mail.ts'
import type { AccountMail } from './account-mail.ts'
import { avatarPrompt, createCreative, motionPrompt, musicPrompt, saveAvatar, updateAvatarStyle } from './creative.ts'
import type { Generation } from './generation.ts'
import { googleApiKey } from './google-generation.ts'
import type { GoogleGeneration } from './google-generation.ts'
import { createStages, generatedStageRequest, licenseRequest, sampleStageId, stageRequest } from './stages.ts'
import { createStudio } from './studio.ts'
import { demoViewerId, finishDemo, openDemoVoting, startDemo } from './demo.ts'
import { choreographyRequest, saveChoreography } from './choreography.ts'

const commandInput = z.strictObject({
  command: z.enum(['start', 'open-voting', 'finalize']),
  reason: z.string().trim().min(1).max(300),
})
const previewRoute = /^\/matches\/([0-9a-f-]{36})$/
const publicMatch = /^\/api\/v1\/matches\/([0-9a-f-]{36})(\/ballots(?:\/me)?)?$/
const demoCommand = /^\/api\/v1\/demo\/matches\/([0-9a-f-]{36})\/(open-voting|finalize)$/
const studioPerformance = /^\/api\/v1\/studio\/performances\/([0-9a-fA-F-]{36})$/
const studioAction = /^\/api\/v1\/studio\/performances\/([0-9a-fA-F-]{36})\/(enter|open|join|withdraw|remove|practice|sample-practice)$/
const studioJoin = z.strictObject({ hostId: z.uuid() })
const studioSamplePractice = z.strictObject({ stageId: sampleStageId })
const studioMedia = /^\/api\/v1\/studio\/performances\/([0-9a-fA-F-]{36})\/(image|audio)$/
const studioContest = /^\/api\/v1\/studio\/contests\/([0-9a-f-]{36})$/
const adminMatch = /^\/api\/v1\/admin\/matches\/([0-9a-f-]{36})\/commands$/

async function readJson<T>(request: IncomingMessage, schema: z.ZodType<T>) {
  const mediaType = request.headers['content-type']?.split(';')[0]?.trim().toLowerCase()
  if (mediaType !== 'application/json') throw new DomainError(415, 'JSON_REQUIRED')
  const body: Buffer[] = []
  let size = 0
  // Keep the request stream open long enough to send the 413 response.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > 16 * 1024) {
      request.resume()
      throw new DomainError(413, 'BODY_TOO_LARGE')
    }
    body.push(chunk)
  }
  let json: unknown
  try {
    json = JSON.parse(Buffer.concat(body).toString('utf8'))
  } catch {
    throw new DomainError(400, 'INVALID_JSON')
  }
  return schema.parse(json)
}

function respond(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(body))
}

export function createApi(db: DatabaseSync, clock = Date.now, previewMatchId?: string, demoEnabled = false, studioEnabled = false, mail: AccountMail | undefined = createAccountMail(), generation?: Generation, google?: GoogleGeneration) {
  const matches = createMatchService(db, clock)
  const accounts = createAccounts(db, clock, mail)
  const secureCookie = process.env.AUTH_SECURE_COOKIE === '1'
  const verificationRequired = process.env.AUTH_REQUIRE_VERIFIED_EMAIL !== '0'
  const creative = studioEnabled ? createCreative(db, clock, generation, google) : undefined
  const stages = studioEnabled ? createStages(db, clock, google) : undefined
  const studio = creative && stages ? createStudio(db, matches, clock, creative, stages) : undefined

  return createServer(async (request, response) => {
    function requireSameOriginAction() {
      if (request.headers['x-alter-stage-account'] !== '1') throw new DomainError(403, 'ACCOUNT_REQUEST_REQUIRED')
    }

    function temporaryGoogleKey() {
      const header = request.headers['x-alter-stage-google-key']
      if (header === undefined) return undefined
      const key = googleApiKey.safeParse(header)
      if (!key.success) throw new DomainError(400, 'CREATIVE_GOOGLE_KEY_FORMAT')
      return key.data
    }

    function authenticate() {
      const actor = resolveSession(db, request.headers.authorization, clock())
      if (!actor) throw new DomainError(401, 'AUTHENTICATION_REQUIRED')
      return actor
    }

    function competitionAccount() {
      return verificationRequired ? accounts.requireVerifiedAccount(request) : accounts.requireAccount(request)
    }

    try {
      const path = request.url?.split('?')[0] ?? ''
      const method = request.method
      const publicRoute = publicMatch.exec(path)
      const adminRoute = adminMatch.exec(path)

      const preview = previewRoute.exec(path)
      const matchId = preview?.[1] ?? publicRoute?.[1] ?? (path === '/result' ? previewMatchId : undefined)
      if (matchId && !studio && db.prepare('SELECT 1 FROM studio_practice_matches WHERE match_id = ?').get(matchId)) {
        throw new DomainError(404, 'STUDIO_CONTEST_NOT_FOUND')
      }
      const privatePractice = matchId ? studio?.requireContestAccess(matchId, accounts.identify(request)?.actor) : undefined
      if (matchId) studio?.sync(matchId)
      if (method === 'GET' && await serveWebsite(path, response, request.headers.range)) return
      if (method === 'GET' && (path === '/result' || preview)) {
        const id = preview?.[1] ?? previewMatchId
        const match = id ? matches.readMatch(id) : undefined
        response.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        })
        return response.end(renderPreview(match, {
          simulation: Boolean(id && studio?.isShowcase(id)),
          practice: Boolean(privatePractice),
          simulatedAudience: Boolean(privatePractice?.simulated_audience),
        }))
      }
      if (method === 'GET' && path === '/api/v1/account') {
        return respond(response, 200, { account: accounts.identify(request)?.account ?? null, mailAvailable: Boolean(mail), verificationRequired })
      }
      if (method === 'POST' && path.startsWith('/api/v1/account/')) {
        requireSameOriginAction()
        if (path === '/api/v1/account/logout') {
          accounts.logout(request)
          response.setHeader('set-cookie', sessionCookie('', secureCookie))
          return respond(response, 200, { account: null })
        }
        if (path === '/api/v1/account/register' || path === '/api/v1/account/login') {
          const signup = path.endsWith('/register')
          const input = await readJson(request, signup ? registerInput : loginInput)
          const result = signup ? await accounts.register(input, request) : await accounts.login(input, request)
          response.setHeader('set-cookie', sessionCookie(result.token, secureCookie))
          return respond(response, signup ? 201 : 200, {
            account: result.account,
            verificationEmailSent: 'verificationEmailSent' in result ? result.verificationEmailSent : undefined,
          })
        }
        if (path === '/api/v1/account/resend-verification') {
          return respond(response, 200, await accounts.resendVerification(request))
        }
        if (path === '/api/v1/account/verify-email') {
          const { token } = await readJson(request, claimInput)
          return respond(response, 200, accounts.verifyEmail(token))
        }
        if (path === '/api/v1/account/forgot-password') {
          const { email } = await readJson(request, forgotInput)
          return respond(response, 202, accounts.requestReset(email, request))
        }
        if (path === '/api/v1/account/reset-password') {
          const { token, password } = await readJson(request, resetInput)
          return respond(response, 200, await accounts.resetPassword(token, password))
        }
        if (path === '/api/v1/account/import-studio') {
          const actor = accounts.requireAccount(request)
          const { token } = await readJson(request, claimInput)
          return respond(response, 200, accounts.claim(token, actor.userId))
        }
      }
      if (method === 'GET' && path === '/api/v1/studio/config') {
        return respond(response, 200, { enabled: studioEnabled, showcaseId: studio?.showcaseId() ?? null, practiceEnabled: demoEnabled && Boolean(studio?.showcaseId()) })
      }
      if (stages && path.startsWith('/api/v1/studio/stages')) {
        const stageJob = /^\/api\/v1\/studio\/stages\/generated\/([a-f0-9-]{36})(\/image)?$/i.exec(path)
        if (method === 'GET' && stageJob?.[1] && stageJob[2]) {
          const owner = accounts.identify(request)?.actor.userId
          return respondAsset(response, stages.generatedImage(stageJob[1], owner), 'image/jpeg')
        }
        const asset = /^\/api\/v1\/studio\/stages\/([a-fA-F0-9-]{36})\/image$/.exec(path)?.[1]
        if (method === 'GET' && asset) {
          return respondAsset(response, stages.image(asset), 'image/jpeg', undefined, 'public, max-age=3600')
        }
        const actor = accounts.requireAccount(request)
        if (method === 'GET' && stageJob?.[1]) return respond(response, 200, stages.generationJob(actor.userId, stageJob[1]))
        if (method === 'GET' && path === '/api/v1/studio/stages') {
          return respond(response, 200, stages.list(actor.userId))
        }
        if (method === 'POST') {
          requireSameOriginAction()
          if (path === '/api/v1/studio/stages/generated') {
            const result = stages.generate(actor.userId, await readJson(request, generatedStageRequest), temporaryGoogleKey())
            return respond(response, result.state === 'complete' ? 200 : 202, result)
          }
          if (path === '/api/v1/studio/stages/compose') {
            return respond(response, 200, stages.compose(await readJson(request, stageRequest)))
          }
          if (path === '/api/v1/studio/stages/buy') {
            return respond(response, 201, stages.buy(actor.userId, await readJson(request, licenseRequest)))
          }
          if (path === '/api/v1/studio/stages/publish') {
            return respond(response, 201, await stages.publish(actor.userId, request))
          }
        }
      }
      if (creative && path.startsWith('/api/v1/studio/creative')) {
        const actor = accounts.requireAccount(request)
        if (method === 'POST') requireSameOriginAction()
        if (method === 'GET' && path === '/api/v1/studio/creative') {
          return respond(response, 200, creative.library(actor.userId))
        }
        if (method === 'POST' && path === '/api/v1/studio/creative/avatars/generate') {
          const result = creative.generateAvatars(actor.userId, await readJson(request, avatarPrompt), temporaryGoogleKey())
          return respond(response, result.state === 'complete' ? 200 : 202, result)
        }
        const avatarJob = /^\/api\/v1\/studio\/creative\/avatars\/jobs\/([a-f0-9-]{36})(?:\/([0-2])\/image)?$/i.exec(path)
        if (method === 'GET' && avatarJob?.[1]) {
          if (avatarJob[2]) return respondAsset(response, creative.avatarImage(actor.userId, avatarJob[1], Number(avatarJob[2])), 'image/png')
          return respond(response, 200, creative.avatarJob(actor.userId, avatarJob[1]))
        }
        if (method === 'POST' && path === '/api/v1/studio/creative/avatars/save') {
          return respond(response, 201, creative.addAvatar(actor.userId, await readJson(request, saveAvatar)))
        }
        if (method === 'POST' && path === '/api/v1/studio/creative/avatars/style') {
          return respond(response, 200, creative.updateStyle(actor.userId, await readJson(request, updateAvatarStyle)))
        }
        if (method === 'POST' && path === '/api/v1/studio/creative/music') {
          const input = await readJson(request, musicPrompt)
          const key = temporaryGoogleKey()
          if (!key) return respond(response, 201, await creative.generateSong(actor.userId, input))
          const result = creative.generateGoogleSong(actor.userId, input, key)
          return respond(response, result.state === 'complete' ? 200 : 202, result)
        }
        if (method === 'POST' && path === '/api/v1/studio/creative/motion') {
          return respond(response, 201, creative.generateMotion(actor.userId, await readJson(request, motionPrompt)))
        }
        if (method === 'POST' && path === '/api/v1/studio/creative/motion/recommend') {
          return respond(response, 200, creative.motionRecommendations(actor.userId, await readJson(request, choreographyRequest)))
        }
        if (method === 'POST' && path === '/api/v1/studio/creative/motion/select') {
          return respond(response, 201, creative.saveRecommendedMotion(actor.userId, await readJson(request, saveChoreography)))
        }
        const songRoute = /^\/api\/v1\/studio\/creative\/music\/([a-f0-9-]{36})\/(job|audio)$/.exec(path)
        if (method === 'GET' && songRoute?.[1]) {
          if (songRoute[2] === 'job') return respond(response, 200, creative.musicJob(actor.userId, songRoute[1]))
          const track = creative.songAudio(actor.userId, songRoute[1])
          return respondAsset(response, track.bytes, track.type, request.headers.range)
        }
      }
      if (studio) {
        if (method === 'GET' && path === '/api/v1/studio/open-stages') {
          return respond(response, 200, studio.openStages(accounts.requireAccount(request)))
        }
        if (path === '/api/v1/studio/performances') {
          if (method === 'GET') return respond(response, 200, studio.list(accounts.requireAccount(request)))
          if (method === 'POST') {
            requireSameOriginAction()
            return respond(response, 201, await studio.upload(accounts.requireAccount(request), request))
          }
        }
        const performanceId = studioPerformance.exec(path)?.[1]
        if (method === 'DELETE' && performanceId) {
          requireSameOriginAction()
          return respond(response, 200, studio.remove(performanceId, accounts.requireAccount(request)))
        }
        const action = studioAction.exec(path)
        if (method === 'POST' && action?.[1]) {
          requireSameOriginAction()
          const id = action[1]
          switch (action[2]) {
            case 'enter': return respond(response, 200, studio.enter(id, competitionAccount()))
            case 'open': return respond(response, 200, studio.enter(id, competitionAccount(), 'open'))
            case 'join': {
              const actor = competitionAccount()
              return respond(response, 200, studio.enter(id, actor, await readJson(request, studioJoin)))
            }
            case 'withdraw': return respond(response, 200, studio.withdraw(id, accounts.requireAccount(request)))
            case 'remove': return respond(response, 200, studio.remove(id, accounts.requireAccount(request)))
            case 'practice':
              if (!demoEnabled) throw new DomainError(404, 'ROUTE_NOT_FOUND')
              return respond(response, 200, studio.practice(id, accounts.requireAccount(request)))
            case 'sample-practice': {
              if (!demoEnabled) throw new DomainError(404, 'ROUTE_NOT_FOUND')
              const actor = accounts.requireAccount(request)
              const { stageId } = await readJson(request, studioSamplePractice)
              return respond(response, 200, studio.practice(id, actor, stageId))
            }
          }
        }
        const media = studioMedia.exec(path)
        if (method === 'GET' && media?.[1]) {
          const kind = media[2] === 'audio' ? 'audio' : 'image'
          const actor = accounts.identify(request)?.actor
          const content = studio.media(media[1], kind, actor)
          return respondAsset(response, content, kind === 'audio' ? 'audio/mpeg' : 'image/jpeg', request.headers.range)
        }
        if (method === 'GET' && path === '/api/v1/studio/contests') return respond(response, 200, studio.contests())
        const contest = studioContest.exec(path)?.[1]
        if (method === 'GET' && contest) return respond(response, 200, studio.contest(contest, accounts.identify(request)?.actor))
      }
      if (method === 'GET' && path === '/api/v1/demo/config') {
        return respond(response, 200, { enabled: demoEnabled, featuredMatchId: previewMatchId ?? null })
      }
      if (demoEnabled && method === 'POST' && path === '/api/v1/demo/matches') {
        if (request.headers['x-alter-stage-demo'] !== '1') throw new DomainError(403, 'DEMO_REQUEST_REQUIRED')
        return respond(response, 201, startDemo(db, matches, clock()))
      }
      const command = demoCommand.exec(path)
      const demoMatchId = command?.[1]
      if (demoEnabled && method === 'POST' && demoMatchId) {
        if (authenticate().userId !== demoViewerId(demoMatchId)) throw new DomainError(403, 'DEMO_SESSION_REQUIRED')
        const run = command[2] === 'open-voting' ? openDemoVoting : finishDemo
        return respond(response, 200, run(matches, demoMatchId))
      }
      if (method === 'GET' && path === '/health') {
        db.prepare('SELECT 1').get()
        return respond(response, 200, { status: 'ok' })
      }
      if (method === 'GET' && publicRoute?.[1] && !publicRoute[2]) {
        return respond(response, 200, matches.readMatch(publicRoute[1]))
      }
      if (method === 'GET' && publicRoute?.[1] && publicRoute[2] === '/ballots/me') {
        return respond(response, 200, { ballot: matches.readBallot(publicRoute[1], accounts.requireAccount(request)) })
      }
      if (method === 'POST' && publicRoute?.[1] && publicRoute[2] === '/ballots') {
        requireSameOriginAction()
        if (privatePractice) throw new DomainError(409, 'STUDIO_PRACTICE_NO_BALLOTS')
        const actor = competitionAccount()
        const { slot } = await readJson(request, ballotInput)
        const result = matches.castBallot(publicRoute[1], actor, slot)
        return respond(response, result.created ? 201 : 200, { ballot: result.ballot })
      }
      if (method === 'POST' && path === '/api/v1/admin/matches') {
        const actor = authenticate()
        const input = await readJson(request, matchInput)
        if (input.judging?.source === 'ai') throw new DomainError(400, 'AI_ASSESSMENT_MUST_BE_SERVER_GENERATED')
        return respond(response, 201, matches.create(input, actor))
      }
      if (method === 'POST' && adminRoute?.[1]) {
        const { command, reason } = await readJson(request, commandInput)
        return respond(response, 200, matches.command(adminRoute[1], authenticate(), command, reason))
      }
      throw new DomainError(404, 'ROUTE_NOT_FOUND')
    } catch (error) {
      if (error instanceof z.ZodError) {
        return respond(response, 400, {
          code: 'INVALID_INPUT',
          issues: error.issues.map(({ path, code }) => ({ path, code })),
        })
      }
      if (error instanceof DomainError) {
        if (error.code === 'AUTHENTICATION_REQUIRED') response.setHeader('www-authenticate', 'Bearer')
        return respond(response, error.status, { code: error.code })
      }
      console.error('Unhandled API error', error instanceof Error ? error.name : 'unknown')
      return respond(response, 500, { code: 'INTERNAL_ERROR' })
    }
  })
}

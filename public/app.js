import { accountHref, accountRequest } from './identity.js'
import { mountBroadcast } from './broadcast.js'

const modal = document.querySelector('#modal')
const dialogTitle = document.querySelector('#dialog-title')
const dialogBody = document.querySelector('#dialog-body')
const artistButtons = [...document.querySelectorAll('[data-artist]')]
const stars = [...document.querySelectorAll('[data-rating]')]
const supportStatus = document.querySelector('#support-status')
const publicHome = document.body.hasAttribute('data-public-home')

function readStorage(storage, key, fallback) {
  try {
    return JSON.parse(storage.getItem(key)) ?? fallback
  } catch {
    return fallback
  }
}

function saveStorage(storage, key, value) {
  try {
    storage.setItem(key, JSON.stringify(value))
  } catch {
    // The open page still works when persistent storage is unavailable.
  }
}

const initialPosts = ['Aurora의 첫 번째 무대 응원합니다!', 'Nova의 다음 곡도 기대돼요.', '이번 올스타 대전에서 보고 싶은 장르는?']
const local = readStorage(localStorage, 'alter-stage-fan-v1', {
  tokens: 5, cheers: {}, ratings: {}, posts: [], studio: {},
})
let selectedArtist = 'Aurora'
let account
let verificationRequired = true
async function refreshAccount() {
  try {
    const identity = await accountRequest()
    account = identity.account
    verificationRequired = identity.verificationRequired !== false
    const link = document.querySelector('#home-account')
    link.textContent = account ? '내 계정' : '로그인'
    const ballot = demo?.ballot
    if (ballot && demo.votingAccountId !== account?.id) {
      demo.ballot = null
      saveDemo()
    }
  } catch {
    account = null
  }
}
let demo = readStorage(sessionStorage, 'alter-stage-demo-v3', null)
let broadcast
let broadcastRequest = 0
let watchedPosition = 0
let config = { enabled: false, featuredMatchId: null }
let busy = false
let watchMessage = ''
let serverOffset = 0

const saveLocal = () => saveStorage(localStorage, 'alter-stage-fan-v1', local)
const saveDemo = () => saveStorage(sessionStorage, 'alter-stage-demo-v3', demo)

function element(tag, text, className) {
  const node = document.createElement(tag)
  node.textContent = text
  if (className) node.className = className
  return node
}

function button(label, action, style = 'outline') {
  const node = element('button', label, `button ${style}`)
  node.type = 'button'
  node.addEventListener('click', action)
  return node
}

function resultLink(id, label) {
  const link = element('a', label, 'result-link')
  link.href = `/matches/${encodeURIComponent(id)}`
  return link
}

function closeBroadcast() {
  broadcastRequest += 1
  broadcast?.destroy()
  broadcast = undefined
}
modal.addEventListener('close', closeBroadcast)

function openModal(title, templateName) {
  closeBroadcast()
  dialogTitle.textContent = title
  dialogBody.replaceChildren()
  const template = templateName && document.getElementById(templateName)
  if (template) dialogBody.append(template.content.cloneNode(true))
  if (!modal.open) modal.showModal()
}

function drawSupport() {
  const rating = local.ratings[selectedArtist] ?? 0
  for (const entry of artistButtons) {
    entry.setAttribute('aria-pressed', String(entry.dataset.artist === selectedArtist))
  }
  for (const star of stars) {
    const value = Number(star.dataset.rating)
    star.classList.toggle('filled', value <= rating)
    star.setAttribute('aria-pressed', String(value === rating))
  }
}

for (const entry of artistButtons) {
  entry.addEventListener('click', () => {
    selectedArtist = entry.dataset.artist
    supportStatus.textContent = ''
    drawSupport()
  })
}
for (const star of stars) {
  star.addEventListener('click', () => {
    const rating = Number(star.dataset.rating)
    local.ratings[selectedArtist] = rating
    saveLocal()
    drawSupport()
    supportStatus.textContent = `${selectedArtist} 별점 ${rating}개를 저장했습니다.`
  })
}
document.querySelector('#cheer').addEventListener('click', () => {
  local.cheers[selectedArtist] = (local.cheers[selectedArtist] ?? 0) + 1
  saveLocal()
  supportStatus.textContent = `${selectedArtist}에게 보낸 응원 ${local.cheers[selectedArtist]}회`
})

function renderPosts(list, limit) {
  list.replaceChildren(...[...local.posts, ...initialPosts].slice(0, limit)
    .map(text => element('li', text)))
}

function openBoard() {
  openModal('팬 게시판', 'board')
  if (publicHome) dialogBody.prepend(element('p', '체험 메시지는 이 브라우저에 저장됩니다.', 'muted'))
  const list = document.querySelector('#board-list')
  renderPosts(list, 8)
  const form = document.querySelector('#post-form')
  form.addEventListener('submit', event => {
    event.preventDefault()
    const message = new FormData(form).get('message').trim()
    if (!message) return
    local.posts = [message, ...local.posts].slice(0, 8)
    saveLocal()
    renderPosts(list, 8)
    renderPosts(document.querySelector('#fan-preview'), 3)
    form.reset()
  })
}

function openGift() {
  openModal(`${selectedArtist}에게 토큰 보내기`, 'gift')
  const balance = document.querySelector('#gift-balance')
  const send = document.querySelector('#send-gift')
  const update = () => {
    balance.textContent = `남은 체험 토큰 ${local.tokens}개`
    send.disabled = local.tokens < 1
  }
  send.addEventListener('click', () => {
    if (local.tokens < 1) return
    local.tokens -= 1
    saveLocal()
    update()
    document.querySelector('#gift-status').textContent = `${selectedArtist}에게 체험 토큰 1개를 보냈습니다.`
  })
  update()
}

async function api(path, { token, method = 'GET', body } = {}) {
  const headers = {}
  if (token) headers.authorization = `Bearer ${token}`
  if (method === 'POST') {
    headers['x-alter-stage-demo'] = '1'
    headers['x-alter-stage-account'] = '1'
  }
  if (body) headers['content-type'] = 'application/json'
  const response = await fetch(`/api/v1${path}`, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  })
  if (!response.ok) {
    const error = new Error('서버 요청을 처리하지 못했습니다.')
    error.status = response.status
    throw error
  }
  return response.json()
}

function updateMatch(match) {
  demo.match = match
  serverOffset = Date.parse(match.serverTime) - Date.now()
  saveDemo()
}

function matchPath() {
  return `/matches/${encodeURIComponent(demo.match.id)}`
}

function secondsLeft() {
  return Math.max(0, Math.ceil((Date.parse(demo.match.voteClosesAt) - Date.now() - serverOffset) / 1000))
}

function drawWatch() {
  const area = document.querySelector('#match-area')
  if (!area || !modal.open) return

  area.replaceChildren()
  if (watchMessage) area.append(element('p', watchMessage, 'status-line'))
  const match = demo?.match
  if (!match) {
    if (config.enabled) {
      area.append(element('p', '공연을 재생하면 LUMI가 두 아티스트를 소개합니다. 공연 종료 후 관객 투표가 열립니다.', 'muted'))
    } else {
      area.append(element('p', '완료된 경기의 결과를 확인할 수 있습니다.', 'muted'))
      if (config.featuredMatchId) area.append(resultLink(config.featuredMatchId, '예시 경기 결과 보기'))
    }
    return
  }

  if (match.result) {
    const winner = match.entries.find(entry => entry.slot === match.result.winnerSlot)
    area.append(element('strong', winner ? `${winner.name} 승리` : '무승부'))
    const scores = match.result.slots.map(slot => {
      const entry = match.entries.find(candidate => candidate.slot === slot.slot)
      return `${entry.name} ${slot.scoreBps / 100}점`
    })
    const replay = button('새 공연 보기', () => {
      closeBroadcast()
      demo = null
      watchedPosition = 0
      saveDemo()
      openWatch()
    })
    replay.disabled = busy
    area.append(
      element('p', scores.join(' · ')),
      element('p', `유효표 ${match.result.totalVotes}표 · ${match.result.judging?.source === 'ai' ? 'AI 심사' : '심사'} ${(10_000 - match.rules.audienceWeightBps) / 100}% · 관객 ${match.rules.audienceWeightBps / 100}%`, 'muted'),
      resultLink(match.id, '항목별 점수와 평가 이유 보기'),
      document.createElement('br'),
      replay,
    )
    return
  }

  if (match.state === 'PERFORMING') {
    if (demo.completed) {
      const open = button(busy ? '투표 준비 중…' : '투표 열기', openVoting, 'primary')
      open.disabled = busy
      area.append(open)
    } else {
      area.append(element('p', '공연이 끝나면 30초 관객 투표가 열립니다.', 'muted'))
    }
    return
  }

  if (match.state === 'VOTING' && secondsLeft() > 0) {
    const timer = element('p', `투표 마감까지 ${secondsLeft()}초`, 'muted')
    timer.id = 'vote-timer'
    area.append(timer)
    if (!account) {
      const login = element('a', '로그인 후 투표', 'button primary')
      login.href = accountHref('/#watch')
      area.append(login)
    } else if (verificationRequired && !account.emailVerified) {
      const verification = element('a', '이메일 인증 후 투표', 'button primary')
      verification.href = accountHref('/#watch')
      area.append(verification)
    } else if (demo.ballot) {
      const entry = match.entries.find(option => option.slot === demo.ballot.slot)
      area.append(element('p', `${entry.name}에 투표했습니다. 마감 후 결과가 표시됩니다.`))
    } else {
      const options = element('div', '', 'ballot-options')
      for (const entry of match.entries) {
        const vote = button(`${entry.name} 투표`, () => voteFor(entry.slot), 'primary')
        vote.disabled = busy
        options.append(vote)
      }
      area.append(options)
    }
    return
  }

  area.append(element('p', '투표가 마감되었습니다. 서버에서 결과를 확인합니다.'))
  const retry = button('결과 확인', refreshDemo)
  retry.disabled = busy
  area.append(retry)
}

async function startDemo() {
  if (demo?.match.state === 'PERFORMING') return true
  if (busy) return false
  busy = true
  watchMessage = ''
  drawWatch()
  try {
    const data = await api('/demo/matches', { method: 'POST' })
    demo = { token: data.token, ballot: null, match: data.match, position: watchedPosition, completed: false }
    updateMatch(data.match)
    return true
  } catch {
    watchMessage = '공연을 시작할 수 없습니다. 다시 시도해 주세요.'
    return false
  } finally {
    busy = false
    drawWatch()
  }
}

async function openVoting() {
  if (!demo?.completed || busy || demo.match.state !== 'PERFORMING') return
  busy = true
  watchMessage = ''
  drawWatch()
  const request = () => api(`/demo/matches/${demo.match.id}/open-voting`, {
    token: demo.token, method: 'POST',
  })
  try {
    let voting
    try {
      voting = await request()
    } catch (error) {
      if (error.status !== 409) throw error
      // Playback and match creation start together, with independent network delays.
      await new Promise(resolve => setTimeout(resolve, 1250))
      voting = await request()
    }
    updateMatch(voting)
  } catch {
    watchMessage = '투표를 열지 못했습니다. 다시 시도해 주세요.'
  } finally {
    busy = false
    drawWatch()
  }
}

async function voteFor(slot) {
  if (busy || !demo) return
  busy = true
  watchMessage = ''
  drawWatch()
  try {
    const { ballot } = await api(`${matchPath()}/ballots`, { method: 'POST', body: { slot } })
    demo.ballot = ballot
    demo.votingAccountId = account?.id
    saveDemo()
  } catch (error) {
    watchMessage = error.status === 409 ? '투표가 마감됐거나 이미 투표했습니다.' : '투표 접수에 실패했습니다.'
  } finally {
    busy = false
    drawWatch()
  }
  if (!demo.ballot) await refreshDemo()
}

async function refreshDemo() {
  if (busy || !demo || demo.match.result) return
  busy = true
  try {
    const current = await api(matchPath())
    updateMatch(current)
    if (current.state === 'TALLYING') {
      const result = await api(`/demo/matches/${current.id}/finalize`, { token: demo.token, method: 'POST' })
      updateMatch(result)
    } else if (account && !demo.ballot && current.state === 'VOTING') {
      const { ballot } = await api(`${matchPath()}/ballots/me`)
      demo.ballot = ballot
      demo.votingAccountId = account.id
      saveDemo()
    }
    watchMessage = ''
  } catch (error) {
    if (error.status === 401 || error.status === 404) {
      demo = null
      saveDemo()
      watchMessage = '이 세션이 종료되었습니다. 새 모의 경기를 시작해 주세요.'
    } else {
      watchMessage = '경기 상태를 읽지 못했습니다. 다시 확인해 주세요.'
    }
  } finally {
    busy = false
    drawWatch()
  }
}

async function openWatch() {
  openModal('무대 보기', 'watch')
  const request = broadcastRequest
  const stage = dialogBody.querySelector('.broadcast')
  if (publicHome) {
    const area = document.querySelector('#match-area')
    const detail = element('p', 'LUMI의 소개와 함께 Aurora와 Nova의 무대를 감상하세요.', 'muted')
    const vote = element('a', '관객 투표 체험', 'result-link')
    vote.href = './investor/#watch'
    area.append(detail, vote)
    try {
      const player = await mountBroadcast(stage, {
        position: 0, completed: false,
        onStart: () => true, onPosition() {},
        onError(message) { detail.textContent = message },
        onEnd() { detail.textContent = '공연이 끝났습니다. 관객 투표와 50:50 결과를 체험할 수 있습니다.' },
      })
      if (request !== broadcastRequest) player.destroy()
      else broadcast = player
    } catch {
      if (request === broadcastRequest) detail.textContent = '공연을 불러오지 못했습니다. 다시 시도해 주세요.'
    }
    return
  }
  watchMessage = ''
  watchedPosition = demo?.position ?? 0
  drawWatch()
  await refreshAccount()
  if (request !== broadcastRequest) return
  if (demo?.completed && demo.match.state === 'PERFORMING') void openVoting()
  else if (demo) void refreshDemo()
  try {
    if (!config.enabled) config = await api('/demo/config')
    if (request !== broadcastRequest) return
    drawWatch()
    if (!config.enabled) return
    const player = await mountBroadcast(stage, {
      position: watchedPosition,
      completed: Boolean(demo && (demo.completed || demo.match.state !== 'PERFORMING')),
      onStart: startDemo,
      onError(message) {
        watchMessage = message
        drawWatch()
      },
      onPosition(position) {
        watchedPosition = position
        if (demo?.match.state === 'PERFORMING') {
          demo.position = position
          saveDemo()
        }
      },
      onEnd() {
        if (!demo) return
        demo.completed = true
        saveDemo()
        void openVoting()
      },
    })
    if (request !== broadcastRequest) player.destroy()
    else broadcast = player
  } catch {
    if (request !== broadcastRequest) return
    watchMessage = '공연을 불러오지 못했습니다. 무대 창을 닫았다가 다시 열어 주세요.'
    drawWatch()
  }
}

function openBracket() {
  openModal('대진표')
  const match = demo?.match
  const winner = match?.entries.find(entry => entry.slot === match.result?.winnerSlot)
  const status = winner ? `${winner.name} 승리` : match?.result ? '무승부' : 'Aurora vs Nova'
  dialogBody.append(element('p', '쇼케이스 · 2인 단판', 'muted'), element('p', status))
  if (match?.result) dialogBody.append(resultLink(match.id, '경기 결과 보기'))
  else if (config.featuredMatchId) dialogBody.append(resultLink(config.featuredMatchId, '완료된 예시 경기'))
}

const actions = {
  watch: openWatch,
  bracket: openBracket,
  gift: openGift,
  board: openBoard,
  profile: () => {
    openModal('마이')
    dialogBody.append(element('p', `체험 토큰 ${local.tokens}개 · 팬 메시지 ${local.posts.length}개`))
    if (demo?.match.result) dialogBody.append(resultLink(demo.match.id, '내 모의 경기 결과'))
  },
}

for (const entry of document.querySelectorAll('[data-open]')) {
  entry.addEventListener('click', actions[entry.dataset.open])
}
const eventDetails = {
  daily: ['데일리 경연', '매일 공개되는 예시 장르 미션입니다. 두 아티스트의 시연 경기를 체험할 수 있습니다.'],
  live: ['라이브 이벤트', '관객 투표가 포함된 특별 무대 형식입니다. 시연에서 투표를 체험할 수 있습니다.'],
  allstar: ['올스타 대전', '시즌 우승자를 가리는 토너먼트 형식입니다. 이 프로토타입에서는 두 아티스트의 대진을 볼 수 있습니다.'],
}
for (const entry of document.querySelectorAll('[data-event]')) {
  entry.addEventListener('click', () => {
    const [title, description] = eventDetails[entry.dataset.event]
    const action = entry.dataset.event === 'allstar' ? openBracket : openWatch
    openModal(title)
    const next = button(entry.dataset.event === 'allstar' ? '예시 대진표' : '시연 무대', action)
    next.style.marginTop = '14px'
    dialogBody.append(element('p', description, 'muted'), next)
  })
}

setInterval(() => {
  if (publicHome) return
  const area = document.querySelector('#match-area')
  if (!modal.open || !area || !demo || demo.match.result || busy) return
  if (demo.match.state === 'PERFORMING') return
  const timer = document.querySelector('#vote-timer')
  if (secondsLeft() === 0) {
    if (!watchMessage) void refreshDemo()
  } else if (timer) {
    timer.textContent = `투표 마감까지 ${secondsLeft()}초`
  }
}, 500)

drawSupport()
renderPosts(document.querySelector('#fan-preview'), 3)
if (!publicHome) {
  void api('/demo/config').then(value => { config = value }).catch(() => {})
  void refreshAccount()
}
if (location.hash === '#watch') void openWatch()

import { mountBroadcast } from '../public/broadcast.js'
import { tallyDemo, virtualBallots } from './scoring.js?v=vote-1'

const stage = document.querySelector('.broadcast')
const status = document.querySelector('#demo-status')
const voteSection = document.querySelector('#viewer-vote')
const ballot = document.querySelector('#viewer-ballot')
const receipt = document.querySelector('#ballot-receipt')
const retryResult = document.querySelector('#retry-result')
const storageKey = 'alter-stage-investor-vote-v1'
const artistNames = ['Aurora', 'Nova']
const criterionNames = { pitch: '음정 정확도', timing: '박자 정확도', stability: '음 유지 안정성' }
const number = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 })
const format = bps => number.format(bps / 100)
let round
try { round = sessionStorage.getItem(storageKey) } catch {}
if (!['open', '0', '1'].includes(round)) round = null

function saveRound(value) {
  round = value
  try {
    if (value === null) sessionStorage.removeItem(storageKey)
    else sessionStorage.setItem(storageKey, value)
  } catch {}
}

function element(tag, text, className) {
  const item = document.createElement(tag)
  item.textContent = text
  if (className) item.className = className
  return item
}

function showStatus(message) {
  status.hidden = !message
  status.textContent = message
}

async function publishResult(focusResult = true) {
  retryResult.hidden = true
  const response = await fetch('../examples/ai-evaluation.json')
  if (!response.ok) throw new Error('AI 심사 기록을 불러오지 못했습니다.')
  const assessment = await response.json()
  const { scores, totalVotes, winner } = tallyDemo(assessment.scoresBps, Number(round))
  const cards = scores.map(({ slot, raw, share, priorShare, votes, virtualVotes, viewerVotes, judgePoints, audiencePoints, total }) => {
    const card = element('article', '', 'score-card')
    card.append(element('h3', artistNames[slot]))
    if (viewerVotes) card.append(element('span', '내가 투표한 참가자', 'viewer-vote-badge'))
    card.append(element('strong', `${format(total)}점`),
      element('p', `AI 심사 ${format(raw)}점 × 50% = ${format(judgePoints)}점`),
      element('p', `관객 ${votes} / ${totalVotes}표 · 득표율 ${format(share)}% × 50% = ${format(audiencePoints)}점`),
      element('p', `가상 관객 ${virtualVotes}표${viewerVotes ? ' + 내 투표 1표' : ''} · 투표 전 ${format(priorShare)}%, 투표 후 ${format(share)}%`, 'vote-explanation'))
    const reasons = document.createElement('details')
    const list = document.createElement('ul')
    for (const criterion of assessment.assessments[slot].criteria) {
      list.append(element('li', `${criterionNames[criterion.id]} ${format(criterion.scoreBps)}점 · ${criterion.reason}`))
    }
    reasons.append(element('summary', 'AI 심사 항목과 평가 이유'), list)
    card.append(reasons)
    return card
  })
  document.querySelector('#score-cards').replaceChildren(...cards)
  const outcome = winner === null ? '무승부' : `${artistNames[winner]} 승리`
  document.querySelector('#result-summary').textContent = `${outcome} · 총 ${totalVotes}표 (가상 관객 ${virtualBallots.length}표 + 내 1표)`
  document.querySelector('#results').hidden = false
  showStatus('내 한 표를 반영한 최종 결과가 공개됐습니다.')
  if (focusResult) document.querySelector('#result-title').focus()
}

async function showResult(focusResult) {
  ballot.hidden = true
  receipt.hidden = false
  receipt.textContent = `${artistNames[Number(round)]}에게 1표를 던졌습니다.`
  showStatus('내 투표를 반영해 결과를 불러오는 중입니다.')
  try {
    await publishResult(focusResult)
  } catch {
    showStatus('AI 심사 기록을 불러오지 못했습니다. 결과를 다시 불러와 주세요.')
    retryResult.hidden = false
  }
}

async function runVoting() {
  if (round !== null) return
  for (let index = 0; index < virtualBallots.length; index++) {
    await new Promise(resolve => setTimeout(resolve, 320))
    showStatus(`가상 관객 투표 ${index + 1} / ${virtualBallots.length}표`)
  }
  saveRound('open')
  showStatus('가상 관객 10표가 집계됐습니다. 이제 내 한 표를 제출할 수 있습니다.')
  voteSection.hidden = false
  document.querySelector('#vote-title').focus()
}

ballot.addEventListener('submit', event => {
  event.preventDefault()
  if (round !== 'open') return
  const choice = new FormData(ballot).get('artist')
  if (choice !== '0' && choice !== '1') return
  saveRound(choice)
  void showResult(true)
})
retryResult.addEventListener('click', () => void showResult(true))

document.querySelector('#replay').addEventListener('click', () => {
  saveRound(null)
  history.replaceState(null, '', '#watch')
  location.reload()
})

try {
  await mountBroadcast(stage, {
    position: 0, completed: round !== null,
    onStart: () => true, onPosition() {}, onError: showStatus, onEnd: () => void runVoting(),
  })
  if (round !== null) {
    voteSection.hidden = false
    if (round === '0' || round === '1') void showResult(false)
  }
} catch (error) {
  showStatus(error.message)
}

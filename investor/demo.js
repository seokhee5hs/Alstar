import { mountBroadcast } from '../public/broadcast.js'

const stage = document.querySelector('.broadcast')
const status = document.querySelector('#demo-status')
const report = fetch('../examples/ai-evaluation.json').then(response => {
  if (!response.ok) throw new Error('AI 심사 기록을 불러오지 못했습니다.')
  return response.json()
})
const artistNames = ['Aurora', 'Nova']
const virtualBallots = [0, 1, 0, 0, 1, 0, 1, 0, 1, 0]
const criterionNames = { pitch: '음정 정확도', timing: '박자 정확도', stability: '음 유지 안정성' }
const format = bps => new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 }).format(bps / 100)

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

async function publishResult(tallies) {
  const assessment = await report
  const scores = tallies.map((votes, index) => {
    const raw = assessment.scoresBps[index]
    const share = votes * 10_000 / virtualBallots.length
    return { raw, share, votes, total: Math.round((raw + share) / 2) }
  })
  const cards = scores.map(({ raw, share, votes, total }, index) => {
    const card = element('article', '', 'score-card')
    card.append(element('h3', artistNames[index]), element('strong', `${format(total)}점`),
      element('p', `AI 심사 ${format(raw)}점 × 50% = ${format(Math.round(raw / 2))}점`),
      element('p', `가상 관객 ${votes}표 · 득표율 ${format(share)}% × 50% = ${format(share / 2)}점`))
    const reasons = document.createElement('details')
    const list = document.createElement('ul')
    for (const criterion of assessment.assessments[index].criteria) {
      list.append(element('li', `${criterionNames[criterion.id]} ${format(criterion.scoreBps)}점 · ${criterion.reason}`))
    }
    reasons.append(element('summary', 'AI 심사 항목과 평가 이유'), list)
    card.append(reasons)
    return card
  })
  document.querySelector('#score-cards').replaceChildren(...cards)
  const lead = scores[0].total - scores[1].total
  const outcome = lead === 0 ? '무승부' : `${artistNames[lead > 0 ? 0 : 1]} 승리`
  document.querySelector('#result-summary').textContent = `${outcome} · 시연용 가상 투표 ${virtualBallots.length}표`
  document.querySelector('#results').hidden = false
  showStatus('가상 관객 투표 마감 · 최종 결과가 공개됐습니다.')
}

async function runVoting() {
  const tallies = [0, 0]
  for (const [index, slot] of virtualBallots.entries()) {
    await new Promise(resolve => setTimeout(resolve, 320))
    tallies[slot]++
    showStatus(`가상 관객 투표 ${index + 1} / ${virtualBallots.length}표`)
  }
  try {
    await publishResult(tallies)
  } catch (error) {
    showStatus(error.message)
  }
}

document.querySelector('#replay').addEventListener('click', () => {
  history.replaceState(null, '', '#watch')
  location.reload()
})

try {
  await mountBroadcast(stage, {
    position: 0, completed: false,
    onStart: () => true, onPosition() {}, onError: showStatus, onEnd: () => void runVoting(),
  })
} catch (error) {
  showStatus(error.message)
}

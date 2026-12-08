import { recordedRubric } from './domain.ts'
import type { createMatchService } from './matches.ts'

type MatchView = ReturnType<ReturnType<typeof createMatchService>['readMatch']>

const stateLabels: Record<MatchView['state'], string> = {
  DRAFT: '경기 준비 중',
  PERFORMING: '공연 진행 중',
  VOTING: '투표 진행 중',
  TALLYING: '집계 대기 중',
  FINAL: '최종 결과',
}

const number = new Intl.NumberFormat('ko-KR')
const percent = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 })
const criterionNames = {
  pitch: '음정 정확도', timing: '박자 정확도', stability: '음 유지 안정성',
  melodicClarity: '멜로디 선명도', pitchSteadiness: '지속음 안정성', signalHeadroom: '녹음 여유',
}
const points = (bps: number) => percent.format(bps / 100)


function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char] ?? char)
}

export function renderPreview(match?: MatchView, { simulation = false, practice = false, simulatedAudience = false } = {}) {
  const result = match?.result
  const winner = match?.entries.find(entry => entry.slot === result?.winnerSlot)
  const judging = result?.judging
  const audienceWeight = match?.rules.audienceWeightBps ?? 0
  const judgingWeight = 10_000 - audienceWeight
  const judgingLabel = judging?.source === 'ai' ? 'AI 심사' : '심사'
  const audienceLabel = simulatedAudience ? '가상 관객' : '관객'
  const resultSummary = result && `${simulatedAudience ? '샘플 경연 · 가상 관객 투표 ' : simulation ? '가상 경연 · 시연 투표 ' : '유효 투표 '}${number.format(result.totalVotes)}표 · ${judgingLabel} ${points(judgingWeight)}% · ${audienceLabel} ${points(audienceWeight)}%`
  const cards = match?.entries.map(entry => {
    const standing = result?.slots.find(slot => slot.slot === entry.slot)
    const breakdown = standing?.breakdown
    const assessment = judging?.source === 'ai' ? judging.assessments[entry.slot - 1] : undefined
    return `
      <article class="artist slot-${entry.slot}">
        <div class="artist-head">
          <p class="slot">슬롯 ${entry.slot}</p>
          ${winner?.slot === entry.slot ? '<span class="winner">승리</span>' : ''}
        </div>
        <h2>${escapeHtml(entry.name)}</h2>
        ${standing ? `
          <div class="score"><strong>${percent.format(standing.scoreBps / 100)}</strong><span> / 100점</span></div>
          ${audienceWeight > 0 ? `<p class="votes">${audienceLabel} ${number.format(standing.votes)}표${simulatedAudience && result
            ? ` / ${number.format(result.totalVotes)}표` : ''}</p>` : ''}
        ` : ''}
        ${breakdown ? `
          <div class="score-components" aria-label="최종 점수 반영 내역">
            <h3>최종 점수 구성</h3>
            <div class="score-track" aria-hidden="true">
              <span class="judge-fill" style="width:${breakdown.judgingContributionBps / 100}%"></span>
              <span class="audience-fill" style="width:${breakdown.audienceContributionBps / 100}%"></span>
            </div>
            <dl class="components">
              ${breakdown.judgeScoreBps === null ? '' : `
              <div><dt><i class="judge-dot"></i>${judgingLabel} ${points(breakdown.judgeScoreBps)}점 × ${points(judgingWeight)}%</dt>
                <dd>${points(breakdown.judgingContributionBps)}점</dd></div>`}
              ${audienceWeight > 0 ? `<div><dt><i class="audience-dot"></i>${result?.totalVotes
                ? `${simulatedAudience ? '가상 관객 ' : ''}득표율 ${points(breakdown.audienceShareBps)}%`
                : `무투표 균등 배분 ${points(breakdown.audienceShareBps)}%`} × ${points(audienceWeight)}%</dt>
                <dd>${points(breakdown.audienceContributionBps)}점</dd></div>` : ''}
            </dl>
          </div>
        ` : ''}
        ${assessment ? `
          <div class="criteria">
            <h3>AI 심사 항목 및 평가 이유</h3>
            ${assessment.criteria.map(criterion => `
              <div class="criterion">
                <div><strong>${criterionNames[criterion.id]}</strong>
                  <span class="weight">비중 ${points(criterion.weightBps)}%</span></div>
                <b class="criterion-score">${points(criterion.scoreBps)}점</b>
                <p>${escapeHtml(criterion.reason)}</p>
              </div>`).join('')}
          </div>` : ''}
      </article>`
  }).join('')

  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>ALTER STAGE 경기 미리보기</title>
<style>
  * { box-sizing: border-box; }
  :root { background: #111119; color: #f8f7ff; font-family: system-ui, sans-serif; }
  body { margin: 0; }
  main { max-width: 1040px; padding: 52px 36px 42px; margin: auto; }
  header { display: flex; justify-content: space-between; align-items: center; gap: 12px;
    padding-bottom: 22px; border-bottom: 1px solid #383747; }
  .brand { font-weight: 900; letter-spacing: .14em; font-size: 15px; }
  .status { color: #ded9ee; font-size: 14px; }
  h1 { margin: 38px 0 8px; font-size: clamp(29px, 5.4vw, 53px); line-height: 1.14; letter-spacing: -.045em; }
  .summary { color: #d5cfeb; margin: 14px 0 30px; line-height: 1.65; }
  .artists { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
  .artist { border: 1px solid #6d5990; border-top: 4px solid #cdb0ff; min-width: 0; border-radius: 14px;
    padding: 22px 24px 24px; background: radial-gradient(ellipse at 90% 0, #392a57, #231b31 70%); }
  .slot-2 { border-color: #435974; border-top-color: #98d9ff;
    background: radial-gradient(ellipse at 90% 0, #263d59, #172532 70%); }
  .artist-head { display: flex; justify-content: space-between; align-items: center; min-height: 27px; }
  .slot, .votes { color: #e3dbef; margin: 0; font-size: 14px; }
  .winner { background: #decdff; color: #2b1748; border-radius: 99px; padding: 4px 11px;
    font-weight: 750; font-size: 13px; }
  h2 { margin: 16px 0 18px; font-size: clamp(28px, 5vw, 48px); line-height: 1.06; overflow-wrap: anywhere; }
  .score { margin-top: 20px; font-variant-numeric: tabular-nums; }
  .score strong { font-size: clamp(32px, 6vw, 63px); line-height: 1.05; letter-spacing: -.05em; }
  .score span { color: #eadff6; font-size: 14px; }
  .votes { margin-top: 12px; }
  .brand { color: inherit; text-decoration: none; }
  h3 { font-size: 15px; margin: 0 0 10px; }
  .score-components, .criteria { border-top: 1px solid #e5cfff30; margin-top: 19px; padding-top: 16px; }
  .score-track { display: flex; overflow: hidden; height: 8px; background: #130d2090; border-radius: 99px; margin-bottom: 12px; }
  .judge-fill, .judge-dot { background: #e5adfa; }
  .audience-fill, .audience-dot { background: #98d9ff; }
  .components { margin: 0; }
  .components > div, .criterion { display: grid; grid-template-columns: 1fr auto; column-gap: 10px; padding: 6px 0; }
  .components dt { color: #ded5ee; font-size: 13px; }
  .components dd { margin: 0; font-size: 14px; font-variant-numeric: tabular-nums; }
  .components i { display: inline-block; width: 7px; height: 7px; margin-right: 7px; border-radius: 50%; }
  .criterion + .criterion { border-top: 1px solid #e5cfff24; }
  .criterion p { grid-column: 1/-1; color: #ded5ee; font-size: 13px; line-height: 1.6; margin: 4px 0; }
  .weight { color: #d4c4e4; font-size: 12px; margin-left: 6px; white-space: nowrap; }
  .criterion-score { color: #edd5ff; font-size: 14px; }
  .method { margin-top: 18px; background: #211829; border: 1px solid #584367; border-radius: 10px; padding: 15px 17px; color: #ded5ee; font-size: 13px; line-height: 1.65; }
  .method p { margin: 0; }
  .method p + p { margin-top: 3px; }
  footer { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 14px; align-items: center;
    border-top: 1px solid #383747; margin-top: 28px; padding-top: 19px; font-size: 14px; color: #d5cfeb; }
  a { color: #e0caff; text-underline-offset: 4px; }
  @media (max-width: 550px) {
    main { padding: 27px 18px 32px; }
    .artists { grid-template-columns: 1fr; }
    .artist { padding: 17px 18px 20px; }
    h1 { margin-top: 30px; }
    h2 { margin: 9px 0 13px; }
    .score { margin-top: 12px; }
  }
</style>
</head>
<body>
<main>
  <header>
    <a class="brand" href="/">ALTER STAGE</a>
    <span class="status">${match ? stateLabels[match.state] : '경기 미리보기'}</span>
  </header>
  ${match ? `
  <h1>${winner ? `${escapeHtml(winner.name)} 승리` : result ? '무승부' : '두 아바타의 경연'}</h1>
  <p class="summary">${practice && !simulatedAudience ? '내 가상 매칭 · AI 심사 100%' : resultSummary || stateLabels[match.state]}</p>
  <section class="artists" aria-label="경기 참가자">${cards}</section>
  ${result?.slots[0]?.breakdown ? `
  <aside class="method" aria-label="집계 기준">
    ${judging?.source === 'ai' ? `<p><strong>AI 심사 기준</strong> · ${escapeHtml(judging.model)} · ${judging.rubricVersion === recordedRubric
      ? '등록 음원의 우세 피치와 지속음 변동, 디지털 포화 비율을 분석했습니다. 반주가 포함된 경우 모델이 가장 뚜렷한 음을 추적합니다.'
      : '보컬의 음 높이를 추정하고, 기준 멜로디와 박자 및 음 유지 안정성을 비교했습니다.'}</p>` : ''}
    ${audienceWeight > 0 ? `<p>${simulatedAudience ? '가상 관객 표는 시연용으로 미리 정해진 표입니다. ' : ''}${audienceLabel} 반영점수는 유효표 득표율에 ${audienceLabel} 배점을 곱해 계산합니다. ${result.totalVotes === 0 ? '유효표가 없어 관객 배점을 두 공연에 똑같이 나눴습니다. ' : ''}최종 점수는 반영점수를 합산한 뒤 소수 둘째 자리로 반올림합니다.</p>` : ''}
  </aside>` : ''}
  <footer>
    <span>${judging?.source === 'ai' ? `${escapeHtml(judging.model)} · 음원 평가` : match.judging?.source === 'mock' ? '개발 예시 · 모의 심사 점수 적용' : '경기 기록'}</span>
    ${simulatedAudience ? '<a href="/stage-lobby#stage-samples-title">샘플 무대로 돌아가기</a>' : ''}
    <a href="/api/v1/matches/${encodeURIComponent(match.id)}">JSON으로 보기</a>
  </footer>
  ` : `
  <h1>경기 미리보기</h1>
  <p class="summary">경기를 생성한 뒤 /matches/경기-ID 주소에서 경기 기록과 결과를 확인할 수 있습니다.</p>
  `}
</main>
</body>
</html>`
}

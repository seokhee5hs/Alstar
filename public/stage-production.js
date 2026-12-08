export const reactionNames = {
  moved: '감동', surprise: '놀람', delight: '재미', laugh: '웃음', wistful: '아쉬움', sad: '슬픔',
}

const palettes = {
  'K-pop': ['#aa66ff', '#ff89d3'],
  'Synth pop': ['#6f8fff', '#ec77d5'],
  'Electro pop': ['#5b9aff', '#67f2db'],
  'R&B': ['#b275e9', '#ffc799'],
}

export function productionCue({ positionMs, durationMs, chorusAtMs, angle, genre, bpm, motion, inserts = false }, reducedMotion = false) {
  const validDuration = Number.isFinite(durationMs) && durationMs > 0
  const progress = validDuration ? Math.max(0, Math.min(1, positionMs / durationMs)) : 0
  const chorusStart = validDuration && Number.isFinite(chorusAtMs)
    ? Math.max(.36, Math.min(.65, chorusAtMs / durationMs)) : .5
  const section = progress < .16 ? 'intro' : progress >= .9 ? 'outro'
    : progress >= chorusStart && progress < chorusStart + .20 ? 'chorus' : 'verse'
  const [base, accent] = palettes[genre] ?? ['#8e76ff', '#82d5ff']
  const tempo = Number.isFinite(bpm) ? bpm : 100
  const beats = positionMs * tempo / 60_000
  const sweep = motion === 'glide' || genre === 'R&B' ? 8 : 4
  const wave = reducedMotion ? .5 : (1 + Math.cos(2 * Math.PI * beats / sweep)) / 2
  const shot = angle === 'close' ? .04 : angle === 'wide' ? .1 : .07
  const glow = (section === 'chorus' ? .24 : .13) + shot + wave * .05
  const reaction = inserts && !reducedMotion && validDuration && progress >= .32 && progress < .42 ? 'surprise'
    : inserts && !reducedMotion && validDuration && progress >= .74 && progress < .84 ? 'moved' : null
  return {
    section, reaction,
    color: section === 'chorus' ? accent : base,
    glow: reducedMotion ? .18 : glow,
    beam: reducedMotion ? 50 : 35 + wave * 30,
  }
}

export function mountStageProduction(stage) {
  const light = document.createElement('div')
  light.className = 'stage-production-light'
  light.setAttribute('aria-hidden', 'true')
  stage.append(light)
  const reaction = document.createElement('div')
  reaction.className = 'stage-reaction'
  reaction.hidden = true
  const image = document.createElement('div')
  image.className = 'audience-still'
  image.setAttribute('aria-hidden', 'true')
  const label = document.createElement('small')
  reaction.append(image, label)
  stage.append(reaction)
  const preference = matchMedia('(prefers-reduced-motion: reduce)')

  return function drawProduction(context) {
    const cue = productionCue(context, preference.matches)
    if (stage.dataset.productionSection !== cue.section) stage.dataset.productionSection = cue.section
    light.style.setProperty('--production-color', cue.color)
    light.style.setProperty('--production-beam', `${cue.beam.toFixed(1)}%`)
    light.style.opacity = cue.glow.toFixed(3)
    if (cue.reaction !== (image.dataset.reaction ?? null)) {
      if (cue.reaction) {
        image.dataset.reaction = cue.reaction
        label.textContent = `AI 생성 관객 · ${reactionNames[cue.reaction]}`
      } else delete image.dataset.reaction
      reaction.hidden = !cue.reaction
    }
  }
}

const shotNames = { wide: '와이드', medium: '미디엄', close: '클로즈업', tracking: '트래킹' }
const closeOrigins = { noir: 35, rose: 38, cobalt: 36 }

export function planCamera(seed, durationMs) {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return []
  let state = 2166136261
  for (const character of `camera-v1:${seed}`) state = Math.imul(state ^ character.charCodeAt(0), 16777619) >>> 0
  state ||= 1
  const blocks = Math.max(1, Math.round(durationMs / 14_000))
  const interval = durationMs / (blocks * 4)
  const shots = []
  for (let block = 0; block < blocks; block++) {
    const angleOrder = ['medium', 'close', 'tracking']
    for (let index = angleOrder.length - 1; index > 0; index--) {
      state ^= state << 13
      state ^= state >>> 17
      state ^= state << 5
      const swap = (state >>> 0) % (index + 1)
      const angle = angleOrder[index]
      angleOrder[index] = angleOrder[swap]
      angleOrder[swap] = angle
    }
    for (const angle of ['wide', ...angleOrder]) shots.push({ angle, at: shots.length * interval })
  }
  return shots
}

export function cameraAt(shots, positionMs, { genre, bpm, motion, outfit, preserveFullBody } = {}, reducedMotion = false) {
  const shot = reducedMotion ? undefined : shots.findLast(item => item.at <= positionMs)
  const angle = shot?.angle ?? 'wide'
  const frame = { angle, label: shotNames[angle], zoom: 1, height: 50, pan: 0 }
  if (preserveFullBody && angle === 'medium') return { ...frame, label: '전신 · 미디엄', zoom: 1.03 }
  if (preserveFullBody && angle === 'close') return { ...frame, label: '전신 · 근접', zoom: 1.06 }
  if (angle === 'medium') return { ...frame, zoom: 1.18, height: 43 }
  if (angle === 'close') return { ...frame, zoom: 1.42, height: closeOrigins[outfit] ?? 36 }
  if (angle !== 'tracking') return frame

  const tempo = Number.isFinite(bpm) ? Math.max(72, Math.min(150, bpm)) : 100
  const beatsPerSweep = genre === 'R&B' || motion === 'glide' ? 8 : genre === 'K-pop' || motion === 'pulse' ? 4 : 6
  const phase = (positionMs - shot.at) / 60_000 * tempo / beatsPerSweep * Math.PI * 2
  return { ...frame, zoom: preserveFullBody ? 1.04 : 1.15, height: preserveFullBody ? 50 : 46, pan: Math.sin(phase) * 3 }
}

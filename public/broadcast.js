import { cameraAt, planCamera } from './camera-director.js'
import { mountStageProduction } from './stage-production.js'

let showPromise
let mouthPromise

function loadMouth() {
  mouthPromise ??= fetch(new URL('./mouth.json', import.meta.url)).then(response => response.ok ? response.json() : [])
    .catch(() => [])
  return mouthPromise
}
function loadShow() {
  showPromise ??= fetch(new URL('./show.json', import.meta.url)).then(response => {
    if (!response.ok) throw new Error('공연 정보를 읽지 못했습니다.')
    return response.json()
  }).catch(error => {
    showPromise = undefined
    throw error
  })
  return showPromise
}

export async function mountBroadcast(stage, options) {
  const [show, mouth] = await Promise.all([loadShow(), loadMouth()])
  const audio = stage.querySelector('audio')
  const viewport = stage.querySelector('.broadcast-scene')
  const playButton = stage.querySelector('[data-play]')
  const muteButton = stage.querySelector('[data-mute]')
  const speaker = stage.querySelector('[data-speaker]')
  const title = stage.querySelector('[data-scene-title]')
  const caption = stage.querySelector('[data-caption]')
  const cameraLabel = stage.querySelector('[data-camera]')
  const progress = stage.querySelector('progress')
  const elapsed = stage.querySelector('[data-elapsed]')
  const aborter = new AbortController()
  const eventOptions = { signal: aborter.signal }
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const drawProduction = mountStageProduction(viewport)
  const sceneDurations = show.cues.map((cue, index) => (show.cues[index + 1]?.at ?? show.durationMs) - cue.at)
  const cameraPlans = show.cues.map((cue, index) => cue.scene === 'host' ? [] : planCamera('featured-show', sceneDurations[index]))
  let arena
  let frame
  let latestCue
  let lastSavedSecond = -1
  let completed = options.completed
  let disposed = false

  function formatTime(seconds) {
    const whole = Math.floor(seconds)
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
  }

  function update() {
    const duration = show.durationMs / 1000
    const time = completed ? duration : Math.min(audio.currentTime, duration)
    const cueIndex = Math.max(0, show.cues.findLastIndex(item => item.at <= time * 1000))
    const cue = show.cues[cueIndex]
    if (latestCue !== cue) {
      latestCue = cue
      viewport.dataset.scene = cue.scene
      speaker.textContent = cue.speaker
      title.textContent = cue.title
      caption.textContent = cue.caption
    }
    progress.value = completed ? 1 : time * 1000 / show.durationMs
    elapsed.textContent = completed ? formatTime(show.durationMs / 1000) : formatTime(time)
    const live = !audio.paused && !audio.ended
    viewport.classList.toggle('playing', live)
    const framing = cameraAt(cameraPlans[cueIndex], time * 1000 - cue.at, cue, reducedMotion.matches)
    drawProduction({ ...cue, positionMs: time * 1000 - cue.at, durationMs: sceneDurations[cueIndex],
      angle: framing.angle, inserts: cue.scene !== 'host' })
    if (viewport.dataset.cameraAngle !== framing.angle) {
      viewport.dataset.cameraAngle = framing.angle
      cameraLabel.textContent = `자동 카메라 · ${framing.label}`
    }
    arena?.draw(cue, time, live, (mouth[Math.floor(time * 25)] ?? 0) / 100, framing)
    const seconds = Math.floor(time)
    if (live && seconds !== lastSavedSecond) {
      lastSavedSecond = seconds
      options.onPosition(time)
    }
  }

  function run() {
    update()
    if (!audio.paused && !audio.ended) frame = requestAnimationFrame(run)
  }

  function setPlayLabel() {
    playButton.textContent = completed
      ? '공연 종료'
      : !audio.paused ? '일시정지' : audio.currentTime > 0 ? '이어 보기' : '공연 재생'
    playButton.disabled = completed
  }

  async function play() {
    if (completed) return
    if (!audio.paused) {
      audio.pause()
      return
    }
    const requested = audio.play()
    try {
      await requested
    } catch {
      if (!disposed) options.onError('공연 음원을 재생하지 못했습니다. 다시 시도해 주세요.')
      return
    }
    if (!disposed && !await options.onStart() && !disposed) {
      audio.pause()
      audio.currentTime = 0
      update()
    }
  }

  function restore() {
    if (!completed && options.position > 0) {
      audio.currentTime = Math.min(options.position, audio.duration || options.position)
    }
    update()
    setPlayLabel()
  }

  audio.addEventListener('loadedmetadata', restore, { ...eventOptions, once: true })
  audio.addEventListener('play', () => {
    cancelAnimationFrame(frame)
    setPlayLabel()
    run()
  }, eventOptions)
  audio.addEventListener('pause', () => {
    cancelAnimationFrame(frame)
    options.onPosition(audio.currentTime)
    setPlayLabel()
    update()
  }, eventOptions)
  audio.addEventListener('ended', () => {
    completed = true
    setPlayLabel()
    update()
    options.onEnd()
  }, eventOptions)
  playButton.addEventListener('click', play, eventOptions)
  muteButton.addEventListener('click', () => {
    audio.muted = !audio.muted
    muteButton.textContent = audio.muted ? '소리 켜기' : '음소거'
    muteButton.setAttribute('aria-pressed', String(audio.muted))
  }, eventOptions)
  if (audio.readyState >= HTMLMediaElement.HAVE_METADATA) restore()

  update()
  setPlayLabel()
  stage.hidden = false
  void import('./arena2d.js').then(async ({ createPhotoStage }) => {
    if (disposed) return
    const stage = await createPhotoStage(viewport)
    if (disposed) {
      stage.destroy()
      return
    }
    arena = stage
    viewport.classList.add('has-photo-stage')
    update()
  }).catch(() => {
    if (!disposed) viewport.classList.add('fallback')
  })

  return {
    destroy() {
      disposed = true
      options.onPosition(audio.currentTime)
      aborter.abort()
      cancelAnimationFrame(frame)
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
      arena?.destroy()
    },
  }
}

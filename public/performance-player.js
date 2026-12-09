import { animatePortrait } from './creative.js'
import { stageBackdrop } from './stages.js'
import { cameraAt, planCamera } from './camera-director.js'
import { mountStageProduction } from './stage-production.js'

const modelPath = '/assets/segmentation/'
const cutoutCache = new Map()
let model
let pipeline = Promise.resolve()

function loadModel() {
  if (!model) {
    model = new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = modelPath + 'selfie_segmentation.js'
      script.addEventListener('load', () => {
        try {
          const solution = new window.SelfieSegmentation({ locateFile: name => modelPath + name })
          solution.setOptions({ modelSelection: 0 })
          resolve(solution)
        } catch (error) {
          reject(error)
        }
      }, { once: true })
      script.addEventListener('error', reject, { once: true })
      document.head.append(script)
    })
  }
  return model
}

function avatarCutout(source, fullBody) {
  const cacheKey = `${Number(fullBody)}:${source}`
  const cached = cutoutCache.get(cacheKey)
  if (cached) return cached
  const bitmap = new Image()
  bitmap.src = source
  const decoded = bitmap.decode()
  // MediaPipe has one result callback per instance. Serialize image jobs.
  const job = pipeline.then(async () => {
    await decoded
    const factor = Math.min(1, 640 / Math.max(bitmap.naturalWidth, bitmap.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.naturalWidth * factor))
    canvas.height = Math.max(1, Math.round(bitmap.naturalHeight * factor))
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('Canvas unavailable')
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const segmenter = await loadModel()
    let maskRendered = false
    const output = document.createElement('canvas')
    output.width = canvas.width
    output.height = canvas.height
    const render = output.getContext('2d', { willReadFrequently: true })
    if (!render) throw new Error('Canvas unavailable')
    segmenter.onResults(({ segmentationMask }) => {
      render.drawImage(segmentationMask, 0, 0, canvas.width, canvas.height)
      render.globalCompositeOperation = 'source-in'
      render.drawImage(canvas, 0, 0)
      maskRendered = true
    })
    await segmenter.send({ image: canvas })
    if (!maskRendered) throw new Error('Avatar mask unavailable')
    const { data } = render.getImageData(0, 0, output.width, output.height)
    let visible = 0
    let top = output.height
    let bottom = 0
    for (let y = 0; y < output.height; y++) {
      let row = 0
      const offset = y * output.width * 4
      for (let x = 0; x < output.width; x++) if (data[offset + x * 4 + 3] > 128) row++
      visible += row
      if (row >= 3) {
        top = Math.min(top, y)
        bottom = y
      }
    }
    const ratio = visible / (output.width * output.height)
    if (ratio < (fullBody ? .025 : .08) || ratio > .96) throw new Error('No useful foreground')
    if (fullBody && (top > output.height * .17 || bottom < output.height * .83)) throw new Error('Incomplete full-body mask')
    return output.toDataURL('image/png')
  })
  // Observe errors even when the next render replaces the source.
  void decoded.catch(() => {})
  pipeline = job.catch(() => {})
  cutoutCache.set(cacheKey, job)
  if (cutoutCache.size > 12) cutoutCache.delete(cutoutCache.keys().next().value)
  return job
}

export function createPerformancePlayer({ stage, portrait, audio, modelStatus, onPlayback }) {
  const camera = document.createElement('div')
  camera.className = 'performance-camera-frame'
  portrait.before(camera)
  camera.append(portrait)
  const shotLabel = document.createElement('span')
  shotLabel.className = 'performance-camera-label'
  stage.append(shotLabel)
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const drawProduction = mountStageProduction(stage)
  let revision = 0
  let source
  let sourceFraming
  let motion
  let animation
  let frame
  let cameraOptions = { seed: 'studio-preview' }
  let shots = []

  function updateFrame() {
    const positionMs = audio.currentTime * 1000
    if (animation) animation.currentTime = positionMs
    const shot = cameraAt(shots, positionMs, {
      ...cameraOptions, preserveFullBody: cameraOptions.preserveFullBody || sourceFraming === 'full-body' || motion?.fullBody,
    }, reducedMotion.matches)
    if (stage.dataset.cameraAngle !== shot.angle || shotLabel.textContent !== `자동 카메라 · ${shot.label}`) {
      stage.dataset.cameraAngle = shot.angle
      shotLabel.textContent = `자동 카메라 · ${shot.label}`
    }
    camera.style.transformOrigin = `50% ${shot.height}%`
    camera.style.transform = `translateX(${shot.pan}%) scale(${shot.zoom})`
    drawProduction({ ...cameraOptions, positionMs, durationMs: cameraOptions.durationMs ?? audio.duration * 1000, angle: shot.angle,
      inserts: Boolean(source && cameraOptions.inserts) })
  }

  function updateCameraPlan() {
    shots = planCamera(cameraOptions.seed, cameraOptions.durationMs ?? audio.duration * 1000)
    updateFrame()
  }

  function tick() {
    updateFrame()
    if (!audio.paused && !audio.ended) frame = requestAnimationFrame(tick)
  }

  function updateMotion() {
    cancelAnimationFrame(frame)
    animation?.cancel()
    animation = !portrait.hidden ? animatePortrait(portrait, motion) : undefined
    animation?.pause()
    if (motion) stage.dataset.motion = motion.style
    else delete stage.dataset.motion
    tick()
  }

  function playback() {
    const playing = !audio.paused && !audio.ended
    stage.classList.toggle('performance-playing', playing)
    cancelAnimationFrame(frame)
    tick()
    onPlayback?.(playing)
  }

  audio.addEventListener('play', playback)
  audio.addEventListener('pause', playback)
  audio.addEventListener('ended', playback)
  audio.addEventListener('loadedmetadata', updateCameraPlan)
  audio.addEventListener('emptied', updateCameraPlan)
  audio.addEventListener('seeking', updateFrame)
  audio.addEventListener('seeked', updateFrame)
  audio.addEventListener('timeupdate', updateFrame)
  updateFrame()

  return {
    setStage(value) {
      stageBackdrop(stage, value)
    },

    setMotion(value) {
      motion = value
      updateMotion()
    },

    setCamera(options) {
      cameraOptions = options
      updateCameraPlan()
    },

    setPortrait(value, framing) {
      if (value === source && framing === sourceFraming) return
      source = value
      sourceFraming = framing
      const version = ++revision
      portrait.hidden = !value
      stage.classList.toggle('has-avatar', Boolean(value))
      stage.classList.toggle('avatar-full-body', framing === 'full-body')
      stage.dataset.cutout = value ? 'pending' : 'none'
      if (modelStatus) modelStatus.textContent = value ? '아바타 배경을 분리하고 있습니다…' : ''
      if (!value) {
        portrait.removeAttribute('src')
        updateMotion()
        return
      }
      portrait.src = value
      updateMotion()
      void avatarCutout(value, framing === 'full-body').then(result => {
        if (version !== revision) return
        portrait.src = result
        stage.dataset.cutout = 'ready'
        if (modelStatus) modelStatus.textContent = ''
      }).catch(() => {
        if (version !== revision) return
        stage.dataset.cutout = 'fallback'
        if (modelStatus) modelStatus.textContent = '이 이미지에서는 원본 사진을 무대에 표시합니다.'
      })
    },
  }
}

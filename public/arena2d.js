const portraits = {
  host: { column: 0, mouthX: 300, mouthY: 326 },
  aurora: { column: 1, mouthX: 246, mouthY: 319 },
  nova: { column: 2, mouthX: 304, mouthY: 278 },
}
const stripUrl = new URL('./performers.webp', import.meta.url).href

export async function createPhotoStage(container) {
  const image = new Image()
  image.src = stripUrl
  await image.decode()

  const canvas = document.createElement('canvas')
  canvas.setAttribute('aria-hidden', 'true')
  const context = canvas.getContext('2d', { alpha: true })
  if (!context) throw new Error('Canvas 2D unavailable')
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const width = image.naturalWidth / 3
  const height = image.naturalHeight
  const faceCropTop = 25
  const faceCropHeight = Math.min(860, height - faceCropTop)
  let viewportWidth = 0
  let viewportHeight = 0
  let last = { cue: { scene: 'host' }, time: 0, live: false, mouth: 0 }
  let ratio = 1
  container.append(canvas)

  function paint() {
    if (!viewportWidth || !viewportHeight) return
    const { cue, time, live, mouth, framing } = last
    const portrait = portraits[cue.scene]
    const beat = Math.max(0, time - (cue.at ?? 0) / 1000) * Math.PI * 2 * (cue.bpm ?? 80) / 60
    const moving = live && !reducedMotion.matches
    const sway = moving ? Math.sin(beat / 2) : 0
    const breath = moving ? Math.sin(beat / 4) : 0
    const zoom = 1.07 + (moving ? Math.abs(Math.sin(beat)) * .012 : 0)
    const factor = Math.max(viewportHeight / faceCropHeight, viewportWidth * .48 / width) * zoom
    const imageWidth = width * factor
    const imageHeight = faceCropHeight * factor
    const x = (viewportWidth - imageWidth) / 2 + sway * 8
    const centeredY = (viewportHeight - imageHeight) / 2
    const faceY = viewportHeight * .45 - (portrait.mouthY - faceCropTop) * factor
    const y = (cue.scene === 'host' ? centeredY : Math.max(centeredY, faceY)) + breath * 3

    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    context.clearRect(0, 0, viewportWidth, viewportHeight)
    context.save()
    if (framing) {
      const anchorX = viewportWidth / 2
      const anchorY = viewportHeight * framing.height / 100
      context.translate(anchorX + viewportWidth * framing.pan / 100, anchorY)
      context.scale(framing.zoom, framing.zoom)
      context.translate(-anchorX, -anchorY)
    }
    context.translate(viewportWidth / 2, viewportHeight / 2)
    context.rotate(sway * .013)
    context.translate(-viewportWidth / 2, -viewportHeight / 2)
    context.drawImage(image, portrait.column * width, faceCropTop, width, faceCropHeight, x, y, imageWidth, imageHeight)

    if (moving) {
      // Locally stretch the mouth, using the vocal envelope from the soundtrack.
      const radiusX = 42
      const radiusY = 32
      const mouthX = x + portrait.mouthX * factor
      const mouthY = y + (portrait.mouthY - faceCropTop) * factor
      const opening = .75 + mouth * .35
      context.save()
      context.beginPath()
      context.ellipse(mouthX, mouthY, radiusX * factor, radiusY * factor * .78, 0, 0, 2 * Math.PI)
      context.clip()
      context.drawImage(image, portrait.column * width + portrait.mouthX - radiusX, portrait.mouthY - radiusY,
        radiusX * 2, radiusY * 2, mouthX - radiusX * factor, mouthY - radiusY * factor * opening,
        radiusX * 2 * factor, radiusY * 2 * factor * opening)
      context.restore()
    }

    const fade = Math.min(24, imageWidth * .11)
    const shade = context.createLinearGradient(x, 0, x + imageWidth, 0)
    shade.addColorStop(0, '#140b22')
    shade.addColorStop(fade / imageWidth, 'transparent')
    shade.addColorStop(1 - fade / imageWidth, 'transparent')
    shade.addColorStop(1, '#100d1c')
    context.fillStyle = shade
    context.fillRect(x, y, imageWidth, imageHeight)
    context.restore()
  }

  const observer = new ResizeObserver(() => {
    const rect = container.getBoundingClientRect()
    viewportWidth = rect.width
    viewportHeight = rect.height
    ratio = Math.min(devicePixelRatio, 1.6)
    canvas.width = Math.round(viewportWidth * ratio)
    canvas.height = Math.round(viewportHeight * ratio)
    paint()
  })
  observer.observe(container)
  return {
    draw(cue, time, live, mouth, framing) {
      last = { cue, time, live, mouth, framing }
      paint()
    },
    destroy() {
      observer.disconnect()
      canvas.remove()
    },
  }
}

import { readFile } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'

const assets = new Map<string, [name: string, type: string]>([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/account', ['account.html', 'text/html; charset=utf-8']],
  ['/assets/account.js', ['account.js', 'text/javascript; charset=utf-8']],
  ['/assets/identity.js', ['identity.js', 'text/javascript; charset=utf-8']],
  ['/studio', ['studio.html', 'text/html; charset=utf-8']],
  ['/stage-lobby', ['studio.html', 'text/html; charset=utf-8']],
  ['/assets/camera-director.js', ['camera-director.js', 'text/javascript; charset=utf-8']],
  ['/assets/stage-production.js', ['stage-production.js', 'text/javascript; charset=utf-8']],
  ['/assets/audience-reactions.webp', ['audience-reactions.webp', 'image/webp']],
  ['/assets/performance-player.js', ['performance-player.js', 'text/javascript; charset=utf-8']],
  ['/assets/stages.js', ['stages.js', 'text/javascript; charset=utf-8']],
  ['/assets/creative.js', ['creative.js', 'text/javascript; charset=utf-8']],
  ['/assets/motion-recommendations.js', ['motion-recommendations.js', 'text/javascript; charset=utf-8']],
  ['/assets/studio.js', ['studio.js', 'text/javascript; charset=utf-8']],
  ['/assets/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/assets/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/assets/broadcast.js', ['broadcast.js', 'text/javascript; charset=utf-8']],
  ['/assets/arena2d.js', ['arena2d.js', 'text/javascript; charset=utf-8']],
  ['/assets/performers.webp', ['performers.webp', 'image/webp']],
  ['/assets/mouth.json', ['mouth.json', 'application/json; charset=utf-8']],
  ['/assets/show.json', ['show.json', 'application/json; charset=utf-8']],
  ['/assets/show.mp3', ['show.mp3', 'audio/mpeg']],
  ['/assets/stage.webp', ['stage.webp', 'image/webp']],
])

export async function serveWebsite(path: string, response: ServerResponse, range?: string) {
  const modelAsset = /^\/assets\/segmentation\/(selfie_segmentation(?:_landscape)?\.(?:js|binarypb|tflite)|selfie_segmentation_solution_(?:simd_)?wasm_bin\.(?:js|wasm|data))$/.exec(path)?.[1]
  if (modelAsset) {
    const content = await readFile(new URL(`../node_modules/@mediapipe/selfie_segmentation/${modelAsset}`, import.meta.url))
    const type = modelAsset.endsWith('.wasm') ? 'application/wasm'
      : modelAsset.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'application/octet-stream'
    respondAsset(response, content, type, undefined, 'public, max-age=86400')
    return true
  }
  const stage = /^\/assets\/(stages\/(?:rooftop|desert|garden|aurora-vault)\.webp)$/.exec(path)?.[1]
  if (stage) {
    const image = await readFile(new URL(`../public/${stage}`, import.meta.url))
    respondAsset(response, image, 'image/webp', undefined, 'public, max-age=3600')
    return true
  }
  const portrait = /^\/assets\/(avatars\/[0-2]-(?:straight|swept|wave)-(?:noir|rose|cobalt)\.webp)$/.exec(path)?.[1]
  if (portrait) {
    const image = await readFile(new URL(`../public/${portrait}`, import.meta.url))
    respondAsset(response, image, 'image/webp', undefined, 'public, max-age=3600')
    return true
  }
  const asset = assets.get(/^\/arena\/[0-9a-f-]{36}$/.test(path) ? '/studio' : path)
  if (!asset) return false
  const [name, type] = asset
  const content = await readFile(new URL(`../public/${name}`, import.meta.url))
  if (name === 'account.html') response.setHeader('referrer-policy', 'no-referrer')
  respondAsset(response, content, type, range,
    ['stage.webp', 'performers.webp'].includes(name) ? 'public, max-age=300, must-revalidate' : 'no-cache')
  return true
}

export function respondAsset(response: ServerResponse, content: Buffer, type: string, range?: string, cache = 'no-store') {
  const headers = {
    'content-type': type, 'cache-control': cache, 'x-content-type-options': 'nosniff',
  }
  if (type === 'audio/mpeg' || type === 'audio/wav') {
    const mediaHeaders = { ...headers, 'accept-ranges': 'bytes' }
    const bytes = /^bytes=(\d*)-(\d*)$/.exec(range ?? '')
    if (bytes && (bytes[1] || bytes[2])) {
      const start = bytes[1] ? Number(bytes[1]) : Math.max(0, content.length - Number(bytes[2]))
      const end = bytes[1] && bytes[2] ? Math.min(Number(bytes[2]), content.length - 1) : content.length - 1
      if (start > end) {
        response.writeHead(416, { ...mediaHeaders, 'content-range': `bytes */${content.length}` })
        response.end()
        return
      }
      const segment = content.subarray(start, end + 1)
      response.writeHead(206, {
        ...mediaHeaders,
        'content-range': `bytes ${start}-${end}/${content.length}`,
        'content-length': segment.length,
      })
      response.end(segment)
      return
    }
    response.setHeader('accept-ranges', 'bytes')
  }
  response.writeHead(200, { ...headers, 'content-length': content.length })
  response.end(content)
}

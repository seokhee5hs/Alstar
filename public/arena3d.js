import * as THREE from './vendor/three.module.min.js'

const sphere = new THREE.SphereGeometry(1, 26, 18)
const cylinder = new THREE.CylinderGeometry(1, 1, 1, 16)
const box = new THREE.BoxGeometry(1, 1, 1)

function material(color, options = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: .55, ...options })
}

function part(parent, geometry, paint, x, y, z, sx, sy, sz) {
  const mesh = new THREE.Mesh(geometry, paint)
  mesh.position.set(x, y, z)
  mesh.scale.set(sx, sy, sz)
  parent.add(mesh)
  return mesh
}

function joint(parent, x, y, z) {
  const pivot = new THREE.Group()
  pivot.position.set(x, y, z)
  parent.add(pivot)
  return pivot
}

function avatar(scene, appearance) {
  const root = joint(scene, 0, 0, 0)
  const body = joint(root, 0, 1.04, 0)
  const head = joint(body, 0, .86, 0)

  const skin = material(appearance.skin)
  const blush = material(appearance.skin, { roughness: .8 })
  const fabric = material(appearance.fabric, { roughness: .75 })
  const dark = material(0x171728)
  const hair = material(appearance.hair)
  const lip = material(appearance.lip)
  const white = material(0xffe9ee)
  const metal = material(0xc7cfdf, { metalness: .55, roughness: .29 })
  const glow = material(appearance.accent, { emissive: appearance.accent, emissiveIntensity: .8 })

  part(body, sphere, fabric, 0, .36, 0, .35, .40, .20)
  part(body, sphere, dark, 0, .11, 0, .28, .22, .169)
  part(body, cylinder, glow, 0, .20, 0, .29, .038, .187)
  part(body, sphere, skin, 0, .70, .01, .124, .14, .10)
  const lining = part(body, box, glow, -0.06, .43, .18, .032, .47, .02)
  lining.rotation.z = -.24
  part(body, sphere, metal, .16, .53, .15, .056, .06, .032)

  part(head, sphere, skin, 0, 0, .015, .26, .31, .235)
  part(head, sphere, hair, 0, .12, -.067, .282, .254, .215)
  const fringe = part(head, sphere, hair, -.10, .178, .166, .166, .076, .079)
  fringe.rotation.z = .40
  const accent = part(head, sphere, glow, -.154, .212, .174, .079, .018, .044)
  accent.rotation.z = .53
  if (appearance.tail) {
    const ponytail = part(head, sphere, hair, .16, -.032, -.21, .119, .401, .133)
    ponytail.rotation.z = .30
  }
  for (const side of [-1, 1]) {
    part(head, sphere, skin, side * .257, -.018, .01, .047, .081, .059)
    part(head, sphere, metal, side * .269, -.091, .066, .024, .036, .024)
    part(head, sphere, dark, side * .102, .029, .217, .060, .042, .027)
    part(head, sphere, white, side * .102, .027, .232, .05, .024, .018)
    part(head, sphere, glow, side * .096, .026, .249, .016, .017, .009)
    part(head, sphere, dark, side * .092, .029, .256, .010, .013, .006)
    const brow = part(head, sphere, hair, side * .112, .093, .214, .054, .012, .014)
    brow.rotation.z = side * -.13
  }
  part(head, sphere, blush, 0, -.044, .228, .038, .046, .044)
  part(head, sphere, lip, 0, -.12, .220, .077, .026, .03)
  const mouth = part(head, sphere, dark, 0, -.119, .247, .062, .012, .009)
  part(head, sphere, white, 0, -.114, .253, .040, .006, .003)

  function arm(side) {
    const upper = joint(body, side * .311, .55, 0)
    upper.rotation.z = side * .3
    part(upper, sphere, fabric, 0, -.10, 0, .123, .18, .113)
    part(upper, cylinder, glow, 0, -.21, 0, .102, .045, .10)
    const elbow = joint(upper, 0, -.27, 0)
    part(elbow, sphere, dark, 0, -.10, 0, .079, .146, .075)
    part(elbow, sphere, skin, 0, -.238, 0, .066, .082, .061)
    return { upper, elbow }
  }
  const free = arm(1)
  const mic = arm(-1)
  const microphone = joint(mic.elbow, 0, -.26, .06)
  part(microphone, cylinder, metal, 0, -.085, 0, .051, .22, .051)
  part(microphone, sphere, dark, 0, -.211, 0, .073, .074, .073)
  part(microphone, cylinder, glow, 0, -.169, 0, .063, .027, .063)

  function leg(side) {
    const hip = joint(root, side * .135, 1.04, 0)
    part(hip, sphere, dark, 0, -.21, 0, .135, .29, .137)
    const knee = joint(hip, 0, -.46, 0)
    part(knee, sphere, fabric, 0, -.22, 0, .102, .252, .114)
    part(knee, sphere, dark, 0, -.48, .061, .131, .102, .191)
    part(knee, box, glow, 0, -.518, .13, .184, .035, .166)
    return { hip, knee }
  }
  return { root, body, head, mouth, free, mic, legs: [leg(-1), leg(1)] }
}

export function createArena(container) {
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' })
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.7))
  renderer.domElement.setAttribute('aria-hidden', 'true')
  container.append(renderer.domElement)
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(35, 1, .1, 50)
  const ambient = new THREE.HemisphereLight(0xf3deff, 0x4d315c, 2.25)
  scene.add(ambient)
  const key = new THREE.DirectionalLight(0xffe1ed, 3.2)
  key.position.set(1, 4, 5)
  scene.add(key)
  const rim = new THREE.DirectionalLight(0x86b3ff, 3.4)
  rim.position.set(-2, 3, -3)
  scene.add(rim)

  const artists = {
    host: avatar(scene, { hair: 0x311c63, skin: 0xd59dc0, lip: 0xa83c84, fabric: 0x413078, accent: 0xcb92ff, tail: true }),
    aurora: avatar(scene, { hair: 0x2a1633, skin: 0xe7a589, lip: 0xab365a, fabric: 0x7e214e, accent: 0xff6acf, tail: true }),
    nova: avatar(scene, { hair: 0x172439, skin: 0xcfa38b, lip: 0x8c4953, fabric: 0x17385e, accent: 0x69baff, tail: false }),
  }
  const floorPaint = material(0x221331, { metalness: .4 })
  part(scene, cylinder, floorPaint, 0, -.03, 0, 2.03, .12, 2.03)
  const rings = []
  for (const radius of [1.2, 1.8, 2.4]) {
    const paint = new THREE.MeshBasicMaterial({ color: 0xa35fff, transparent: true, opacity: .7 })
    const ring = part(scene, new THREE.TorusGeometry(radius, .018, 8, 72), paint, 0, .045, 0, 1, 1, 1)
    ring.rotation.x = -Math.PI / 2
    rings.push(ring)
  }
  const settings = { host: 0xbe8aff, aurora: 0xff65ba, nova: 0x64afff }
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches
  let currentScene
  let currentTime = 0
  let animationFrame
  let opening = 0

  function animate(cue, time, playing) {
    const cueTime = Math.max(0, time - (cue.at ?? 0) / 1000)
    const motionTime = reducedMotion ? cueTime * .35 : cueTime
    const beat = motionTime * Math.PI * 2 * (cue.bpm ?? 85) / 60
    const groove = Math.sin(beat / 2)
    const performer = artists[cue.scene]
    if (cue.scene !== currentScene) {
      for (const [name, artist] of Object.entries(artists)) artist.root.visible = name === cue.scene
      rim.color.setHex(settings[cue.scene])
      for (const ring of rings) ring.material.color.setHex(settings[cue.scene])
      currentScene = cue.scene
    }
    performer.root.position.x = playing ? groove * .13 : 0
    performer.root.position.y = playing ? Math.abs(Math.sin(beat)) * .035 : 0
    performer.body.rotation.z = playing ? groove * .10 : 0
    performer.body.rotation.y = playing ? Math.sin(beat / 3) * .22 : 0
    performer.head.rotation.y = playing ? Math.sin(beat / 2.4) * .17 : 0
    performer.head.rotation.x = playing ? Math.cos(beat) * .035 : 0
    performer.mouth.scale.y = playing ? .011 + opening * .040 : .011
    performer.free.upper.rotation.z = .46 + (playing ? groove * .52 : 0)
    performer.free.upper.rotation.x = playing ? -.3 + groove * .19 : -.2
    performer.free.elbow.rotation.x = playing ? -.66 + Math.cos(beat / 2) * .24 : -.55
    performer.mic.upper.rotation.z = -1.35
    performer.mic.upper.rotation.x = -.22
    performer.mic.elbow.rotation.z = 3.48 + (playing ? groove * .07 : 0)
    performer.mic.elbow.rotation.x = .40
    performer.legs.forEach(({ hip, knee }, index) => {
      const step = playing ? groove * (index === 0 ? -.15 : .15) : 0
      hip.rotation.z = index === 0 ? -.13 : .13
      hip.rotation.x = step
      knee.rotation.x = Math.max(0, -step * 1.4)
    })
    rings.forEach((ring, index) => {
      ring.material.opacity = .35 + (playing ? .29 * (.5 + .5 * Math.cos(beat - index * .7)) : 0)
    })
    camera.position.set(playing && !reducedMotion ? groove * .13 : 0, 1.59, 4.65)
    camera.lookAt(0, 1.17, 0)
    renderer.render(scene, camera)
  }

  let latest = { scene: 'host' }
  let playing = false
  const observer = new ResizeObserver(() => {
    const { width, height } = container.getBoundingClientRect()
    if (height < 1 || width < 1) return
    camera.aspect = width / height
    renderer.setSize(width, height)
    animate(latest, currentTime, playing)
  })
  observer.observe(container)

  return {
    draw(cue, time, live, mouthOpening) {
      latest = cue
      currentTime = time
      playing = live
      opening = mouthOpening
      cancelAnimationFrame(animationFrame)
      animationFrame = requestAnimationFrame(() => animate(latest, currentTime, playing))
    },
    destroy() {
      cancelAnimationFrame(animationFrame)
      observer.disconnect()
      scene.traverse(object => {
        if (!object.isMesh) return
        if (object.geometry !== sphere && object.geometry !== cylinder && object.geometry !== box) {
          object.geometry.dispose()
        }
        object.material.dispose()
      })
      renderer.dispose()
      renderer.domElement.remove()
    },
  }
}

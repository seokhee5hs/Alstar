import { z } from 'zod'

const styles = {
  pop: { label: 'K-pop·EDM', rhythm: '또렷한 후렴과 박자 강조', lift: 1.4, travel: 2.6, tilt: .8, accents: 2 },
  trot: { label: '트로트', rhythm: '두 박자마다 좌우 체중 이동', lift: .8, travel: 2.1, tilt: 1, accents: 2 },
  hiphop: { label: '힙합', rhythm: '낮은 바운스와 뒤박 강조', lift: 1.3, travel: 2.7, tilt: 1.2, accents: 2 },
  reggae: { label: '레게', rhythm: '오프비트에 맞춘 느긋한 스웨이', lift: .65, travel: 2.6, tilt: 1, accents: 4 },
  lyrical: { label: '발라드·R&B', rhythm: '긴 호흡과 부드러운 이동', lift: .5, travel: 1.8, tilt: .6, accents: 4 },
  rock: { label: '록', rhythm: '강한 백비트와 짧은 악센트', lift: 1.35, travel: 2.8, tilt: 1, accents: 2 },
  swing: { label: '재즈·라틴', rhythm: '엇박과 짧은 방향 전환', lift: 1, travel: 2.4, tilt: 1.2, accents: 4 },
  fusion: { label: '국악 퓨전', rhythm: '완만한 호흡과 좌우의 여백', lift: .6, travel: 2.5, tilt: .8, accents: 4 },
} as const

type StyleId = keyof typeof styles
const styleIds = Object.keys(styles) as StyleId[]
export const choreographyStyles = styleIds.map(id => ({ id, label: styles[id].label }))

const matches: Record<string, StyleId> = {
  'Korean trot': 'trot', 'Hip-hop': 'hiphop', Reggae: 'reggae', Ballad: 'lyrical', 'R&B': 'lyrical',
  Rock: 'rock', Jazz: 'swing', 'Latin pop': 'swing', 'Korean traditional fusion': 'fusion',
}

export const choreographyRequest = z.strictObject({
  songId: z.uuid().optional(), bpm: z.number().int().min(72).max(150),
  genre: z.enum(['auto', ...styleIds]),
})
export const saveChoreography = choreographyRequest.extend({ id: z.uuid(), candidate: z.number().int().min(0).max(3) })

export function recommendChoreography(input: z.infer<typeof choreographyRequest>, song?: { genre: string; bpm: number }) {
  const genre = input.genre === 'auto' ? (matches[song?.genre ?? ''] ?? 'pop') : input.genre
  const { label, rhythm, lift, travel, tilt, accents } = styles[genre]
  const bpm = song?.bpm ?? input.bpm
  const beat = 60_000 / bpm
  const frame = (x: number, y = 0, scale = 1, rotate = 0, at?: number) => ({ x, y, scale, rotate, at })
  const neutral = frame(0)
  const variants = [
    { title: '좌우 스텝', description: '정면 전신 · 좌우 교차', shot: 'front', style: 'sway' as const, beats: 4,
      keyframes: [neutral, frame(-travel, -lift / 2, 1.015, -tilt), neutral, frame(travel, -lift / 2, 1.015, tilt), neutral] },
    { title: '리듬 바운스', description: '전신 고정 · 박자에 맞춘 반동', shot: 'steady', style: 'pulse' as const, beats: accents,
      keyframes: [neutral, frame(-travel / 3, -lift, 1.045, -tilt / 2, .4), frame(travel / 3, 0, 1.01, tilt / 2, .65), neutral] },
    { title: '무대 가로 이동', description: '전신 와이드 · 부드러운 이동', shot: 'wide', style: 'glide' as const, beats: 8,
      keyframes: [neutral, frame(-travel, -.35, 1.025, -tilt), frame(travel, -.35, 1.025, tilt), neutral] },
    { title: '후렴 악센트', description: '전신 근접 · 끝박 강조', shot: 'near', style: 'pulse' as const, beats: 4,
      keyframes: [neutral, frame(-travel / 2, -.3, 1.02, -tilt), frame(travel / 2, -.3, 1.02, tilt), frame(0, -lift, 1.06), neutral] },
  ]
  return { genre, label, rhythm, bpm, candidates: variants.map((variant, index) => ({
    index, title: `${label} ${variant.title}`, description: variant.description, shot: variant.shot, style: variant.style,
    bpm, periodMs: Math.round(variant.beats * beat), keyframes: variant.keyframes.map((item, i) => ({
      ...item, at: item.at ?? i / (variant.keyframes.length - 1),
    })), fullBody: true as const,
  })) }
}

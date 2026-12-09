import { stageBackdrop } from './stages.js'

const motionName = motion => motion.title ?? ({ sway: '좌우 스텝', pulse: '박자 강조', glide: '무대 글라이드' })[motion.style] ?? '저장된 안무'

export function mountMotion({ post, getMedia, selectAsset, animatePortrait, genres, genreLabel }) {
  const el = id => document.getElementById(id)
  const form = el('motion-generate')
  const songSelect = el('motion-song')
  const savedSelect = el('saved-motion')
  const status = el('motion-status')
  const candidates = el('motion-candidates')
  const portrait = el('motion-demo-avatar')
  const audio = el('motion-audio')
  const playButton = el('play-motion')
  const applyButton = el('use-motion')
  let songs = [], saved = []
  let recommendation, selection, animation, frame
  let imageUrl, audioUrl
  let requestVersion = 0

  form.elements.genre.append(...genres.map(({ id, label }) => new Option(label, id)))

  function source() {
    const draft = getMedia()
    const song = songSelect.value ? songs.find(item => item.id === songSelect.value) : draft.song
    return { song, upload: song ? undefined : draft.recording }
  }

  function syncSource() {
    const { song, upload } = source()
    form.elements.bpm.disabled = Boolean(song)
    if (song) form.elements.bpm.value = song.bpm
    el('motion-song-hint').textContent = song ? `${song.title} · ${genreLabel(song.genre)} · ${song.bpm} BPM`
      : upload ? '업로드한 음원에 맞춰 장르와 BPM을 선택하세요.' : '음원 없이 연습하려면 장르와 BPM을 선택하세요.'
    return { song, upload }
  }

  function stopPreview() {
    audio.pause()
    animation?.cancel()
    cancelAnimationFrame(frame)
    audio.removeAttribute('src')
    portrait.removeAttribute('src')
    if (audioUrl) URL.revokeObjectURL(audioUrl)
    if (imageUrl) URL.revokeObjectURL(imageUrl)
    audioUrl = imageUrl = undefined
  }

  function drawPreview() {
    stopPreview()
    el('motion-preview').hidden = !selection
    if (!selection) return
    const draft = getMedia()
    const { song, upload } = recommendation?.media ?? source()
    stageBackdrop(portrait.parentElement, draft.stage)
    portrait.parentElement.dataset.shot = selection.shot ?? 'front'
    portrait.hidden = !draft.photo
    el('motion-avatar-hint').hidden = Boolean(draft.photo)
    if (draft.photo) portrait.src = imageUrl = URL.createObjectURL(draft.photo)
    audio.hidden = !song && !upload
    if (song) audio.src = `/api/v1/studio/creative/music/${encodeURIComponent(song.id)}/audio`
    else if (upload) audio.src = audioUrl = URL.createObjectURL(upload)
    playButton.disabled = !draft.photo
    playButton.textContent = audio.hidden ? '안무 미리보기' : '음원과 안무 미리보기'
  }

  function tick() {
    if (animation) animation.currentTime = audio.currentTime * 1000
    if (!audio.paused && !audio.ended) frame = requestAnimationFrame(tick)
  }

  audio.addEventListener('play', () => {
    animation?.cancel()
    animation = !portrait.hidden ? animatePortrait(portrait, selection) : undefined
    animation?.pause()
    cancelAnimationFrame(frame)
    tick()
  })
  audio.addEventListener('seeked', () => { if (animation) animation.currentTime = audio.currentTime * 1000 })
  audio.addEventListener('pause', () => cancelAnimationFrame(frame))
  playButton.addEventListener('click', async () => {
    if (audio.hidden) {
      animation?.cancel()
      animation = animatePortrait(portrait, selection, false)
      return
    }
    try {
      audio.currentTime = 0
      await audio.play()
    } catch { status.textContent = '음원 미리보기를 재생할 수 없습니다.' }
  })

  function clearRecommendations() {
    requestVersion++
    if (recommendation) selection = undefined
    recommendation = undefined
    el('motion-recommendations').hidden = true
    candidates.replaceChildren()
    drawPreview()
  }

  form.addEventListener('change', () => {
    clearRecommendations()
    syncSource()
    status.textContent = ''
  })

  form.addEventListener('submit', async event => {
    event.preventDefault()
    const button = event.submitter
    clearRecommendations()
    const version = requestVersion
    const media = syncSource()
    const body = { songId: media.song?.id, bpm: Number(form.elements.bpm.value), genre: form.elements.genre.value }
    button.disabled = true
    status.textContent = '안무를 추천하고 있습니다…'
    try {
      const result = await post('/motion/recommend', body)
      if (version !== requestVersion) return
      recommendation = { body, media, ids: result.candidates.map(() => crypto.randomUUID()) }
      savedSelect.value = ''
      selection = result.candidates[0]
      candidates.replaceChildren(...result.candidates.map(candidate => {
        const card = document.createElement('label')
        card.className = 'motion-choice'
        const radio = document.createElement('input')
        radio.type = 'radio'
        radio.name = 'motion-candidate'
        radio.checked = candidate === selection
        const title = document.createElement('strong')
        title.textContent = candidate.title
        const detail = document.createElement('small')
        detail.textContent = candidate.description
        radio.addEventListener('change', () => { selection = candidate; drawPreview() })
        card.append(radio, title, detail)
        return card
      }))
      el('motion-recommendations').hidden = false
      status.textContent = `${result.label} · ${result.bpm} BPM · ${result.rhythm}`
      drawPreview()
    } catch (error) {
      if (version === requestVersion) status.textContent = error.message
    } finally { button.disabled = false }
  })

  savedSelect.addEventListener('change', () => {
    clearRecommendations()
    selection = saved.find(motion => motion.id === savedSelect.value)
    drawPreview()
  })

  applyButton.addEventListener('click', async () => {
    if (!selection) return
    const candidate = selection
    const batch = recommendation
    applyButton.disabled = true
    try {
      const motion = batch ? await post('/motion/select', { ...batch.body, id: batch.ids[candidate.index], candidate: candidate.index }) : candidate
      selectAsset('motion', motion)
      if (batch) refresh(songs, [motion, ...saved.filter(item => item.id !== motion.id)])
      status.textContent = `${motionName(motion)}를 현재 공연에 적용했습니다.`
    } catch (error) { status.textContent = error.message }
    finally { applyButton.disabled = false }
  })

  function refresh(tracks, motions) {
    songs = tracks
    saved = motions
    const selectedSong = songSelect.value
    const selectedSaved = savedSelect.value
    songSelect.replaceChildren(new Option('현재 공연 음원', ''), ...songs.map(song => new Option(`${song.title} · ${genreLabel(song.genre)}`, song.id)))
    if (songs.some(song => song.id === selectedSong)) songSelect.value = selectedSong
    savedSelect.replaceChildren(new Option('안무 선택', ''), ...saved.map(motion => new Option(`${motionName(motion)} · ${motion.bpm} BPM`, motion.id)))
    if (saved.some(motion => motion.id === selectedSaved)) savedSelect.value = selectedSaved
    el('motion-library').hidden = saved.length === 0
    syncSource()
  }

  return {
    refresh, stopPreview,
    activate() {
      const current = syncSource()
      if (recommendation && (recommendation.media.song?.id !== current.song?.id || recommendation.media.upload !== current.upload)) clearRecommendations()
      else drawPreview()
    },
  }
}

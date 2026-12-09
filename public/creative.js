import { mountStages } from './stages.js'

const base = '/api/v1/studio/creative'
const hairLabels = { straight: '스트레이트', swept: '올림·올백', wave: '웨이브' }
const outfitLabels = { noir: '누아르', rose: '로즈', cobalt: '코발트' }
const motionLabels = { sway: '좌우 스텝', pulse: '박자 강조', glide: '무대 글라이드' }
const el = id => document.getElementById(id)
const portrait = (identity, { hair, outfit }) => `/assets/avatars/${identity}-${hair}-${outfit}.webp`
const songAudio = id => `${base}/music/${encodeURIComponent(id)}/audio`

export function animatePortrait(image, motion, loop = true) {
  if (!image?.animate || !motion || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const frames = motion.keyframes.map(frame => ({
    transform: `translate(${frame.x}%, ${frame.y}%) scale(${frame.scale})`,
  }))
  return image.animate(frames, {
    duration: motion.periodMs, easing: 'ease-in-out', iterations: loop ? Infinity : 2,
  })
}

export async function mountCreative({ request, selectAsset, setTrackOptions }) {
  const panel = el('creative-workbench')
  panel.hidden = false
  const status = el('creative-status')
  const batchForm = el('avatar-pick')
  const avatarForm = el('avatar-style')
  const avatarGenerate = el('avatar-generate')
  const avatarStatus = el('avatar-generation-status')
  const avatarSubmit = avatarGenerate.querySelector('button[type=submit]')
  const avatarSubmitLabel = avatarSubmit.textContent
  const musicGenerate = el('music-generate')
  const musicGenre = el('music-genre')
  const musicStatus = el('music-generation-status')
  const keyInput = el('google-api-key')
  const keyStatus = el('google-key-status')
  const keyBadge = el('google-key-badge')
  const avatarKeyHint = el('avatar-key-hint')
  const musicEngine = el('music-engine')
  const avatarKeyHintDefault = avatarKeyHint.textContent
  const localMusicCopy = musicEngine.textContent
  const selections = { avatar: '', music: '', motion: '' }
  let library = await request(base)
  let batch = library.lastBatch
  let batchSaved = library.lastBatchSaved
  let avatarPhoto
  let motionPreview
  let currentTab
  let googleKey = ''
  let avatarRunning = false
  let stages
  const genreLabels = new Map(library.musicGenres.map(genre => [genre.id, genre.label]))
  const localGenres = document.createElement('optgroup')
  const googleGenres = document.createElement('optgroup')
  localGenres.label = '기본 장르'
  googleGenres.label = 'Google Lyria 장르'
  for (const genre of library.musicGenres) {
    const group = genre.local ? localGenres : googleGenres
    group.append(new Option(genre.label, genre.id))
  }
  googleGenres.disabled = true
  musicGenre.replaceChildren(localGenres, googleGenres)
  let lastLocalGenre = musicGenre.value
  musicGenre.addEventListener('change', () => {
    if (musicGenre.selectedOptions[0]?.parentElement === localGenres) lastLocalGenre = musicGenre.value
  })

  function showKeyStatus() {
    keyStatus.textContent = googleKey ? 'Google 키 적용됨 · 이 페이지에서만 사용합니다.' : 'Google 키를 적용해 주세요.'
    if (keyInput.value.trim() !== googleKey) keyStatus.textContent += ' 입력한 키를 사용하려면 적용 버튼을 눌러 주세요.'
  }

  function selectGoogleKey(value) {
    googleKey = value
    keyInput.value = value
    showKeyStatus()
    keyBadge.hidden = !value
    el('clear-google-key').hidden = !value
    avatarKeyHint.textContent = value ? 'Google Gemini가 프롬프트를 바탕으로 2D 아바타 시안 3장을 생성합니다.' : avatarKeyHintDefault
    avatarSubmit.disabled = !value || avatarRunning
    stages?.syncKey()
    googleGenres.disabled = !value
    if (!value && musicGenre.selectedOptions[0]?.parentElement === googleGenres) musicGenre.value = lastLocalGenre
    musicEngine.textContent = value ? 'Google Lyria가 MP3를 생성합니다. 장르와 BPM은 목표이며, 선택한 길이로 다듬어 저장합니다.' : localMusicCopy
    musicGenerate.querySelector('button[type=submit]').textContent = value ? 'Google Lyria로 음원 생성' : '무료 음원 생성'
    for (const form of [avatarGenerate, musicGenerate]) form.dispatchEvent(new Event('input'))
  }

  keyInput.addEventListener('input', showKeyStatus)
  el('google-key-form').addEventListener('submit', event => {
    event.preventDefault()
    if (!window.isSecureContext) {
      keyStatus.textContent = 'Google API 키는 HTTPS 주소에서 입력해 주세요.'
      return
    }
    const value = keyInput.value.trim()
    if (!/^[A-Za-z0-9._-]{16,200}$/.test(value)) {
      keyStatus.textContent = 'Google AI Studio에서 발급받은 API 키를 확인해 주세요.'
      return
    }
    selectGoogleKey(value)
  })
  el('clear-google-key').addEventListener('click', () => selectGoogleKey(''))
  window.addEventListener('pagehide', () => selectGoogleKey(''))

  function chooseTab(tab) {
    for (const button of panel.querySelectorAll('[data-creative-tab]')) {
      const active = button.dataset.creativeTab === tab
      button.setAttribute('aria-pressed', String(active))
      el(`creative-${button.dataset.creativeTab}`).hidden = !active
    }
    if (currentTab === 'motion' && currentTab !== tab) motionPreview?.cancel()
    currentTab = tab
  }
  for (const button of panel.querySelectorAll('[data-creative-tab]')) {
    button.addEventListener('click', () => chooseTab(button.dataset.creativeTab))
  }
  const requestedTab = new URLSearchParams(location.search).get('tool')
  chooseTab(['avatars', 'music', 'motion', 'stage'].includes(requestedTab) ? requestedTab : 'avatars')
  for (const jump of document.querySelectorAll('[data-creative-jump]')) {
    jump.addEventListener('click', () => {
      chooseTab(jump.dataset.creativeJump)
      panel.scrollIntoView({ block: 'start', behavior: 'smooth' })
    })
  }
  function updateTokens(tokens) {
    library.tokens = tokens
    updateBalance()
  }

  function updateBalance() {
    el('creative-balance').textContent = `에셋용 기본 토큰 ${library.tokens}개`
  }

  function avatarCard(candidate, index) {
    const label = document.createElement('label')
    label.className = 'avatar-option'
    if (batch.framing === 'full-body') label.classList.add('avatar-option-full-body')
    const image = new Image()
    image.src = candidate.imageUrl ?? portrait(candidate.identityRef, candidate.style)
    image.alt = `아바타 시안 ${index + 1}`
    const choice = document.createElement('input')
    choice.type = 'radio'
    choice.name = 'candidate'
    choice.value = index
    choice.checked = index === 0
    const info = document.createElement('span')
    info.textContent = `시안 ${index + 1}`
    label.append(image, choice, info)
    return label
  }

  function drawBatch() {
    batchForm.hidden = !batch || batchSaved
    el('avatar-candidates').replaceChildren(...(batch?.candidates ?? []).map(avatarCard))
  }

  function options(select, list, label, selected) {
    select.replaceChildren(...list.map(item => new Option(label(item), item.id)))
    if (list.some(item => item.id === selected)) select.value = selected
    return select.value
  }

  function selectedAvatar() {
    const id = avatarForm.elements.id.value
    return library.avatars.find(item => item.id === id)
  }

  function currentLook() {
    return { hair: avatarForm.elements.hair.value, outfit: avatarForm.elements.outfit.value }
  }

  function drawLook() {
    const avatar = selectedAvatar()
    if (!avatar) return
    const url = avatar.imageUrl ?? portrait(avatar.identityRef, currentLook())
    el('avatar-style-preview').src = url
    el('avatar-style-preview').alt = avatar.imageUrl ? `${avatar.name} AI 생성 아바타` : `${avatar.name} · ${hairLabels[currentLook().hair]} · ${outfitLabels[currentLook().outfit]} 재킷`
  }

  function pickSavedAvatar() {
    const avatar = selectedAvatar()
    if (!avatar) return
    selections.avatar = avatar.id
    avatarForm.elements.hair.value = avatar.hair
    avatarForm.elements.outfit.value = avatar.outfit
    el('avatar-look-controls').hidden = Boolean(avatar.imageUrl)
    el('avatar-stable-look').hidden = !avatar.imageUrl
    avatarForm.querySelector('button[type=submit]').hidden = Boolean(avatar.imageUrl)
    drawLook()
  }

  function syncAudio() {
    selections.music = el('saved-music').value
    if (!selections.music) return
    const preview = el('generated-audio')
    const url = songAudio(selections.music)
    if (preview.getAttribute('src') !== url) preview.src = url
    const song = library.songs.find(item => item.id === selections.music)
    if (song) el('motion-generate').elements.bpm.value = song.bpm
  }

  function drawLibrary() {
    updateBalance()
    el('avatar-empty').hidden = library.avatars.length > 0
    avatarForm.hidden = library.avatars.length === 0
    el('music-library').hidden = library.songs.length === 0
    el('motion-library').hidden = library.motions.length === 0
    options(el('saved-avatar'), library.avatars, item => item.name, selections.avatar)
    pickSavedAvatar()
    options(el('saved-music'), library.songs, song => `${song.title} · ${genreLabels.get(song.genre) ?? song.genre} · ${song.bpm} BPM`, selections.music)
    syncAudio()
    setTrackOptions(library.songs)
    selections.motion = options(el('saved-motion'), library.motions,
      motion => `${motionLabels[motion.style]} · ${motion.bpm} BPM`, selections.motion)
  }

  async function refresh() {
    library = await request(base)
    drawLibrary()
  }

  function post(path, body, key) {
    return request(base + path, { method: 'POST', body, googleKey: key })
  }

  function formAction(form, handler, feedback = status, canSubmit = () => true) {
    const submit = form.querySelector('button[type=submit]')
    let requestId
    form.addEventListener('input', () => { requestId = undefined })
    form.addEventListener('submit', async event => {
      event.preventDefault()
      if (submit.disabled || !canSubmit()) return
      submit.disabled = true
      feedback.textContent = ''
      try {
        requestId ??= crypto.randomUUID()
        const claimed = requestId
        await handler(Object.fromEntries(new FormData(form)), claimed)
        if (requestId === claimed) requestId = undefined
      } catch (error) {
        feedback.textContent = error.message
      } finally {
        submit.disabled = !canSubmit()
        updateBalance()
      }
    })
  }

  async function waitForGeneration(result, path, onProgress, timeout = 435_000) {
    const deadline = Date.now() + timeout
    while (result.state === 'generating' && Date.now() < deadline) {
      onProgress?.(result)
      await new Promise(resolve => setTimeout(resolve, 2500))
      result = await request(path(result.id), { signal: AbortSignal.timeout(15_000) })
    }
    if (result.state !== 'complete') throw new Error('생성 작업을 마치지 못했습니다. 다시 시도해 주세요.')
    return result
  }

  async function applyGeneratedAvatars(getResult) {
    avatarRunning = true
    avatarSubmit.textContent = '시안 생성 중…'
    avatarStatus.textContent = '아바타 생성 요청을 보내고 있습니다…'
    try {
      const result = await waitForGeneration(await getResult(), id => `${base}/avatars/jobs/${id}`, ({ completed }) => {
        const message = Number.isInteger(completed)
          ? `Gemini가 생성 중입니다. 시안 ${completed}/3장 완료.`
          : 'AI가 아바타 시안 3장을 생성하고 있습니다. 몇 분 걸릴 수 있습니다.'
        if (avatarStatus.textContent !== message) avatarStatus.textContent = message
      })
      batch = result.batch
      batchSaved = false
      updateTokens(result.tokens)
      drawBatch()
      avatarStatus.textContent = '시안 3개를 준비했습니다. 아래에서 사용할 아바타를 선택해 저장하세요.'
    } finally {
      avatarRunning = false
      avatarSubmit.textContent = avatarSubmitLabel
    }
  }

  formAction(avatarGenerate, ({ prompt, framing }, id) => applyGeneratedAvatars(() => request(base + '/avatars/generate', {
    method: 'POST', body: { id, prompt, framing }, googleKey, signal: AbortSignal.timeout(15_000),
  })), avatarStatus, () => Boolean(googleKey))
  if (library.activeAvatarJob) {
    avatarSubmit.disabled = true
    void applyGeneratedAvatars(() => ({ state: 'generating', id: library.activeAvatarJob }))
      .catch(error => { avatarStatus.textContent = error.message })
      .finally(() => { avatarSubmit.disabled = !googleKey })
  }

  formAction(batchForm, async ({ name, candidate }) => {
    if (!batch) return
    const avatar = await post('/avatars/save', { jobId: batch.id, name, candidate: Number(candidate) })
    selections.avatar = avatar.id
    batchSaved = true
    drawBatch()
    await refresh()
    status.textContent = `${avatar.name}의 얼굴과 스타일을 보관함에 저장했습니다.`
  })

  el('saved-avatar').addEventListener('change', pickSavedAvatar)
  for (const item of ['avatar-hair', 'avatar-outfit']) el(item).addEventListener('change', drawLook)
  formAction(avatarForm, async ({ id, hair, outfit }) => {
    await post('/avatars/style', { id, hair, outfit })
    await refresh()
    status.textContent = '같은 얼굴에 의상과 헤어를 적용해 저장했습니다.'
  })

  el('use-avatar').addEventListener('click', async () => {
    const avatar = selectedAvatar()
    if (!avatar) return
    try {
      const style = currentLook()
      const url = avatar.imageUrl ?? portrait(avatar.identityRef, style)
      avatarPhoto = url
      const image = await request(url, { media: true })
      selectAsset('avatar', { ...avatar, ...style }, image)
      const motionAvatar = el('motion-demo-avatar')
      motionAvatar.src = avatarPhoto
      motionAvatar.classList.toggle('avatar-full-body', avatar.framing === 'full-body')
      status.textContent = `${avatar.name} 아바타를 공연에 연결했습니다.`
    } catch (error) {
      status.textContent = error.message
    }
  })

  async function useSong(song) {
    if (!song) return
    const audio = await request(songAudio(song.id), { media: true })
    selectAsset('song', song, audio)
    status.textContent = `「${song.title}」 음원을 공연에 연결했습니다.`
  }

  async function applyGeneratedSong(song) {
    selections.music = song.id
    library.songs = [song, ...library.songs.filter(track => track.id !== song.id)]
    drawLibrary()
    try {
      await useSong(song)
      musicStatus.textContent = `「${song.title}」 음원을 만들고 현재 공연에 자동 적용했습니다.`
    } catch (error) {
      musicStatus.textContent = `음원은 보관함에 저장됐습니다. 적용을 다시 시도해 주세요. ${error.message}`
    }
  }

  formAction(musicGenerate, async ({ title, prompt, genre, bpm, seconds }, id) => {
    const key = googleKey
    musicStatus.textContent = key ? 'Google Lyria가 음원을 생성하고 있습니다…' : 'Magenta가 멜로디를 생성하고 있습니다…'
    const result = await post('/music', { id, title, prompt, genre, bpm: Number(bpm), seconds: Number(seconds) }, key)
    if (key) await applyGeneratedSong((await waitForGeneration(result, jobId => `${base}/music/${jobId}/job`)).song)
    else await applyGeneratedSong(result)
  }, musicStatus)
  if (library.activeMusicJob) {
    const submit = musicGenerate.querySelector('button[type=submit]')
    submit.disabled = true
    musicStatus.textContent = 'Google Lyria가 음원을 생성하고 있습니다…'
    void waitForGeneration({ state: 'generating', id: library.activeMusicJob }, id => `${base}/music/${id}/job`)
      .then(result => applyGeneratedSong(result.song))
      .catch(error => { musicStatus.textContent = error.message })
      .finally(() => { submit.disabled = false })
  }
  el('saved-music').addEventListener('change', syncAudio)
  el('use-music').addEventListener('click', async () => {
    try {
      await useSong(library.songs.find(item => item.id === selections.music))
    } catch (error) {
      status.textContent = error.message
    }
  })
  el('draft-song').addEventListener('change', async event => {
    const selected = event.target.value
    if (!selected) return
    try {
      await useSong(library.songs.find(item => item.id === selected))
    } catch (error) {
      status.textContent = error.message
    }
  })

  formAction(el('motion-generate'), async ({ prompt, style, bpm }, id) => {
    const motion = await post('/motion', { id, prompt, style, bpm: Number(bpm) })
    selections.motion = motion.id
    await refresh()
    status.textContent = `${motionLabels[motion.style]} · ${motion.bpm} BPM 안무를 저장했습니다.`
  })

  el('saved-motion').addEventListener('change', event => { selections.motion = event.target.value })
  el('play-motion').addEventListener('click', () => {
    const motion = library.motions.find(item => item.id === selections.motion)
    motionPreview?.cancel()
    motionPreview = animatePortrait(el('motion-demo-avatar'), motion, false)
    if (!motionPreview) status.textContent = '기기의 동작 줄이기 설정으로 정지 이미지가 표시됩니다.'
  })
  el('use-motion').addEventListener('click', () => {
    const motion = library.motions.find(item => item.id === selections.motion)
    if (!motion) return
    selectAsset('motion', motion)
    status.textContent = '안무를 공연에 연결했습니다.'
  })

  drawBatch()
  drawLibrary()
  stages = await mountStages({ request, selectAsset, updateTokens, status, getGoogleKey: () => googleKey, waitForGeneration }).catch(error => {
    status.textContent = error.message
  })
  stages?.syncKey()
  return { refreshStages: stages?.refresh, clearStage: stages?.clear }
}

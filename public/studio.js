import { createPerformancePlayer } from './performance-player.js'
import { mountCreative } from './creative.js'
import { accountHref, accountRequest } from './identity.js'

const root = '/api/v1/studio'
const roomId = /^\/arena\/([0-9a-f-]{36})$/.exec(location.pathname)?.[1]
const storageKey = 'alter-stage-studio-session-v1'
const errorText = {
  ACCOUNT_REQUIRED: '로그인한 계정이 필요합니다.',
  CREATIVE_CANDIDATE_ALREADY_SAVED: '이 시안 묶음에서는 이미 아바타를 한 개 저장했습니다.',
  STUDIO_PERFORMANCE_REMOVED: '내 공연에서 삭제된 항목입니다.',
  STUDIO_PERFORMANCE_NOT_FOUND: '공연을 찾을 수 없습니다. 내 공연 목록을 새로고침해 주세요.',
  STUDIO_ALREADY_MATCHED: '이미 경기 편성이 완료되었습니다. 경연 보기에서 확인할 수 있습니다.',
  STUDIO_PRACTICE_UNAVAILABLE: '가상 상대를 준비 중입니다. 잠시 뒤 다시 시도해 주세요.',
  STAGE_LICENSE_REQUIRED: '이 무대의 이용권이 만료됐거나 사용 횟수를 모두 사용했습니다.',
  STAGE_IMAGE_TOO_LARGE: '무대 배경은 3MB까지 등록할 수 있습니다.',
  STAGE_IMAGE_FORMAT: 'JPG, PNG, WebP 배경을 선택해 주세요.',
  STAGE_LISTING_LIMIT: '무대는 계정당 10개까지 등록할 수 있습니다.',
  CREATIVE_NO_TOKENS: '기본 토큰이 부족합니다.',
  CREATIVE_LIMIT: '저장할 수 있는 시안 한도에 도달했습니다.',
  CREATIVE_ASSET_NOT_FOUND: '내 보관함에서 해당 항목을 찾을 수 없습니다.',
  CREATIVE_GENERATOR_BUSY: '생성 엔진이 다른 작업을 처리하고 있습니다. 잠시 뒤 다시 시도해 주세요.',
  CREATIVE_GENERATION_FAILED: '생성 작업을 마치지 못했습니다. 다시 시도해 주세요.',
  CREATIVE_MODEL_MISSING: '이 서버에 무료 생성 모델이 아직 설치되지 않았습니다.',
  CREATIVE_GENERATED_STYLE_FIXED: 'AI가 생성한 이미지는 저장한 헤어와 의상으로 재사용합니다.',
  CREATIVE_GOOGLE_KEY_FORMAT: 'Google AI Studio에서 발급받은 API 키를 확인해 주세요.',
  CREATIVE_GOOGLE_KEY_REQUIRED: '생성하려면 Google API 키를 적용해 주세요.',
  CREATIVE_MUSIC_GENRE_REQUIRES_GOOGLE: '이 장르를 생성하려면 Google API 키를 적용해 주세요.',
  STAGE_GENERATION_LIMIT: '생성한 무대는 계정당 30개까지 보관할 수 있습니다.',
  CREATIVE_GOOGLE_KEY_REJECTED: 'Google이 API 키를 거부했습니다. Google AI Studio에서 유효한 키를 확인해 스튜디오에 다시 적용해 주세요.',
  CREATIVE_GOOGLE_ACCESS: 'Google에서 요청을 거부했습니다. API 키와 모델 사용 권한, 결제 설정을 확인해 주세요.',
  CREATIVE_GOOGLE_QUOTA: 'Google이 사용 한도 초과로 요청을 거부했습니다. AI Studio에서 이 키가 속한 프로젝트의 모델별 한도를 확인해 주세요.',
  CREATIVE_GOOGLE_QUOTA_ZERO: 'Google이 이 모델의 프로젝트 할당량을 0으로 보고했습니다. AI Studio에서 이 키가 속한 프로젝트의 결제와 모델별 한도를 확인해 주세요.',
  CREATIVE_GOOGLE_RATE_LIMIT: 'Google의 호출 한도에 도달했습니다. 잠시 뒤 한 번만 다시 시도해 주세요. 계속되면 AI Studio에서 모델별 한도를 확인해 주세요.',
  CREATIVE_GOOGLE_REQUEST: 'Google이 요청을 처리하지 못했습니다. API 키, 모델 사용 권한과 프롬프트를 확인해 주세요.',
  CREATIVE_GOOGLE_OUTPUT: 'Google 응답에 사용할 수 있는 이미지나 음원이 없었습니다. 프롬프트를 바꿔 다시 시도해 주세요.',
  CREATIVE_GOOGLE_UNAVAILABLE: 'Google 생성 API에 연결하지 못했습니다. 잠시 뒤 시도해 주세요.',
  ACCOUNT_EMAIL_UNVERIFIED: '이메일 인증을 완료한 계정만 출전하고 투표할 수 있습니다.',
  STUDIO_REQUEST_REQUIRED: '스튜디오 페이지에서 다시 시도해 주세요.',
  STUDIO_MEDIA_REQUIRED: '이미지와 음원을 모두 선택해 주세요.',
  STUDIO_IMAGE_FORMAT: 'JPG, PNG, WebP 이미지 한 장을 선택해 주세요.',
  STUDIO_IMAGE_DIMENSIONS: '가로와 세로가 각각 96픽셀 이상인 이미지를 선택해 주세요.',
  STUDIO_AUDIO_FORMAT: '재생 가능한 MP3, WAV, M4A, FLAC, OGG 또는 WebM 음원을 선택해 주세요.',
  STUDIO_AUDIO_DURATION: '음원 길이는 5초 이상 60초 이하여야 합니다.',
  STUDIO_AUDIO_SILENT: '음량 신호가 부족합니다. 소리가 들리는 음원을 등록해 주세요.',
  STUDIO_AUDIO_NO_MELODY: '분석 가능한 우세 멜로디가 부족합니다. 멜로디가 더 뚜렷한 음원을 선택해 주세요.',
  STUDIO_ANALYSIS_UNAVAILABLE: '현재 AI 분석을 완료할 수 없습니다. 잠시 뒤 다시 시도해 주세요.',
  STUDIO_FILE_TOO_LARGE: '이미지는 3MB, 음원은 12MB까지 등록할 수 있습니다.',
  STUDIO_WORKER_BUSY: '다른 공연을 분석 중입니다. 잠시 뒤 다시 시도해 주세요.',
  STUDIO_UPLOAD_LIMIT: '이 스튜디오에서 등록할 수 있는 공연은 최대 10개입니다.',
  STUDIO_ALREADY_WAITING: '다른 공연이 대기 중입니다. 그 공연의 대기 신청을 취소한 뒤 다시 신청해 주세요.',
  STUDIO_STAGE_CLOSED: '이미 닫혔거나 편성된 무대입니다. 다른 무대를 선택해 주세요.',
  STUDIO_CONTEST_NOT_FOUND: '경연을 찾을 수 없습니다.',
  BALLOT_ALREADY_CAST: '이미 이 경연에 투표했습니다.',
  VOTING_NOT_OPEN: '투표 가능 시간이 아닙니다.',
  PARTICIPANT_CANNOT_VOTE: '이 경연에 출전한 아티스트는 투표할 수 없습니다.',
  INVALID_INPUT: '공연 이름, 파일과 공개 권한 확인란을 확인해 주세요.',
}
let account
let verificationRequired = true
let legacy
try { legacy = JSON.parse(localStorage.getItem(storageKey)) } catch { legacy = null }

function node(tag, label, className) {
  const element = document.createElement(tag)
  if (label !== undefined) element.textContent = label
  if (className) element.className = className
  return element
}

function button(label, handler, style = 'outline') {
  const element = node('button', label, `button ${style}`)
  element.type = 'button'
  element.addEventListener('click', handler)
  return element
}

function link(label, href, className = 'button outline') {
  const element = node('a', label, className)
  element.href = href
  return element
}

async function request(path, { method = 'GET', body, media = false, googleKey, signal } = {}) {
  const headers = {}
  if (method === 'POST' || method === 'DELETE') headers['x-alter-stage-account'] = '1'
  if (googleKey) headers['x-alter-stage-google-key'] = googleKey
  if (body && !(body instanceof FormData)) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(body)
  }
  let response
  try {
    response = await fetch(path, { method, headers, body, signal, redirect: googleKey ? 'error' : 'follow' })
  } catch (error) {
    if (signal?.aborted) throw new Error('서버 응답이 지연되고 있습니다. 다시 시도해 주세요.')
    throw error
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}))
    throw new Error(errorText[data.code] ?? '요청을 처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요.')
  }
  if (media) return response.blob()
  const data = await response.json()
  if (data?.state === 'failed' && data.code) throw new Error(errorText[data.code] ?? errorText.CREATIVE_GENERATION_FAILED)
  return data
}

const mediaUrl = (id, kind) => `${root}/performances/${encodeURIComponent(id)}/${kind}`
const arenaUrl = id => `/arena/${encodeURIComponent(id)}`
const resultUrl = id => `/matches/${encodeURIComponent(id)}`

function row(title, description) {
  const item = node('div', undefined, 'entry-row')
  const copy = node('div', undefined, 'entry-copy')
  copy.append(node('strong', title), node('span', description, 'muted'))
  const actions = node('div', undefined, 'entry-actions')
  item.append(copy, actions)
  return { item, actions }
}

async function showStudio(practiceEnabled) {
  document.querySelector('#studio-page').hidden = false
  document.getElementById(location.hash.slice(1))?.scrollIntoView()
  const form = document.querySelector('#performance-form')
  const image = document.querySelector('#draft-image')
  const audio = document.querySelector('#draft-audio')
  const placeholder = document.querySelector('#preview-placeholder')
  const previewTitle = document.querySelector('#draft-title')
  const previewArtist = document.querySelector('#draft-artist')
  const uploadStatus = document.querySelector('#upload-status')
  const performanceStatus = document.querySelector('#performances-status')
  const performanceList = document.querySelector('#performance-list')
  const contestList = document.querySelector('#contest-list')
  const accountNotice = document.querySelector('#studio-account-notice')
  if (!account) {
    document.querySelector('#studio-workbench').hidden = true
    accountNotice.hidden = false
    accountNotice.append(
      node('span', '공연 등록과 출전 기록을 보려면 로그인해 주세요.'),
      link('로그인', accountHref('/studio')),
      link('회원가입', accountHref('/studio', 'register')),
    )
  } else if (legacy?.token) {
    accountNotice.hidden = false
    const notice = node('span', '이 브라우저의 기존 공연을 현재 계정으로 옮길 수 있습니다.')
    const importButton = button('이전 공연 가져오기', async () => {
      importButton.disabled = true
      try {
        const { moved } = await accountRequest('import-studio', { token: legacy.token })
        legacy = null
        try { localStorage.removeItem(storageKey) } catch {}
        accountNotice.replaceChildren(node('p', `기존 공연 ${moved}건을 이 계정으로 옮겼습니다.`, 'muted'))
        await loadPerformances()
      } catch (error) {
        performanceStatus.textContent = error.message
        importButton.disabled = false
      }
    })
    accountNotice.append(notice, importButton)
  }
  if (account && verificationRequired && !account.emailVerified) {
    accountNotice.hidden = false
    accountNotice.append(node('p', '출전하고 투표하려면 가입한 이메일 주소를 인증해 주세요.', 'muted'),
      link('이메일 인증 확인', accountHref('/studio')))
  }
  let requestId = crypto.randomUUID()
  let previewImageUrl, previewAudioUrl
  let previewRevision = 0
  const applied = {}
  let loadedPhoto, loadedAudio
  let savedPreviewId
  let creativeControls
  let audioSource = 'generated'
  const draftStage = document.querySelector('#draft-stage')
  const play = document.querySelector('#draft-play-performance')
  const ready = document.querySelector('#draft-performance-ready')
  const draftPlayer = createPerformancePlayer({
    stage: draftStage, portrait: image, audio,
    modelStatus: document.querySelector('#draft-model-status'),
    onPlayback(playing) {
      play.textContent = playing ? '공연 일시정지' : audio.currentTime && !audio.ended ? '공연 이어 보기' : '완성 공연 재생'
    },
  })
  play.addEventListener('click', async () => {
    if (!audio.paused) {
      audio.pause()
      return
    }
    try {
      if (audio.ended) audio.currentTime = 0
      await audio.play()
    } catch {
      ready.textContent = '음원을 재생할 수 없습니다. 음원 파일을 확인해 주세요.'
    }
  })
  const draftSong = document.querySelector('#draft-song')
  let draftTracks = []
  let previousPerformances, previousContests
  let performanceRows = []
  let listRevision = 0
  let uploading = false

  function setPreview(photo, recording, title, artist, motion, backdrop, camera) {
    if (loadedPhoto !== photo) {
      if (previewImageUrl) URL.revokeObjectURL(previewImageUrl)
      previewImageUrl = photo ? URL.createObjectURL(photo) : undefined
      loadedPhoto = photo
    }
    draftPlayer.setPortrait(previewImageUrl, camera?.framing)
    if (loadedAudio !== recording) {
      if (previewAudioUrl) URL.revokeObjectURL(previewAudioUrl)
      previewAudioUrl = recording ? URL.createObjectURL(recording) : undefined
      loadedAudio = recording
      if (previewAudioUrl) audio.src = previewAudioUrl
      else audio.removeAttribute('src')
      audio.load()
    }
    placeholder.hidden = Boolean(photo)
    audio.hidden = !recording
    play.disabled = !photo || !recording
    draftPlayer.setStage(backdrop)
    draftPlayer.setMotion(motion)
    draftPlayer.setCamera({ seed: 'studio-preview', motion: motion?.style, bpm: motion?.bpm, ...camera })
    ready.textContent = play.disabled ? '아바타와 음원을 연결해 주세요.'
      : [backdrop?.title ?? '기본 무대', '아바타', '음원', motion ? '안무' : null].filter(Boolean).join(' · ')
    previewTitle.textContent = title.trim() || '공연 제목'
    previewArtist.textContent = artist.trim() || '아티스트 이름'
  }

  function showInputs() {
    savedPreviewId = undefined
    setPreview(
      applied.avatar?.blob ?? form.elements.image.files[0],
      audioSource === 'generated' ? applied.song?.blob : form.elements.audio.files[0],
      form.elements.title.value, form.elements.artist.value, applied.motion?.asset, applied.stage?.asset,
      { genre: applied.song?.asset.genre, bpm: applied.song?.asset.bpm ?? applied.motion?.asset.bpm,
        outfit: applied.avatar?.asset.outfit, framing: applied.avatar?.asset.framing },
    )
  }

  function drawSelections() {
    const note = document.querySelector('#performance-selections')
    const avatar = applied.avatar?.asset
    const song = audioSource === 'generated' ? applied.song?.asset : undefined
    const stage = applied.stage?.asset
    const labels = [applied.motion ? applied.motion.asset.title ?? '선택한 안무' : null].filter(Boolean)
    note.textContent = `공연에 연결됨 · ${labels.join(' · ')}`
    note.hidden = labels.length === 0
    const avatarStatus = document.querySelector('#draft-avatar-status')
    avatarStatus.hidden = !avatar
    avatarStatus.textContent = avatar ? `${avatar.name} · 보관함 아바타 적용됨` : ''
    document.querySelector('#change-draft-avatar').hidden = !avatar
    document.querySelector('#draft-avatar-upload').hidden = Boolean(avatar)
    form.elements.image.disabled = Boolean(avatar)
    form.elements.image.required = !avatar
    document.querySelector('#draft-generated-audio').hidden = audioSource !== 'generated'
    document.querySelector('#draft-audio-upload').hidden = audioSource !== 'upload'
    form.elements.audio.disabled = audioSource !== 'upload'
    form.elements.audio.required = audioSource === 'upload'
    document.querySelector('#draft-song-status').textContent = song
      ? `「${song.title}」 · 생성 음원 적용됨` : '음원을 생성하면 이 공연에 자동으로 연결됩니다.'
    draftSong.value = song?.id ?? ''
    draftSong.hidden = draftTracks.length === 0
    document.querySelector('label[for="draft-song"]').hidden = draftTracks.length === 0
    for (const option of document.querySelectorAll('[data-audio-source]')) {
      option.setAttribute('aria-pressed', String(option.dataset.audioSource === audioSource))
    }
    document.querySelector('#draft-stage-status').textContent = stage?.title ?? '기본 무대'
  }

  function selectAsset(kind, asset, blob) {
    if (asset) applied[kind] = { asset, blob }
    else delete applied[kind]
    if (kind === 'avatar' && asset) {
      form.elements.image.value = ''
      if (!form.elements.artist.value.trim()) form.elements.artist.value = asset.name
    }
    if (kind === 'song') {
      audioSource = 'generated'
      form.elements.audio.value = ''
      if (!form.elements.title.value.trim()) form.elements.title.value = asset.title
    }
    requestId = crypto.randomUUID()
    previewRevision++
    drawSelections()
    showInputs()
  }

  function setTrackOptions(songs) {
    draftTracks = songs
    draftSong.replaceChildren(new Option('생성한 음원 선택', ''), ...songs.map(song => new Option(song.title, song.id)))
    drawSelections()
  }

  for (const option of document.querySelectorAll('[data-audio-source]')) {
    option.addEventListener('click', () => {
      audioSource = option.dataset.audioSource
      requestId = crypto.randomUUID()
      previewRevision++
      drawSelections()
      showInputs()
    })
  }
  document.querySelector('#change-draft-avatar').addEventListener('click', () => selectAsset('avatar', null))
  drawSelections()

  for (const key of ['image', 'audio']) {
    form.elements[key].addEventListener('change', () => {
      if (form.elements[key].files.length) delete applied[key === 'image' ? 'avatar' : 'song']
      drawSelections()
      requestId = crypto.randomUUID()
      previewRevision++
      showInputs()
    })
  }
  for (const key of ['title', 'artist']) {
    form.elements[key].addEventListener('input', () => {
      const target = key === 'title' ? previewTitle : previewArtist
      target.textContent = form.elements[key].value.trim() || (key === 'title' ? '공연 제목' : '아티스트 이름')
      previewRevision++
      requestId = crypto.randomUUID()
    })
  }

  async function preview(performance, control) {
    const revision = ++previewRevision
    control.disabled = true
    try {
      const [photo, recording] = await Promise.all([
        request(mediaUrl(performance.id, 'image'), { media: true }),
        request(mediaUrl(performance.id, 'audio'), { media: true }),
      ])
      if (revision === previewRevision) {
        setPreview(photo, recording, performance.title, performance.artist, performance.motion, performance.stage, {
          seed: performance.id, durationMs: performance.durationMs, genre: performance.musicGenre,
          bpm: performance.musicBpm ?? performance.motion?.bpm, outfit: performance.avatar?.outfit, chorusAtMs: performance.chorusAtMs,
          framing: performance.avatar?.framing,
        })
        savedPreviewId = performance.id
      }
    } catch (error) {
      performanceStatus.textContent = error.message
    } finally {
      control.disabled = false
    }
  }

  function applyPerformanceChange(performanceId, updated) {
    // A poll that started before the mutation must never restore the old row.
    listRevision++
    const rows = updated ? performanceRows.map(item => item.id === performanceId ? { ...item, ...updated } : item)
      : performanceRows.filter(item => item.id !== performanceId)
    renderPerformances(rows)
  }

  async function runPerformanceAction(performance, control, pending, action) {
    if (control.disabled) return
    const label = control.textContent
    control.textContent = pending
    control.disabled = true
    performanceStatus.textContent = pending
    try {
      await action()
    } catch (error) {
      performanceStatus.textContent = error.message
      void loadPerformances()
    } finally {
      control.textContent = label
      control.disabled = false
    }
  }

  function enter(performance, control) {
    return runPerformanceAction(performance, control, '무대 여는 중…', async () => {
      const entry = await request(`${root}/performances/${performance.id}/open`, { method: 'POST' })
      applyPerformanceChange(performance.id, entry)
      performanceStatus.textContent = entry.matchId ? '경기가 편성됐습니다. 경연 보기에서 확인하세요.'
        : `${performance.stage?.title ?? '기본 무대'}를 열었습니다. 다른 아티스트가 대기실에서 참가하면 경기가 시작됩니다.`
      await Promise.all([loadPerformances(), loadContests()])
    })
  }

  async function withdraw(performance, control) {
    return runPerformanceAction(performance, control, '대기 취소 중…', async () => {
      const entry = await request(`${root}/performances/${performance.id}/withdraw`, { method: 'POST' })
      applyPerformanceChange(performance.id, entry)
      performanceStatus.textContent = '대기 신청을 취소했습니다. 공연은 내 공연에 남아 있습니다.'
      await loadPerformances()
    })
  }

  function practice(performance, control) {
    return runPerformanceAction(performance, control, '가상 상대 준비 중…', async () => {
      const trial = await request(`${root}/performances/${performance.id}/practice`, { method: 'POST' })
      applyPerformanceChange(performance.id, { practiceId: trial.matchId })
      location.assign(arenaUrl(trial.matchId))
    })
  }

  const deleteDialog = document.querySelector('#remove-performance')
  function confirmRemoval(performance) {
    if (deleteDialog.open) return Promise.resolve(false)
    deleteDialog.returnValue = 'cancel'
    document.querySelector('#remove-performance-copy').textContent = performance.matchId
      ? `「${performance.title}」을 내 공연에서 삭제합니다. 이미 편성된 경기와 공개 기록은 유지됩니다.`
      : `「${performance.title}」의 등록 파일을 삭제합니다. 대기 중인 출전 신청도 함께 취소됩니다.`
    return new Promise(resolve => {
      deleteDialog.addEventListener('close', () => resolve(deleteDialog.returnValue === 'remove'), { once: true })
      deleteDialog.showModal()
    })
  }

  async function removePerformance(performance, control) {
    if (!await confirmRemoval(performance)) return
    await runPerformanceAction(performance, control, '공연 삭제 중…', async () => {
      const deleted = await request(`${root}/performances/${performance.id}/remove`, { method: 'POST' })
      applyPerformanceChange(performance.id, null)
      performanceStatus.textContent = deleted.retained ? '내 공연에서 삭제했습니다. 경기 기록은 유지됩니다.'
        : '공연 파일과 대기 신청을 삭제했습니다.'
      if (savedPreviewId === performance.id) showInputs()
      await loadPerformances()
    })
  }

  function renderPerformances(performances) {
    const next = JSON.stringify(performances)
    if (next === previousPerformances) return
    previousPerformances = next
    performanceRows = performances
    if (!performances.length) {
      performanceList.replaceChildren(node('p', account ? '등록한 공연이 여기에 표시됩니다.' : '로그인하면 내 아바타, 공연과 출전 기록을 볼 수 있습니다.', 'muted'))
      return
    }
    performanceList.replaceChildren(...performances.map(performance => {
      const result = { WIN: '승리', LOSS: '패배', TIE: '무승부' }[performance.outcome]
      const status = result ? `${result} · ${performance.scoreBps / 100}점`
        : { READY: '출전 가능', WAITING: '무대 열림 · 상대 대기 중', MATCHED: '경기 편성 완료' }[performance.status]
      const { item, actions } = row(performance.title, `${performance.artist} · ${Math.round(performance.durationMs / 1000)}초 · ${status}`)
      const thumb = node('img', undefined, 'creator-thumbnail')
      thumb.src = mediaUrl(performance.id, 'image')
      thumb.alt = `${performance.artist} 아바타`
      thumb.loading = 'lazy'
      item.firstElementChild.prepend(thumb)
      actions.append(button('미리보기', event => void preview(performance, event.currentTarget)))
      const destroy = button('삭제', event => void removePerformance(performance, event.currentTarget), 'stage-danger')
      destroy.setAttribute('aria-label', `${performance.title} 삭제`)
      actions.append(destroy)
      if (performance.outcome) actions.append(link('출전 결과 보기', resultUrl(performance.matchId), 'button primary'))
      else if (performance.matchId) actions.append(link('경연 보기', arenaUrl(performance.matchId), 'button primary'))
      else if (performance.status === 'WAITING') {
        actions.append(button('대기 신청 취소', event => void withdraw(performance, event.currentTarget)))
      } else if (performance.status === 'READY') {
        if (!verificationRequired || account.emailVerified) actions.append(button('내 무대 열기', event => void enter(performance, event.currentTarget), 'primary'))
        else actions.append(link('이메일 인증 후 출전', accountHref('/studio')))
      }
      if (performance.practiceId) actions.append(link('내 가상 경연 보기', arenaUrl(performance.practiceId)))
      else if (practiceEnabled && !performance.matchId) {
        actions.append(button('가상 상대와 시연', event => void practice(performance, event.currentTarget)))
      }
      return item
    }))
  }

  async function loadPerformances() {
    const revision = ++listRevision
    try {
      const performances = account ? await request(`${root}/performances`) : []
      if (revision === listRevision) renderPerformances(performances)
    } catch (error) {
      if (revision === listRevision) performanceStatus.textContent = error.message
    }
  }

  async function loadContests() {
    try {
      const contests = await request(`${root}/contests`)
      const states = { PERFORMING: '관람 중', VOTING: '관객 투표 중', TALLYING: '집계 중', FINAL: '결과 발표' }
      const next = JSON.stringify(contests.map(({ match }) => [match.id, match.state]))
      if (next === previousContests) return
      previousContests = next
      if (!contests.length) {
        contestList.replaceChildren(node('p', '두 출전 신청이 모이면 첫 경연이 열립니다.', 'muted'))
        return
      }
      contestList.replaceChildren(...contests.map(({ match, performances, simulation }) => {
        const contestants = performances.map(performance => performance.artist).join(' vs ')
        const { item, actions } = row(contestants, (simulation ? '가상 경연 시연 · ' : '') + (states[match.state] ?? '경기 준비 중'))
        actions.append(link('관람 및 투표', arenaUrl(match.id)))
        if (match.result) actions.append(link('결과 보기', resultUrl(match.id)))
        return item
      }))
    } catch (error) {
      contestList.textContent = error.message
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault()
    if (uploading) return
    const submit = form.querySelector('[type=submit]')
    const body = new FormData(form)
    if ((body.get('image')?.size ?? 0) > 3 * 1024 * 1024 || (body.get('audio')?.size ?? 0) > 12 * 1024 * 1024) {
      uploadStatus.textContent = errorText.STUDIO_FILE_TOO_LARGE
      return
    }
    if (audioSource === 'generated' && !applied.song) {
      uploadStatus.textContent = '음원을 생성하거나 보관함에서 고르세요. 내 음원은 직접 업로드에서 선택할 수 있습니다.'
      return
    }
    body.set('id', requestId)
    const stage = applied.stage?.asset
    const avatar = applied.avatar?.asset
    body.set('creative', JSON.stringify({
      avatar: avatar ? { id: avatar.id, hair: avatar.hair, outfit: avatar.outfit } : undefined,
      songId: audioSource === 'generated' ? applied.song?.asset.id : undefined,
      motionId: applied.motion?.asset.id,
      stage: stage && ['listing', 'generated'].includes(stage.source) ? { source: stage.source, id: stage.id }
        : stage ? { source: stage.source, id: stage.id, lighting: stage.lighting } : undefined,
    }))
    uploading = true
    submit.disabled = true
    uploadStatus.textContent = '파일을 검사하고 AI가 음원을 분석하고 있습니다…'
    try {
      await request(`${root}/performances`, { method: 'POST', body })
      uploadStatus.textContent = '공연 등록과 AI 분석을 마쳤습니다. 내 공연에서 출전할 수 있습니다.'
      if (body.get('id') === requestId) {
        form.reset()
        for (const kind of Object.keys(applied)) delete applied[kind]
        audioSource = 'generated'
        creativeControls?.clearStage?.()
        drawSelections()
        requestId = crypto.randomUUID()
      }
      await loadPerformances()
      if (stage?.source === 'listing') void creativeControls?.refreshStages?.().catch(() => {})
    } catch (error) {
      uploadStatus.textContent = error.message
    } finally {
      uploading = false
      submit.disabled = false
    }
  })

  document.querySelector('#reload-performances').addEventListener('click', loadPerformances)
  document.querySelector('#reload-contests').addEventListener('click', loadContests)
  await Promise.all([loadPerformances(), loadContests()])
  if (account) {
    void mountCreative({ request, selectAsset, setTrackOptions, getDraftMedia: () => ({
      photo: applied.avatar?.blob ?? form.elements.image.files[0],
      song: audioSource === 'generated' ? applied.song?.asset : undefined,
      recording: audioSource === 'generated' ? undefined : form.elements.audio.files[0],
      stage: applied.stage?.asset,
    }) }).then(controls => {
      creativeControls = controls
    }).catch(error => {
      document.querySelector('#creative-status').textContent = error.message
    })
  }
  setInterval(() => {
    if (document.visibilityState === 'visible') void Promise.all([loadPerformances(), loadContests()])
  }, 7000)
}

function bindSampleStages(enabled) {
  const dialog = document.querySelector('#sample-stage-dialog')
  const form = document.querySelector('#sample-stage-form')
  const select = document.querySelector('#sample-performance')
  const status = document.querySelector('#sample-stage-status')
  const next = document.querySelector('#sample-stage-next')
  const submit = form.querySelector('button')
  const close = dialog.querySelector('form[method=dialog] button')
  let stageId
  let revision = 0

  for (const control of document.querySelectorAll('[data-sample-stage]')) {
    control.addEventListener('click', async () => {
      const current = ++revision
      stageId = control.dataset.sampleStage
      document.querySelector('#sample-stage-title').textContent = control.getAttribute('aria-label')
      status.textContent = ''
      form.hidden = true
      next.replaceChildren()
      dialog.showModal()
      if (!enabled) {
        status.textContent = errorText.STUDIO_PRACTICE_UNAVAILABLE
        return
      }
      if (!account) {
        status.textContent = '로그인한 뒤 내 공연을 골라 참가할 수 있습니다.'
        next.append(link('로그인', accountHref('/stage-lobby'), 'button primary'))
        return
      }
      status.textContent = '내 공연을 불러오는 중…'
      try {
        const performances = await request(`${root}/performances`)
        if (current !== revision || !dialog.open) return
        if (!performances.length) {
          status.textContent = '샘플 무대에 가져갈 공연을 먼저 등록하세요.'
          next.append(link('공연 만들기', '/studio#performance-form', 'button primary'))
          return
        }
        select.replaceChildren(new Option('공연 선택', ''), ...performances.map(performance =>
          new Option(`${performance.artist} · ${performance.title}`, performance.id)))
        if (performances.length === 1) select.value = performances[0].id
        status.textContent = '공연이 끝나면 가상 관객이 투표합니다. AI 심사와 가상 관객 투표를 각각 50%씩 반영합니다.'
        form.hidden = false
        select.focus()
      } catch (error) {
        if (current === revision && dialog.open) status.textContent = error.message
      }
    })
  }

  dialog.addEventListener('cancel', event => {
    if (submit.disabled) event.preventDefault()
  })
  form.addEventListener('submit', async event => {
    event.preventDefault()
    if (submit.disabled || !select.value) return
    submit.disabled = close.disabled = true
    status.textContent = '가상 상대와 경연을 준비하는 중…'
    try {
      const result = await request(`${root}/performances/${select.value}/sample-practice`, { method: 'POST', body: { stageId } })
      dialog.close()
      location.assign(arenaUrl(result.matchId))
    } catch (error) {
      status.textContent = error.message
    } finally {
      submit.disabled = close.disabled = false
    }
  })
}

async function showStageLobby(showcaseId, practiceEnabled) {
  document.title = '경연 대기실 · ALTER STAGE'
  document.querySelector('#stage-lobby-page').hidden = false
  const list = document.querySelector('#open-stage-list')
  const status = document.querySelector('#stage-lobby-status')
  const refreshStatus = document.querySelector('#stage-lobby-refresh-status')
  const refreshButton = document.querySelector('#reload-stages')
  const picker = document.querySelector('#guest-picker')
  const select = document.querySelector('#guest-performance')
  const back = '/stage-lobby'
  bindSampleStages(practiceEnabled)
  if (location.hash === '#stage-samples-title') document.querySelector('#stage-samples-title').scrollIntoView()
  if (showcaseId) document.querySelector('#stage-lobby-links').append(link('공유 무대 시연 보기', arenaUrl(showcaseId)))
  if (!account) {
    refreshButton.hidden = true
    const actions = node('div', undefined, 'actions')
    actions.append(link('회원가입', accountHref(back, 'register'), 'button primary'), link('로그인', accountHref(back)))
    list.append(node('p', '로그인하면 다른 아티스트가 열어 둔 무대에 참가할 수 있습니다.', 'muted'), actions)
    return
  }

  let joining = false
  let refreshing = false
  let revision = 0
  let previousChoices
  let previousRooms
  const canEnter = !verificationRequired || account.emailVerified
  if (!canEnter) status.append(link('이메일 인증 후 참가', accountHref(back)))

  async function join(hostId, control) {
    if (joining) return
    if (!select.value) {
      status.textContent = '가져갈 내 공연을 먼저 선택하세요.'
      select.focus()
      return
    }
    joining = true
    revision++
    control.disabled = true
    status.textContent = '경기 편성 중…'
    try {
      const result = await request(`${root}/performances/${select.value}/join`, { method: 'POST', body: { hostId } })
      location.assign(arenaUrl(result.matchId))
    } catch (error) {
      status.textContent = error.message
      joining = false
      control.disabled = false
      await refresh()
    }
  }

  async function refresh() {
    if (refreshing || joining) return
    refreshing = true
    const readRevision = revision
    refreshButton.disabled = true
    try {
      const [rooms, performances] = await Promise.all([request(`${root}/open-stages`), request(`${root}/performances`)])
      if (readRevision !== revision) return
      refreshStatus.hidden = true
      const pending = performances.some(performance => performance.status === 'WAITING')
      const ready = performances.filter(performance => performance.status === 'READY')
      const choices = ready.map(performance => [performance.id, `${performance.artist} · ${performance.title}`])
      const nextChoices = JSON.stringify(choices)
      if (nextChoices !== previousChoices) {
        previousChoices = nextChoices
        const selected = select.value
        select.replaceChildren(new Option('공연 선택', ''), ...choices.map(([id, label]) => new Option(label, id)))
        select.value = ready.some(performance => performance.id === selected) ? selected : ready.length === 1 ? ready[0].id : ''
      }
      picker.hidden = !canEnter || pending || !ready.length || !rooms.length
      const visibleRooms = rooms.map(room => [room.id, room.stage?.title ?? '기본 무대', `${room.artist} · ${room.title}`])
      const nextRooms = JSON.stringify([visibleRooms, pending, Boolean(ready.length)])
      if (nextRooms === previousRooms) return
      previousRooms = nextRooms
      if (!rooms.length) list.replaceChildren(node('p', '다른 아티스트가 연 무대가 아직 없습니다.', 'muted'))
      else list.replaceChildren(...visibleRooms.map(([roomId, title, description]) => {
        const { item, actions } = row(title, description)
        if (canEnter && !pending && ready.length) actions.append(button('이 무대에 참가', event => void join(roomId, event.currentTarget), 'primary'))
        return item
      }))
      if (canEnter && rooms.length && (pending || !ready.length)) {
        list.append(link(pending ? '내 공연에서 대기 신청 관리' : '참가할 내 공연 만들기', '/studio#my-performances'))
      }
    } catch (error) {
      if (readRevision !== revision) return
      refreshStatus.textContent = `무대 목록을 갱신하지 못했습니다. ${error.message}`
      refreshStatus.hidden = false
    } finally {
      refreshing = false
      refreshButton.disabled = false
    }
  }

  refreshButton.addEventListener('click', refresh)
  await refresh()
  setInterval(() => {
    if (document.visibilityState === 'visible') void refresh()
  }, 5000)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void refresh()
  })
}

async function showArena() {
  const arena = document.querySelector('#arena-page')
  const title = document.querySelector('#room-title')
  const status = document.querySelector('#room-status')
  const cards = document.querySelector('#room-performances')
  const voteArea = document.querySelector('#room-vote')
  const feedback = document.querySelector('#vote-status')
  const matchPath = `/api/v1/matches/${roomId}`
  let payload
  let loaded = false
  let owner = false
  let receipt = null
  let ballotLoaded = false
  let inFlight = false
  let voting = false
  let priorKey = ''
  const tracks = []
  const playAll = document.querySelector('#arena-play-all')
  const playbackStatus = document.querySelector('#arena-playback-status')
  let queueIndex = null

  function stopQueue(label = '') {
    queueIndex = null
    cards.classList.remove('is-broadcasting')
    playAll.textContent = '두 공연 연속 재생'
    if (label) playbackStatus.textContent = label
  }

  async function startTrack(index) {
    const track = tracks[index]
    if (!track) {
      stopQueue('두 공연이 끝났습니다.')
      return
    }
    queueIndex = index
    for (const item of tracks) item.article.classList.toggle('broadcast-current', item === track)
    cards.classList.add('is-broadcasting')
    playAll.textContent = '연속 재생 중단'
    track.audio.currentTime = 0
    try {
      await track.audio.play()
    } catch {
      if (queueIndex === index) stopQueue(`${track.artist}의 재생 버튼을 눌러 이어서 감상하세요.`)
    }
  }

  playAll.addEventListener('click', () => {
    if (queueIndex !== null) {
      stopQueue('연속 재생을 중단했습니다.')
      for (const track of tracks) track.audio.pause()
    } else {
      void startTrack(0)
    }
  })

  function renderCards() {
    if (payload.practice) {
      document.querySelector('#room-type').textContent = payload.sampleStage ? '샘플 무대 · 가상 상대' : '내 가상 매칭 · 개인 시연'
      document.querySelector('#vote-title').textContent = payload.simulatedAudience ? '가상 관객 투표' : 'AI 심사'
      document.querySelector('#room-score-rule').textContent = payload.simulatedAudience
        ? 'AI 심사 50% · 가상 관객 투표 50%' : 'AI 심사 100%'
    } else if (payload.simulation) document.querySelector('#room-type').textContent = '가상 경연 시연 · 가상 창작자와 시연 투표'
    title.textContent = payload.performances.map(performance => performance.artist).join(' vs ')
    const stageTitle = payload.stage?.title ?? '기본 무대'
    document.querySelector('#room-stage').textContent = payload.sampleStage ? stageTitle : `${stageTitle} · ${payload.hostArtist}의 무대`
    if (payload.sampleStage) {
      const back = document.querySelector('#arena-back')
      back.href = '/stage-lobby#stage-samples-title'
      back.textContent = '샘플 무대로 돌아가기'
    }
    const preserveFullBody = payload.performances.some(performance => performance.avatar?.framing === 'full-body' || performance.motion?.fullBody)
    cards.replaceChildren(...payload.performances.map((performance, index) => {
      const article = node('article', undefined, 'creator-preview')
      const stage = node('div', undefined, 'stage-preview-space')
      const portrait = node('img')
      portrait.alt = `${performance.artist}의 2D 아바타`
      stage.append(portrait)
      const copy = node('div', undefined, 'stage-preview-copy')
      copy.append(node('strong', performance.title), node('span', performance.artist))
      const audio = node('audio')
      audio.controls = true
      audio.preload = 'metadata'
      audio.src = mediaUrl(performance.id, 'audio')
      audio.setAttribute('aria-label', `${performance.artist} 공연 재생`)
      const label = node('p', undefined, 'muted performance-model-status')
      const player = createPerformancePlayer({
        stage, portrait, audio, modelStatus: label,
        onPlayback(playing) {
          article.classList.toggle('is-playing', playing)
          if (!playing) return
          for (const track of tracks) if (track.audio !== audio) track.audio.pause()
          if (queueIndex !== null && queueIndex !== index) stopQueue()
          const prefix = queueIndex === index ? `${index + 1}/${tracks.length} · ` : ''
          playbackStatus.textContent = `${prefix}${performance.artist} 공연 재생 중 · ${stageTitle}`
        },
      })
      player.setStage(payload.stage)
      player.setMotion(performance.motion)
      player.setCamera({
        seed: payload.match.id, durationMs: performance.durationMs, genre: performance.musicGenre,
        bpm: performance.musicBpm ?? performance.motion?.bpm, motion: performance.motion?.style, outfit: performance.avatar?.outfit,
        chorusAtMs: performance.chorusAtMs, inserts: true, preserveFullBody,
      })
      player.setPortrait(mediaUrl(performance.id, 'image'), performance.avatar?.framing)
      audio.addEventListener('ended', () => {
        if (queueIndex === index) void startTrack(index + 1)
        else playbackStatus.textContent = `${performance.artist} 공연이 끝났습니다.`
      })
      tracks.push({ article, audio, artist: performance.artist })
      article.append(stage, copy, audio, label)
      return article
    }))
    playAll.disabled = tracks.length < 2
  }

  function drawVote() {
    const { match, opensAt, simulatedAudience } = payload
    const deadline = match.voteClosesAt ?? opensAt
    const seconds = Math.max(0, Math.ceil((Date.parse(deadline) - Date.parse(match.serverTime)) / 1000))
    const time = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
    const lines = { PERFORMING: `두 공연을 감상하세요 · 투표 시작까지 ${time}`, VOTING: `투표 마감까지 ${time}`, TALLYING: '집계 중', FINAL: '최종 결과 발표' }
    status.textContent = payload.practice && !simulatedAudience && !match.result
      ? (match.state === 'PERFORMING' ? `개인 시연 · 결과 발표까지 ${time}` : 'AI 심사 집계 중')
      : lines[match.state] ?? '공연 준비 중'
    const key = [match.state, owner, receipt?.slot, voting, simulatedAudience?.received].join()
    if (key === priorKey) return
    priorKey = key
    voteArea.replaceChildren()
    if (match.result) {
      const winner = match.entries.find(entry => entry.slot === match.result.winnerSlot)
      voteArea.append(node('p', winner ? `${winner.name} 승리` : '무승부'), link(payload.practice && !simulatedAudience ? 'AI 심사 결과 보기'
        : 'AI 심사와 관객 점수 보기', resultUrl(roomId), 'result-link'))
    } else if (simulatedAudience) {
      if (match.state === 'PERFORMING') {
        voteArea.append(node('p', '공연 시간이 끝나면 가상 관객의 시연 투표가 시작됩니다.', 'muted'))
      } else {
        const progress = node('progress')
        progress.max = simulatedAudience.total
        progress.value = simulatedAudience.received
        progress.setAttribute('aria-label', '가상 관객 투표 진행률')
        const count = node('p', `가상 관객 투표 ${simulatedAudience.received} / ${simulatedAudience.total}표`)
        count.setAttribute('role', 'status')
        voteArea.append(count, progress)
      }
    } else if (payload.practice) {
      voteArea.append(node('p', 'AI 심사로만 진행하는 개인 시연입니다. 기존 출전 대기는 유지됩니다.', 'muted'))
    } else if (receipt) {
      const entry = match.entries.find(entry => entry.slot === receipt.slot)
      voteArea.append(node('p', `${entry.name}에 투표했습니다.`))
    } else if (owner) {
      voteArea.append(node('p', '내가 출전한 경기에는 투표할 수 없습니다.', 'muted'))
    } else if (match.state === 'VOTING' && !account) {
      voteArea.append(link('로그인 후 투표', accountHref(arenaUrl(roomId)), 'button primary'))
    } else if (match.state === 'VOTING' && verificationRequired && !account.emailVerified) {
      voteArea.append(link('이메일 인증 후 투표', accountHref(arenaUrl(roomId)), 'button primary'))
    } else if (match.state === 'VOTING') {
      for (const entry of match.entries) {
        const vote = button(`${entry.name} 투표`, () => cast(entry.slot), 'primary')
        vote.disabled = voting
        voteArea.append(vote)
      }
    } else {
      voteArea.append(node('p', '공연 관람 시간이 끝나면 관객 투표가 자동으로 열립니다.', 'muted'))
    }
  }

  async function cast(slot) {
    if (voting) return
    voting = true
    feedback.textContent = ''
    drawVote()
    try {
      const data = await request(`${matchPath}/ballots`, { method: 'POST', body: { slot } })
      receipt = data.ballot
    } catch (error) {
      feedback.textContent = error.message
      ballotLoaded = false
    } finally {
      voting = false
      drawVote()
    }
  }

  async function refresh() {
    if (inFlight) return
    inFlight = true
    try {
      payload = await request(`${root}/contests/${roomId}`)
      owner = payload.viewerIsParticipant
      if (!loaded) {
        renderCards()
        arena.hidden = false
        loaded = true
      }
      if (!ballotLoaded && account && !payload.practice) {
        try {
          const ballot = await request(`${matchPath}/ballots/me`)
          receipt = ballot.ballot ?? receipt
        } catch (error) {
          feedback.textContent = error.message
        }
        ballotLoaded = true
      }
      drawVote()
    } catch (error) {
      document.querySelector('#studio-error').textContent = error.message
    } finally {
      inFlight = false
    }
  }

  await refresh()
  setInterval(() => {
    if (payload?.match.state !== 'FINAL' && document.visibilityState === 'visible') void refresh()
  }, 1000)
}

try {
  const [config, identity] = await Promise.all([request(`${root}/config`), accountRequest()])
  account = identity.account
  verificationRequired = identity.verificationRequired !== false
  const accountLink = document.querySelector('#studio-account')
  accountLink.textContent = account ? '내 계정' : '로그인'
  accountLink.href = accountHref(location.pathname + location.hash)
  if (!config.enabled) throw new Error('이 환경에서는 아직 스튜디오 연동을 사용할 수 없습니다.')
  if (roomId) await showArena()
  else if (location.pathname === '/stage-lobby') await showStageLobby(config.showcaseId, config.practiceEnabled)
  else {
    if (config.showcaseId) document.querySelector('#studio-showcase').replaceChildren(
      link('가상 경연 시연 보기', arenaUrl(config.showcaseId), 'button outline'),
    )
    await showStudio(config.practiceEnabled)
  }
} catch (error) {
  document.querySelector('#studio-error').textContent = error.message
}

const endpoint = '/api/v1/studio/stages'
const presetIds = ['rooftop', 'desert', 'garden']
const lighting = { natural: '기본 조명', violet: '바이올렛', amber: '앰버', aqua: '아쿠아' }
const localeDate = new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })

function element(tag, text, className) {
  const node = document.createElement(tag)
  if (text) node.textContent = text
  if (className) node.className = className
  return node
}

export function stageBackdrop(container, stage) {
  if (!container) return
  container.classList.toggle('has-stage', Boolean(stage))
  if (!stage) {
    container.style.removeProperty('--stage-image')
    delete container.dataset.lighting
    return
  }
  container.style.setProperty('--stage-image', `url("${stage.image}")`)
  container.dataset.lighting = stage.lighting
}

export async function mountStages({ request, selectAsset, updateTokens, status, getGoogleKey, waitForGeneration }) {
  const presets = document.querySelector('#stage-presets')
  const listings = document.querySelector('#stage-listings')
  const active = document.querySelector('#stage-active')
  const compose = document.querySelector('#stage-compose')
  const generateButton = compose.querySelector('button[type=submit]')
  const generateLabel = generateButton.textContent
  const keyHint = document.querySelector('#stage-key-hint')
  const initialKeyHint = keyHint.textContent
  const generationStatus = document.querySelector('#stage-generation-status')
  const generatedSection = document.querySelector('#generated-stages')
  const generatedList = document.querySelector('#stage-generated-list')
  const upload = document.querySelector('#stage-publish')
  const random = document.querySelector('#stage-random')
  const reset = document.querySelector('#stage-reset')
  const purchases = new Map()
  let selected
  let catalog
  let requestId = crypto.randomUUID()
  let generationRequestId
  let generating = false

  function syncKey() {
    const applied = Boolean(getGoogleKey())
    generateButton.disabled = generating || !catalog || !applied
    keyHint.textContent = applied ? 'Google Gemini가 공연에 사용할 16:9 배경 이미지 한 장을 생성합니다.' : initialKeyHint
  }

  function select(stage) {
    selected = stage
    selectAsset('stage', stage)
    active.textContent = stage ? `${stage.title} · ${lighting[stage.lighting]}` : ''
    reset.hidden = !stage
    draw()
  }

  function tile(stage, description, text, action, primary = false) {
    const card = element('article', undefined, 'stage-tile')
    if (selected?.id === stage.id) card.classList.add('selected')
    const picture = new Image()
    picture.src = stage.image
    picture.alt = `${stage.title} 배경`
    const body = element('div')
    const button = element('button', text, `button small ${primary ? 'primary' : 'outline'}`)
    button.type = 'button'
    button.setAttribute('aria-label', `${stage.title} ${text}`)
    button.addEventListener('click', () => action(button))
    body.append(element('strong', stage.title), element('span', description, 'muted'), button)
    card.append(picture, body)
    return card
  }

  function draw() {
    if (!catalog) return
    presets.replaceChildren(...catalog.presets.map(stage => tile(stage, stage.description, '적용', () => select(stage))))
    generatedSection.hidden = catalog.generated.length === 0
    generatedList.replaceChildren(...catalog.generated.map(stage => tile(stage, 'Google Gemini 배경', '적용', () => select(stage))))
    listings.replaceChildren(...catalog.listings.map(item => {
      const licensed = item.own || item.license
      const description = item.own ? '내가 등록한 배경 · 이용권 없이 사용'
        : item.license ? `남은 ${item.license.remaining}회 · ${localeDate.format(new Date(item.license.expiresAt))}까지`
          : `${item.tokens} 기본 토큰 · ${item.days}일 · ${item.uses}회`
      return tile(item, description, licensed ? '적용' : '이용권 구매', async button => {
        if (licensed) {
          select({ source: 'listing', id: item.id, title: item.title, image: item.image, lighting: 'natural' })
          return
        }
        button.disabled = true
        try {
          if (!purchases.has(item.id)) purchases.set(item.id, crypto.randomUUID())
          const data = await request(endpoint + '/buy', {
            method: 'POST', body: { id: purchases.get(item.id), listingId: item.id },
          })
          purchases.delete(item.id)
          catalog.listings = catalog.listings.map(entry => entry.id === item.id ? data.entry : entry)
          updateTokens(data.tokens)
          draw()
          status.textContent = `「${item.title}」 이용권을 받았습니다. 적용하면 현재 공연에 연결됩니다.`
        } catch (error) {
          status.textContent = error.message
        } finally {
          button.disabled = false
        }
      }, !licensed)
    }))
  }

  async function refresh() {
    catalog = await request(endpoint)
    updateTokens(catalog.tokens)
    draw()
  }

  async function generateStage(start) {
    generating = true
    generateButton.textContent = '무대 생성 중…'
    generationStatus.textContent = 'Google Gemini에 무대 배경 생성을 요청했습니다…'
    syncKey()
    try {
      const result = await waitForGeneration(await start(), id => `${endpoint}/generated/${id}`, undefined, 130_000)
      catalog.generated = [result.stage, ...catalog.generated.filter(stage => stage.id !== result.stage.id)]
      select(result.stage)
      generationStatus.textContent = '무대 배경을 만들고 현재 공연에 적용했습니다. 내가 생성한 무대에서 다시 사용할 수 있습니다.'
      return true
    } catch (error) {
      generationStatus.textContent = error.message
    } finally {
      generating = false
      generateButton.textContent = generateLabel
      syncKey()
    }
  }

  async function composeStage(body, button) {
    button.disabled = true
    try {
      select(await request(endpoint + '/compose', { method: 'POST', body }))
      status.textContent = `「${selected.title}」 무대를 공연에 적용했습니다.`
    } catch (error) {
      status.textContent = error.message
    } finally {
      button.disabled = false
    }
  }

  compose.addEventListener('input', () => { generationRequestId = undefined })
  compose.addEventListener('submit', event => {
    event.preventDefault()
    const key = getGoogleKey()
    if (generateButton.disabled || !key) return
    generationRequestId ??= crypto.randomUUID()
    const id = generationRequestId
    const prompt = compose.elements.prompt.value
    void generateStage(() => request(endpoint + '/generated', {
      method: 'POST', body: { id, prompt }, googleKey: key, signal: AbortSignal.timeout(15_000),
    })).then(completed => {
      if (completed && generationRequestId === id) generationRequestId = undefined
    })
  })
  random.addEventListener('click', () => {
    const prior = presetIds.includes(selected?.id) ? selected.id : undefined
    void composeStage({ mode: 'random', prior }, random)
  })
  reset.addEventListener('click', () => select(null))

  upload.addEventListener('input', () => { requestId = crypto.randomUUID() })
  upload.addEventListener('submit', async event => {
    event.preventDefault()
    const button = event.submitter
    button.disabled = true
    const body = new FormData(upload)
    body.set('id', requestId)
    try {
      const entry = await request(endpoint + '/publish', { method: 'POST', body })
      upload.reset()
      requestId = crypto.randomUUID()
      await refresh()
      select({ source: 'listing', id: entry.id, title: entry.title, image: entry.image, lighting: 'natural' })
      status.textContent = `「${entry.title}」 무대를 에셋 스토어에 등록했습니다.`
    } catch (error) {
      status.textContent = error.message
    } finally {
      button.disabled = false
    }
  })

  await refresh()
  if (catalog.activeGeneration) {
    const id = catalog.activeGeneration
    void generateStage(() => ({ state: 'generating', id }))
  } else syncKey()
  return { refresh, clear: () => select(null), syncKey }
}

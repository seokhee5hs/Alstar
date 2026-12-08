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

export async function mountStages({ request, selectAsset, updateTokens, status }) {
  const presets = document.querySelector('#stage-presets')
  const listings = document.querySelector('#stage-listings')
  const active = document.querySelector('#stage-active')
  const compose = document.querySelector('#stage-compose')
  const upload = document.querySelector('#stage-publish')
  const random = document.querySelector('#stage-random')
  const reset = document.querySelector('#stage-reset')
  const purchases = new Map()
  let selected
  let catalog
  let requestId = crypto.randomUUID()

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

  compose.addEventListener('submit', event => {
    event.preventDefault()
    void composeStage({ mode: 'prompt', prompt: compose.elements.prompt.value }, event.submitter)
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
  return { refresh, clear: () => select(null) }
}

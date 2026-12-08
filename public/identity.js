const errors = {
  ACCOUNT_REQUIRED: '로그인한 계정이 필요합니다.',
  ACCOUNT_EMAIL_UNVERIFIED: '출전과 투표는 이메일 인증 후 이용할 수 있습니다.',
  ACCOUNT_MAIL_UNAVAILABLE: '이 환경의 이메일 발송 설정이 준비되지 않았습니다.',
  ACCOUNT_LINK_INVALID: '만료됐거나 이미 사용된 링크입니다. 새 메일을 요청해 주세요.',
  ACCOUNT_EXISTS: '이미 등록된 이메일입니다. 로그인해 주세요.',
  ACCOUNT_RETRY_LATER: '시도가 너무 많습니다. 잠시 뒤 다시 시도해 주세요.',
  ACCOUNT_INVALID_CREDENTIALS: '이메일 또는 비밀번호를 확인해 주세요.',
  ACCOUNT_LEGACY_SESSION_UNAVAILABLE: '이전 브라우저 기록에 접근할 수 없습니다. 해당 기록이 있는 브라우저에서 다시 시도해 주세요.',
  ACCOUNT_TRANSFER_WAITING_CONFLICT: '두 곳에 대기 중인 공연이 있습니다. 한 경기의 편성이 완료된 뒤 옮겨 주세요.',
  ACCOUNT_LEGACY_ALREADY_LINKED: '이전 기록은 이미 계정에 연결됐습니다.',
  INVALID_INPUT: '이메일 형식과 비밀번호를 확인해 주세요.',
}

export async function accountRequest(action = '', body) {
  const response = await fetch(`/api/v1/account${action ? '/' + action : ''}`, {
    method: action ? 'POST' : 'GET',
    headers: action ? { 'content-type': 'application/json', 'x-alter-stage-account': '1' } : undefined,
    body: action ? JSON.stringify(body ?? {}) : undefined,
  })
  const data = await response.json()
  if (!response.ok) throw new Error(errors[data.code] ?? '계정 요청을 처리하지 못했습니다.')
  return data
}

export function accountHref(next = location.pathname + location.hash, mode = 'login') {
  return `/account?mode=${mode}&next=${encodeURIComponent(next)}`
}

export function accountRedirect() {
  const input = new URLSearchParams(location.search).get('next')
  try {
    if (!input?.startsWith('/') || input.startsWith('//')) return '/studio'
    const url = new URL(input, location.origin)
    if (url.origin === location.origin &&
      (url.pathname === '/' || url.pathname === '/studio' || url.pathname === '/stage-lobby' || /^\/arena\/[0-9a-f-]{36}$/.test(url.pathname))) {
      return url.pathname + url.hash
    }
  } catch {}
  return '/studio'
}

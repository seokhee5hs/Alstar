import { accountHref, accountRedirect, accountRequest } from './identity.js'

const view = new URLSearchParams(location.search)
const mode = view.get('mode') ?? 'login'
const next = accountRedirect()
const token = new URLSearchParams(location.hash.slice(1)).get('token')
if (token) history.replaceState(null, '', location.pathname + location.search)

const select = id => document.getElementById(id)
const title = select('account-title')
const detail = select('account-detail')
const status = select('account-status')
const guest = select('account-guest')
const member = select('account-member')
const form = select('account-form')
const submit = select('account-submit')
const swap = select('account-switch')
const leave = select('account-logout')
const resend = select('resend-verification')
const refresh = select('refresh-verification')
const verify = select('account-verify')
const linkActions = select('account-link-actions')
const returnLink = select('account-return')
const verification = select('member-verification')

let identity = { account: null, mailAvailable: false }
const unavailable = '이 미리보기의 이메일 발송 설정이 준비되지 않았습니다.'
const signup = mode === 'register'
const forgot = mode === 'forgot'
const reset = mode === 'reset'
const verifying = mode === 'verify'

function linkPanel(label, explanation, allowVerification) {
  guest.hidden = true
  member.hidden = true
  verification.hidden = true
  linkActions.hidden = false
  verify.hidden = !allowVerification
  title.textContent = label
  detail.textContent = explanation
  returnLink.href = identity.account ? next : accountHref(next)
  returnLink.textContent = identity.account ? '계속하기' : '로그인으로 이동'
}

function memberPanel(account) {
  guest.hidden = true
  member.hidden = false
  linkActions.hidden = true
  verification.hidden = identity.verificationRequired === false || account.emailVerified
  title.textContent = '내 계정'
  detail.textContent = account.email + (account.emailVerified ? ' · 이메일 인증 완료' : '')
  select('verification-copy').textContent = identity.mailAvailable
    ? '출전하고 투표하려면 인증 메일의 링크를 열어 주세요.' : unavailable
  resend.disabled = !identity.mailAvailable
  const nextLink = select('account-continue')
  nextLink.href = next
  nextLink.textContent = next.startsWith('/arena/') ? '경연으로 돌아가기'
    : next === '/stage-lobby' ? '경연 대기실로 이동'
    : next === '/#watch' ? '무대로 돌아가기' : '스튜디오로 이동'
}

function field(name, label, visible) {
  form.elements[name].hidden = !visible
  form.elements[name].required = visible
  select(label).hidden = !visible
}

function show() {
  if (verifying) {
    return linkPanel('이메일 인증', token ? '이메일 인증을 완료하려면 아래 버튼을 눌러 주세요.'
      : '인증 메일에 담긴 링크를 열어 주세요.', Boolean(token))
  }
  if (reset && !token) return linkPanel('비밀번호 재설정', '재설정 메일에 담긴 링크를 열어 주세요.', false)
  if (identity.account && !forgot && !reset) {
    memberPanel(identity.account)
    if (mode === 'verification-pending') {
      status.textContent = view.get('sent') === '1' ? '인증 메일을 보냈습니다. 받은편지함을 확인해 주세요.'
        : identity.mailAvailable ? '인증 메일이 도착하지 않으면 다시 보내기를 눌러 주세요.' : unavailable
    }
    return
  }
  guest.hidden = false
  member.hidden = true
  verification.hidden = true
  linkActions.hidden = true
  title.textContent = reset ? '새 비밀번호 설정' : forgot ? '비밀번호 찾기' : signup ? '회원가입' : '로그인'
  submit.textContent = reset ? '비밀번호 변경' : forgot ? '재설정 메일 보내기' : title.textContent
  detail.textContent = reset ? '이 계정에 사용할 새 비밀번호를 입력해 주세요.' : forgot
    ? identity.mailAvailable ? '가입할 때 사용한 이메일 주소를 입력해 주세요.' : unavailable
    : '이 계정으로 다른 기기에서도 공연과 출전 기록을 볼 수 있습니다.'
  submit.disabled = forgot && !identity.mailAvailable
  field('email', 'email-label', !reset)
  field('password', 'password-label', !forgot)
  field('confirmation', 'password-confirm-label', reset)
  select('password-label').textContent = reset ? '새 비밀번호' : '비밀번호'
  form.elements.password.autocomplete = signup || reset ? 'new-password' : 'current-password'
  form.elements.password.minLength = signup || reset ? 10 : 1
  select('password-hint').hidden = !(signup || reset)
  swap.href = accountHref(next, signup || forgot || reset ? 'login' : 'register')
  swap.textContent = forgot || reset ? '로그인으로 이동' : signup ? '이미 계정이 있나요? 로그인' : '처음인가요? 회원가입'
  const forgotLink = select('account-forgot')
  forgotLink.href = accountHref(next, 'forgot')
  forgotLink.hidden = signup || reset || forgot
}

form.addEventListener('submit', async event => {
  event.preventDefault()
  submit.disabled = true
  status.textContent = ''
  const values = Object.fromEntries(new FormData(form))
  try {
    if (forgot) {
      await accountRequest('forgot-password', { email: values.email })
      linkPanel('재설정 요청 접수', '가입된 이메일 주소라면 비밀번호 재설정 안내가 발송됩니다.', false)
    } else if (reset) {
      if (values.password !== values.confirmation) {
        throw new Error('새 비밀번호와 확인 값이 일치해야 합니다.')
      }
      await accountRequest('reset-password', { token, password: values.password })
      identity.account = null
      linkPanel('비밀번호 변경 완료', '새 비밀번호로 다시 로그인해 주세요.', false)
    } else {
      const response = await accountRequest(signup ? 'register' : 'login', { email: values.email, password: values.password })
      if (signup && identity.verificationRequired !== false) {
        location.assign(accountHref(next, 'verification-pending') + (response.verificationEmailSent ? '&sent=1' : ''))
      } else {
        location.assign(next)
      }
    }
  } catch (error) {
    status.textContent = error.message
  } finally {
    submit.disabled = forgot && !identity.mailAvailable
  }
})

verify.addEventListener('click', async () => {
  verify.disabled = true
  status.textContent = ''
  try {
    await accountRequest('verify-email', { token })
    identity = await accountRequest()
    linkPanel('이메일 인증 완료', '이제 로그인한 계정으로 경연 출전과 관객 투표에 참여할 수 있습니다.', false)
  } catch (error) {
    status.textContent = error.message
  } finally {
    verify.disabled = false
  }
})

resend.addEventListener('click', async () => {
  resend.disabled = true
  try {
    const result = await accountRequest('resend-verification')
    if (result.alreadyVerified) {
      identity = await accountRequest()
      memberPanel(identity.account)
    }
    status.textContent = result.alreadyVerified ? '이미 이메일 인증이 완료되었습니다.' : result.sent
      ? '인증 메일을 다시 보냈습니다.' : '메일이 없다면 잠시 뒤 다시 시도해 주세요.'
  } catch (error) {
    status.textContent = error.message
  } finally {
    resend.disabled = !identity.mailAvailable
  }
})

refresh.addEventListener('click', async () => {
  try {
    identity = await accountRequest()
    if (identity.account) memberPanel(identity.account)
    else location.assign(accountHref(next))
    status.textContent = identity.account?.emailVerified ? '이메일 인증이 완료되었습니다.' : '아직 인증이 완료되지 않았습니다.'
  } catch (error) {
    status.textContent = error.message
  }
})

leave.addEventListener('click', async () => {
  leave.disabled = true
  try {
    await accountRequest('logout')
    identity.account = null
    show()
    status.textContent = '로그아웃했습니다.'
  } catch (error) {
    status.textContent = error.message
  } finally {
    leave.disabled = false
  }
})

try {
  identity = await accountRequest()
  show()
} catch (error) {
  status.textContent = error.message
}

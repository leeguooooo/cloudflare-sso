import { describe, expect, it } from 'vitest'
import { createHarness } from '../helpers/harness'
import callback from '../../server/routes/api/auth/oauth/callback.get'
import { AUTH_COPY, authErrorText } from '../../utils/auth-client'

const returnCookie = (value: Record<string, string>) => `sso_oauth_return=${encodeURIComponent(JSON.stringify(value))}`

describe('provider callback with an unusable state', () => {
  const harness = () => createHarness([{ method: 'get', path: '/api/auth/oauth/callback', handler: callback }])

  it('sends the browser back to sign-in instead of a JSON error', async () => {
    const { request } = await harness()
    const res = await request('/api/auth/oauth/callback?provider=google&state=gone&code=c')
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/login?oauth_error_code=state_expired')
  })

  it('keeps where the user was heading, from the return cookie', async () => {
    const { request } = await harness()
    const res = await request('/api/auth/oauth/callback?provider=github&state=gone&code=c', {
      cookie: `sso_oauth_state=other; ${returnCookie({ c: '/authorize?client_id=app-web&x=1', id: 'app-web', i: 'login' })}`,
    })
    const location = new URL(res.headers.get('location') || '', 'https://x.test')
    expect(location.pathname).toBe('/login')
    expect(location.searchParams.get('oauth_error_code')).toBe('state_expired')
    expect(location.searchParams.get('continue')).toBe('/authorize?client_id=app-web&x=1')
    expect(location.searchParams.get('client_id')).toBe('app-web')
  })

  it('drops an off-site continue path and odd client ids', async () => {
    const { request } = await harness()
    const res = await request('/api/auth/oauth/callback?provider=github&state=gone&code=c', {
      cookie: returnCookie({ c: '//evil.example/x', id: 'bad id<', i: 'login' }),
    })
    expect(res.headers.get('location')).toBe('/login?oauth_error_code=state_expired')
  })

  it('a linking round trip never leaves the site either', async () => {
    const { request } = await harness()
    const res = await request('/api/auth/oauth/callback?provider=google&state=gone&code=c', {
      cookie: returnCookie({ c: '//evil.example/x', id: 'acct-web', i: 'link' }),
    })
    expect(res.headers.get('location')).toBe('/account?section=linked&link_error=state_expired')
  })

  it('a linking round trip goes back to the account page', async () => {
    const { request } = await harness()
    const res = await request('/api/auth/oauth/callback?provider=google&state=gone&code=c', {
      cookie: returnCookie({ c: '', id: 'acct-web', i: 'link' }),
    })
    expect(res.headers.get('location')).toBe('/account?section=linked&link_error=state_expired')
  })
})

describe('authErrorText', () => {
  it('translates known codes and server messages', () => {
    expect(authErrorText('state_expired', 'zh')).toContain('重新登录')
    expect(authErrorText('Invalid credentials', 'zh')).toBe('邮箱或密码不对。')
    expect(authErrorText('Invalid credentials', 'en')).toBe('Wrong email or password.')
    expect(authErrorText('anything', 'zh', 429)).toBe(AUTH_COPY.zh.tooMany)
  })

  it('never shows unknown English text on a non-English page', () => {
    expect(authErrorText('Some internal failure', 'zh', 500)).toBe(AUTH_COPY.zh.genericError)
    expect(authErrorText('Some internal failure', 'en', 500)).toBe('Some internal failure')
    expect(authErrorText('some_code', 'en', 400)).toBe(AUTH_COPY.en.genericError)
    expect(authErrorText('', 'zh')).toBe('')
  })
})

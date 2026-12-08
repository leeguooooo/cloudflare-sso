import { beforeEach, describe, expect, it } from 'vitest'
import authorize from '../../server/routes/authorize.get'
import token from '../../server/routes/token.post'
import userinfo from '../../server/routes/userinfo.get'
import login from '../../server/routes/api/auth/login.post'
import refresh from '../../server/routes/api/auth/refresh.post'
import { hashPassword } from '../../server/utils/crypto'
import { cookieFrom, createHarness, decodeJwt, pkcePair } from '../helpers/harness'

/**
 * One sign-in at the account center works for every app: a session from another tenant's
 * client is carried into the target client's tenant instead of asking for the password again.
 */
const ROUTES = [
  { method: 'get' as const, path: '/authorize', handler: authorize },
  { method: 'post' as const, path: '/token', handler: token },
  { method: 'get' as const, path: '/userinfo', handler: userinfo },
  { method: 'post' as const, path: '/api/auth/login', handler: login },
  { method: 'post' as const, path: '/api/auth/refresh', handler: refresh },
]

const IMAGE_REDIRECT = 'https://image.test/auth/callback'
const QUEUE_REDIRECT = 'https://queue.test/auth/callback'
const PASSWORD = 'correct horse battery'
let h: Awaited<ReturnType<typeof createHarness>>

beforeEach(async () => {
  h = await createHarness(ROUTES, { SUPER_ADMIN_EMAILS: 'boss@example.com' })
  const hash = await hashPassword(PASSWORD, 'pepper')
  h.db.sqlite.exec(`
    INSERT INTO tenants (id, name) VALUES ('t-platform', 'Platform'), ('t-image', 'Image'), ('t-queue', 'Queue');
    INSERT INTO clients (id, tenant_id, client_id, name, redirect_uris, grant_types, scope) VALUES
      ('c-acct', 't-platform', 'acct-web', 'Account', '["https://sso.test/"]', 'authorization_code pkce refresh_token', 'openid profile email'),
      ('c-image', 't-image', 'image-web', 'Image', '["${IMAGE_REDIRECT}"]', 'authorization_code pkce refresh_token', 'openid profile email'),
      ('c-queue', 't-queue', 'queue-admin', 'Queue', '["${QUEUE_REDIRECT}"]', 'authorization_code pkce refresh_token', 'openid profile email');
    INSERT INTO permissions (id, tenant_id, action, resource) VALUES ('p-q', 't-queue', 'manage', 'queue');
  `)
  for (const [id, email] of [['ga-user', 'user@example.com'], ['ga-boss', 'boss@example.com']]) {
    h.db.sqlite.prepare(`INSERT INTO global_accounts (id, email, password_hash, password_set) VALUES (?, ?, ?, 1)`).run(id, email, hash)
  }
  h.db.sqlite.exec(`
    INSERT INTO global_external_identities (id, global_account_id, provider, subject, email, email_verified)
      VALUES ('gei-boss', 'ga-boss', 'google', 'g-boss', 'boss@example.com', 1);
  `)
})

/** Signs in on the image host (tenant A); returns the shared session cookie. */
const signInImage = async (email = 'user@example.com') => {
  const response = await h.request('/api/auth/login', { method: 'POST', json: { email, password: PASSWORD, client_id: 'image-web' } })
  expect(response.status).toBe(200)
  return cookieFrom(response, 'sso_refresh_token')
}

const authorizeQueue = async (cookie: string, extra: Record<string, string> = {}) => {
  const pkce = await pkcePair()
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: 'queue-admin',
    redirect_uri: QUEUE_REDIRECT,
    scope: 'openid profile email',
    code_challenge: pkce.challenge,
    code_challenge_method: 'S256',
    state: 'st',
    ...extra,
  })
  const response = await h.request(`/authorize?${params}`, { cookie })
  return { response, verifier: pkce.verifier, location: response.headers.get('location') || '' }
}

const exchange = async (code: string, verifier: string) => {
  const response = await h.request('/token', {
    method: 'POST',
    form: { grant_type: 'authorization_code', code, redirect_uri: QUEUE_REDIRECT, code_verifier: verifier, client_id: 'queue-admin' },
  })
  expect(response.status).toBe(200)
  return (await response.json()) as { access_token: string; id_token: string; refresh_token: string }
}

const claims = (jwt: string) => decodeJwt(jwt) as { sub: string; tid: string; gaid: string; roles: string[]; perms: string[]; sa?: boolean }

describe('signed in on one app, opening another tenant\'s app', () => {
  it('issues a code without a sign-in; the token is for the target tenant and the same account', async () => {
    const cookie = await signInImage()
    const { response, verifier, location } = await authorizeQueue(cookie)
    expect(response.status).toBe(302)
    expect(response.headers.getSetCookie().join(';')).not.toContain('sso_refresh_token')
    const target = new URL(location)
    expect(target.origin + target.pathname).toBe(QUEUE_REDIRECT)
    expect(target.searchParams.get('state')).toBe('st')

    const tokens = await exchange(target.searchParams.get('code') || '', verifier)
    const access = claims(tokens.access_token)
    const queueUser = h.db.sqlite.prepare(`SELECT id FROM users WHERE tenant_id = 't-queue' AND global_account_id = 'ga-user'`).get() as { id: string }
    expect(access).toMatchObject({ tid: 't-queue', gaid: 'ga-user', sub: queueUser.id })
    expect(access.sa).toBeUndefined()
    const session = h.db.sqlite.prepare(`SELECT tenant_id, user_id FROM sessions WHERE client_id = 'c-queue'`).get() as { tenant_id: string; user_id: string }
    expect(session).toEqual({ tenant_id: 't-queue', user_id: queueUser.id })

    const audit = h.db.sqlite.prepare(`SELECT tenant_id, user_id, payload_json FROM audit_logs WHERE action = 'auth.tenant_switch'`).get() as Record<string, string>
    expect(audit.tenant_id).toBe('t-queue')
    expect(JSON.parse(audit.payload_json)).toMatchObject({ client_id: 'queue-admin', global_account_id: 'ga-user', from_tenant_id: 't-image', provisioned_created: true })

    // The cookie session is still live (a cookie refresh now serves the account center).
    const back = await h.request('/api/auth/refresh', { method: 'POST', cookie })
    expect(back.status).toBe(200)
    expect(claims(((await back.json()) as { access_token: string }).access_token).gaid).toBe('ga-user')
  })

  it('works with prompt=none, and keeps auth_time for max_age', async () => {
    const cookie = await signInImage()
    const silent = await authorizeQueue(cookie, { prompt: 'none' })
    expect(new URL(silent.location).searchParams.get('code')).toBeTruthy()

    h.db.sqlite.exec(`UPDATE sessions SET auth_time = auth_time - 3600`)
    const stale = await authorizeQueue(cookie, { max_age: '60' })
    expect(stale.location).toMatch(/^\/login\?/)
    expect(stale.location).toContain('reauth=1')
    const fresh = await authorizeQueue(cookie, { max_age: '7200' })
    const tokens = await exchange(new URL(fresh.location).searchParams.get('code') || '', fresh.verifier)
    const authTime = Number(decodeJwt(tokens.id_token).auth_time)
    expect(Math.floor(Date.now() / 1000) - authTime).toBeGreaterThanOrEqual(3600)
  })

  it('applies super-admin elevation in the target tenant', async () => {
    const cookie = await signInImage('boss@example.com')
    const { verifier, location } = await authorizeQueue(cookie)
    const access = claims((await exchange(new URL(location).searchParams.get('code') || '', verifier)).access_token)
    expect(access).toMatchObject({ tid: 't-queue', gaid: 'ga-boss', sa: true })
    expect(access.roles).toContain('admin')
    expect(access.perms).toContain('manage:queue')
  })

  it('prompt=login still asks for a sign-in', async () => {
    const cookie = await signInImage()
    const { response, location } = await authorizeQueue(cookie, { prompt: 'login' })
    expect(response.status).toBe(302)
    expect(location).toMatch(/^\/login\?/)
    expect(location).toContain('reauth=1')
    expect(decodeURIComponent(location)).not.toContain('prompt=login')
  })

  it('a disabled account goes to the login page (prompt=none: login_required), and the cookie is kept', async () => {
    const cookie = await signInImage()
    h.db.sqlite.exec(`UPDATE global_accounts SET status = 'disabled' WHERE id = 'ga-user'`)
    const { response, location } = await authorizeQueue(cookie)
    expect(location).toMatch(/^\/login\?/)
    expect(location).toContain('reauth=1')
    expect(response.headers.getSetCookie().join(';')).not.toContain('sso_refresh_token')
    expect(new URL((await authorizeQueue(cookie, { prompt: 'none' })).location).searchParams.get('error')).toBe('login_required')
    expect(h.db.sqlite.prepare(`SELECT count(*) AS n FROM users WHERE tenant_id = 't-queue'`).get()).toEqual({ n: 0 })
  })

  it('reuses the existing tenant user instead of creating another', async () => {
    h.db.sqlite.exec(`INSERT INTO users (id, tenant_id, global_account_id, email) VALUES ('u-queue', 't-queue', 'ga-user', 'user@example.com')`)
    const cookie = await signInImage()
    const { verifier, location } = await authorizeQueue(cookie)
    expect(claims((await exchange(new URL(location).searchParams.get('code') || '', verifier)).access_token).sub).toBe('u-queue')
    expect(h.db.sqlite.prepare(`SELECT count(*) AS n FROM users WHERE tenant_id = 't-queue'`).get()).toEqual({ n: 1 })
  })

  it('a disabled user in the target tenant is refused back to the client', async () => {
    h.db.sqlite.exec(`INSERT INTO users (id, tenant_id, global_account_id, email, status) VALUES ('u-queue', 't-queue', 'ga-user', 'user@example.com', 'disabled')`)
    const cookie = await signInImage()
    const { location } = await authorizeQueue(cookie)
    expect(new URL(location).searchParams.get('error')).toBe('access_denied')
  })
})

import { beforeEach, describe, expect, it } from 'vitest'
import authorize from '../../server/routes/authorize.get'
import tokenRoute from '../../server/routes/token.post'
import login from '../../server/routes/api/auth/login.post'
import refresh from '../../server/routes/api/auth/refresh.post'
import accountKeysGet from '../../server/routes/api/account/api-keys.get'
import accountKeysPost from '../../server/routes/api/account/api-keys.post'
import center from '../../server/routes/api/account/center.get'
import accounts from '../../server/routes/api/admin/accounts/index.get'
import overview from '../../server/routes/api/admin/overview.get'
import { hashPassword } from '../../server/utils/crypto'
import { cookieFrom, createHarness, decodeJwt, pkcePair } from '../helpers/harness'

/**
 * The account center acts for the account behind the first-party cookie, whichever app the
 * session was created for; an app's own bearer token still cannot run it.
 */
const ROUTES = [
  { method: 'get' as const, path: '/authorize', handler: authorize },
  { method: 'post' as const, path: '/token', handler: tokenRoute },
  { method: 'post' as const, path: '/api/auth/login', handler: login },
  { method: 'post' as const, path: '/api/auth/refresh', handler: refresh },
  { method: 'get' as const, path: '/api/account/api-keys', handler: accountKeysGet },
  { method: 'post' as const, path: '/api/account/api-keys', handler: accountKeysPost },
  { method: 'get' as const, path: '/api/account/center', handler: center },
  { method: 'get' as const, path: '/api/admin/accounts', handler: accounts },
  { method: 'get' as const, path: '/api/admin/overview', handler: overview },
]

const PASSWORD = 'correct horse battery'
let h: Awaited<ReturnType<typeof createHarness>>

beforeEach(async () => {
  h = await createHarness(ROUTES, { DEFAULT_CLIENT_ID: 'acct-web', SUPER_ADMIN_EMAILS: 'boss@example.com' })
  const hash = await hashPassword(PASSWORD, 'pepper')
  h.db.sqlite.exec(`
    INSERT INTO tenants (id, name) VALUES ('t-platform', 'Platform'), ('t-queue', 'Queue');
    INSERT INTO clients (id, tenant_id, client_id, name, redirect_uris, grant_types, scope) VALUES
      ('c-acct', 't-platform', 'acct-web', 'Account', '["https://sso.test/"]', 'authorization_code pkce refresh_token', 'openid profile email'),
      ('c-queue', 't-queue', 'queue-admin', 'Queue', '["https://queue.test/cb"]', 'authorization_code pkce refresh_token', 'openid profile email');
    INSERT INTO permissions (id, tenant_id, action, resource) VALUES ('p-q', 't-queue', 'manage', 'queue');
    INSERT INTO roles (id, tenant_id, name) VALUES ('r-q', 't-queue', 'operator');
    INSERT INTO role_permissions (role_id, permission_id) VALUES ('r-q', 'p-q');
  `)
  for (const [id, email] of [['ga-user', 'user@example.com'], ['ga-boss', 'boss@example.com']]) {
    h.db.sqlite.prepare(`INSERT INTO global_accounts (id, email, password_hash, password_set) VALUES (?, ?, ?, 1)`).run(id, email, hash)
  }
  h.db.sqlite.exec(`
    INSERT INTO global_external_identities (id, global_account_id, provider, subject, email, email_verified)
      VALUES ('gei-boss', 'ga-boss', 'google', 'g-boss', 'boss@example.com', 1);
    INSERT INTO users (id, tenant_id, global_account_id, email) VALUES ('u-q', 't-queue', 'ga-user', 'user@example.com');
    INSERT INTO user_roles (id, user_id, role_id) VALUES ('ur-q', 'u-q', 'r-q');
  `)
})

/** Signs in through the queue app's login page: the cookie session belongs to queue-admin (tenant t-queue). */
const signInViaApp = async (email = 'user@example.com') => {
  const response = await h.request('/api/auth/login', { method: 'POST', json: { email, password: PASSWORD, client_id: 'queue-admin' } })
  expect(response.status).toBe(200)
  const body = (await response.json()) as { access_token: string; refresh_token: string }
  return { cookie: cookieFrom(response, 'sso_refresh_token'), appToken: body.access_token, appRefresh: body.refresh_token }
}

const cookieRefresh = async (cookie: string) => {
  const response = await h.request('/api/auth/refresh', { method: 'POST', cookie })
  expect(response.status).toBe(200)
  return { body: (await response.json()) as { access_token: string; refresh_token: string }, cookie: cookieFrom(response, 'sso_refresh_token') }
}

const claims = (jwt: string) => decodeJwt(jwt) as { aud: string; tid: string; gaid: string; sid: string; auth_time: number; sa?: boolean }

describe('account center after signing in through an app', () => {
  it('a cookie refresh yields an account-center token for the same account and keeps auth_time', async () => {
    const { cookie, appToken } = await signInViaApp()
    expect(claims(appToken)).toMatchObject({ aud: 'queue-admin', tid: 't-queue' })
    const appSession = claims(appToken).sid
    h.db.sqlite.prepare(`UPDATE sessions SET auth_time = auth_time - 120 WHERE id = ?`).run(appSession)
    const signedInAt = (h.db.sqlite.prepare(`SELECT auth_time FROM sessions WHERE id = ?`).get(appSession) as { auth_time: number }).auth_time

    const moved = await cookieRefresh(cookie)
    const access = claims(moved.body.access_token)
    expect(access).toMatchObject({ aud: 'acct-web', tid: 't-platform', gaid: 'ga-user', auth_time: signedInAt })
    expect(moved.cookie).toBeTruthy()
    expect(moved.cookie).not.toBe(cookie)
    // The browser's old app session is retired; the next cookie refresh is a plain rotation.
    expect((h.db.sqlite.prepare(`SELECT revoked_at FROM sessions WHERE id = ?`).get(appSession) as { revoked_at: number | null }).revoked_at).toBeTruthy()
    const again = await cookieRefresh(moved.cookie)
    expect(claims(again.body.access_token)).toMatchObject({ aud: 'acct-web', sid: access.sid })
    expect((h.db.sqlite.prepare(`SELECT count(*) AS n FROM audit_logs WHERE action = 'auth.refresh.account_center'`).get() as { n: number }).n).toBe(1)
  })

  it('the account page can list and create API keys with that token; the re-auth window uses the real sign-in time', async () => {
    const { cookie } = await signInViaApp()
    const token = (await cookieRefresh(cookie)).body.access_token
    expect((await h.request('/api/account/center', { bearer: token })).status).toBe(200)
    const list = await h.request('/api/account/api-keys', { bearer: token })
    expect(list.status).toBe(200)
    expect(((await list.json()) as { apps: Array<{ tenant_id: string }> }).apps.map((a) => a.tenant_id)).toEqual(['t-queue'])
    const created = await h.request('/api/account/api-keys', { method: 'POST', bearer: token, json: { action: 'create', tenant_id: 't-queue', name: 'cli', scopes: ['manage:queue'] } })
    expect(created.status).toBe(200)

    // Signed in 20 minutes ago through the app: moving the session does not reset the clock.
    const old = await signInViaApp()
    h.db.sqlite.exec(`UPDATE sessions SET auth_time = auth_time - 1200 WHERE revoked_at IS NULL AND client_id = 'c-queue'`)
    const staleToken = (await cookieRefresh(old.cookie)).body.access_token
    const stale = await h.request('/api/account/api-keys', { method: 'POST', bearer: staleToken, json: { action: 'create', tenant_id: 't-queue', name: 'late', scopes: ['manage:queue'] } })
    expect(stale.status).toBe(403)
  })

  it('a super admin who signed in through an app can open the admin console', async () => {
    const { cookie } = await signInViaApp('boss@example.com')
    const token = (await cookieRefresh(cookie)).body.access_token
    expect(claims(token)).toMatchObject({ aud: 'acct-web', sa: true })
    expect((await h.request('/api/admin/accounts', { bearer: token })).status).toBe(200)
    expect((await h.request('/api/admin/overview?tenant_id=t-queue', { bearer: token })).status).toBe(200)
  })

  it("an app's own bearer token still cannot use the account center", async () => {
    const boss = await signInViaApp('boss@example.com')
    expect((await h.request('/api/account/api-keys', { bearer: boss.appToken })).status).toBe(403)
    expect((await h.request('/api/admin/accounts', { bearer: boss.appToken })).status).toBe(403)
    expect((await h.request('/api/admin/overview?tenant_id=t-queue', { bearer: boss.appToken })).status).toBe(403)
  })

  it("an app's refresh token from /token, sent as the cookie, is not turned into an account-center token", async () => {
    // The super admin signs in at the account center, then the queue app runs the code flow.
    const login = await h.request('/api/auth/login', { method: 'POST', json: { email: 'boss@example.com', password: PASSWORD, client_id: 'acct-web' } })
    const cookie = cookieFrom(login, 'sso_refresh_token')
    const pkce = await pkcePair()
    const params = new URLSearchParams({
      response_type: 'code', client_id: 'queue-admin', redirect_uri: 'https://queue.test/cb', scope: 'openid profile email',
      code_challenge: pkce.challenge, code_challenge_method: 'S256', state: 'st',
    })
    const location = (await h.request(`/authorize?${params}`, { cookie })).headers.get('location') || ''
    const code = new URL(location).searchParams.get('code') || ''
    expect(code).toBeTruthy()
    const exchanged = await h.request('/token', {
      method: 'POST',
      form: { grant_type: 'authorization_code', code, redirect_uri: 'https://queue.test/cb', code_verifier: pkce.verifier, client_id: 'queue-admin' },
    })
    expect(exchanged.status).toBe(200)
    const app = (await exchanged.json()) as { access_token: string; refresh_token: string }
    expect(claims(app.access_token)).toMatchObject({ aud: 'queue-admin', sa: true })

    // The app replays its refresh token as the account center's cookie: refused, nothing minted.
    const replay = await h.request('/api/auth/refresh', { method: 'POST', cookie: `sso_refresh_token=${app.refresh_token}` })
    expect(replay.status).toBe(401)
    expect(replay.headers.get('set-cookie') || '').not.toContain('sso_refresh_token=')
    expect((h.db.sqlite.prepare(`SELECT count(*) AS n FROM sessions WHERE client_id = 'c-acct'`).get() as { n: number }).n).toBe(1)
    // Its own token stays unusable for the account center and the admin console.
    expect((await h.request('/api/account/api-keys', { bearer: app.access_token })).status).toBe(403)
    expect((await h.request('/api/admin/accounts', { bearer: app.access_token })).status).toBe(403)
    // And the app's session itself was not disturbed.
    const own = await h.request('/token', { method: 'POST', form: { grant_type: 'refresh_token', refresh_token: app.refresh_token, client_id: 'queue-admin' } })
    expect(own.status).toBe(200)
  })

  it('a refresh token sent in the body keeps its own client (native apps)', async () => {
    const { appRefresh } = await signInViaApp()
    const response = await h.request('/api/auth/refresh', { method: 'POST', json: { refresh_token: appRefresh } })
    expect(response.status).toBe(200)
    expect(claims(((await response.json()) as { access_token: string }).access_token)).toMatchObject({ aud: 'queue-admin', tid: 't-queue' })
  })

  it('a disabled account is not moved', async () => {
    const { cookie } = await signInViaApp()
    h.db.sqlite.exec(`UPDATE global_accounts SET status = 'disabled' WHERE id = 'ga-user'`)
    const response = await h.request('/api/auth/refresh', { method: 'POST', cookie })
    expect(response.status).toBe(403)
  })
})

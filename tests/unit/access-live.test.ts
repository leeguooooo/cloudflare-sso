import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import token from '../../server/routes/token.post'
import login from '../../server/routes/api/auth/login.post'
import refresh from '../../server/routes/api/auth/refresh.post'
import userinfo from '../../server/routes/userinfo.get'
import assign from '../../server/routes/api/access/assign.post'
import webhooksManage from '../../server/routes/api/admin/webhooks/index.post'
import { hashPassword } from '../../server/utils/crypto'
import { createHarness, decodeJwt } from '../helpers/harness'

/**
 * Permission changes reach a signed-in user without a new sign-in: every refresh and every
 * /userinfo call re-reads roles, permissions and super-admin status from the database.
 */
const ROUTES = [
  { method: 'post' as const, path: '/token', handler: token },
  { method: 'post' as const, path: '/api/auth/login', handler: login },
  { method: 'post' as const, path: '/api/auth/refresh', handler: refresh },
  { method: 'get' as const, path: '/userinfo', handler: userinfo },
  { method: 'post' as const, path: '/api/access/assign', handler: assign },
  { method: 'post' as const, path: '/api/admin/webhooks', handler: webhooksManage },
]

const PASSWORD = 'correct horse battery'
let h: Awaited<ReturnType<typeof createHarness>>
let sent: Array<{ url: string; body: string }> = []

beforeEach(async () => {
  sent = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.push({ url, body: String(init.body) })
    return new Response('{}', { status: 200 })
  })
  h = await createHarness(ROUTES, {
    DEFAULT_CLIENT_ID: 'acct-web',
    ADMIN_CLIENT_IDS: 'app-console',
    SUPER_ADMIN_EMAILS: 'boss@example.com',
    MFA_SECRET_KEY: 'test-key',
  })
  const hash = await hashPassword(PASSWORD, 'pepper')
  h.db.sqlite.exec(`
    INSERT INTO tenants (id, name) VALUES ('t-platform', 'Platform'), ('t-app', 'App');
    INSERT INTO clients (id, tenant_id, client_id, name, redirect_uris, grant_types, scope) VALUES
      ('c-acct', 't-platform', 'acct-web', 'Account', '["https://sso.test/"]', 'authorization_code pkce refresh_token', 'openid profile email'),
      ('c-app', 't-app', 'app-web', 'App', '["https://app.test/cb"]', 'authorization_code pkce refresh_token', 'openid profile email'),
      ('c-console', 't-app', 'app-console', 'App console', '["https://app.test/admin"]', 'authorization_code pkce refresh_token', 'openid profile email');
    INSERT INTO permissions (id, tenant_id, action, resource) VALUES ('p-write', 't-app', 'write', 'notes'), ('p-read', 't-app', 'read', 'notes');
    INSERT INTO roles (id, tenant_id, name) VALUES ('r-admin', 't-app', 'admin'), ('r-editor', 't-app', 'editor');
    INSERT INTO role_permissions (role_id, permission_id) VALUES ('r-editor', 'p-write');
  `)
  for (const [id, email] of [['ga-admin', 'appadmin@example.com'], ['ga-user', 'user@example.com'], ['ga-boss', 'boss@example.com']]) {
    h.db.sqlite.prepare(`INSERT INTO global_accounts (id, email, password_hash, password_set) VALUES (?, ?, ?, 1)`).run(id, email, hash)
  }
  h.db.sqlite.exec(`
    INSERT INTO global_external_identities (id, global_account_id, provider, subject, email, email_verified)
      VALUES ('gei-boss', 'ga-boss', 'google', 'g-boss', 'boss@example.com', 1);
    INSERT INTO users (id, tenant_id, global_account_id, email) VALUES
      ('u-admin', 't-app', 'ga-admin', 'appadmin@example.com'),
      ('u-user', 't-app', 'ga-user', 'user@example.com');
    INSERT INTO user_roles (id, user_id, role_id) VALUES ('ur-admin', 'u-admin', 'r-admin');
  `)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

type Tokens = { access_token: string; refresh_token: string }

const signIn = async (email: string, clientId: string): Promise<Tokens> => {
  const response = await h.request('/api/auth/login', { method: 'POST', json: { email, password: PASSWORD, client_id: clientId } })
  expect(response.status).toBe(200)
  return (await response.json()) as Tokens
}

const refreshed = async (tokens: Tokens, clientId = 'app-web'): Promise<Tokens> => {
  const response = await h.request('/token', { method: 'POST', form: { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId } })
  expect(response.status).toBe(200)
  return (await response.json()) as Tokens
}

const claims = (jwt: string) => decodeJwt(jwt) as { roles: string[]; perms: string[]; sa?: boolean }
const info = async (accessToken: string) =>
  (await (await h.request('/userinfo', { bearer: accessToken })).json()) as { roles: string[]; perms: string[]; sa?: boolean }

const setRole = async (admin: string, action: 'assign' | 'revoke', userId = 'u-user', roleId = 'r-editor') => {
  const response = await h.request('/api/access/assign', { method: 'POST', bearer: admin, json: { user_id: userId, role_id: roleId, action } })
  expect(response.status).toBe(200)
  return (await response.json()) as { success: boolean; changed: boolean }
}

describe('permission changes without a new sign-in', () => {
  it('a role granted after sign-in shows on the next refresh and at once in /userinfo; a revoked one disappears', async () => {
    const admin = (await signIn('appadmin@example.com', 'app-console')).access_token
    const user = await signIn('user@example.com', 'app-web')
    expect(claims(user.access_token).perms).toEqual([])

    expect(await setRole(admin, 'assign')).toEqual({ success: true, changed: true })
    // The access token already issued keeps its snapshot until it expires...
    expect(claims(user.access_token).roles).not.toContain('editor')
    // ...but /userinfo with that same token reflects the grant immediately,
    expect(await info(user.access_token)).toMatchObject({ roles: expect.arrayContaining(['editor']), perms: ['write:notes'] })
    // and so does the very next refresh.
    const afterGrant = await refreshed(user)
    expect(claims(afterGrant.access_token).roles).toEqual(expect.arrayContaining(['user', 'editor']))
    expect(claims(afterGrant.access_token).perms).toEqual(['write:notes'])

    expect(await setRole(admin, 'revoke')).toEqual({ success: true, changed: true })
    expect(await info(afterGrant.access_token)).toMatchObject({ roles: ['user'], perms: [] })
    // The cookie-based refresh endpoint recomputes too.
    const viaCookie = await h.request('/api/auth/refresh', { method: 'POST', cookie: `sso_refresh_token=${afterGrant.refresh_token}` })
    expect(viaCookie.status).toBe(200)
    const afterRevoke = claims(((await viaCookie.json()) as Tokens).access_token)
    expect(afterRevoke.roles).toEqual(['user'])
    expect(afterRevoke.perms).toEqual([])

    // Revoking again is a no-op.
    expect(await setRole(admin, 'revoke')).toEqual({ success: true, changed: false })
  })

  it('a permission added to a role the user already holds shows on the next refresh', async () => {
    const admin = (await signIn('appadmin@example.com', 'app-console')).access_token
    await setRole(admin, 'assign')
    const user = await signIn('user@example.com', 'app-web')
    expect(claims(user.access_token).perms).toEqual(['write:notes'])
    h.db.sqlite.exec(`INSERT INTO role_permissions (role_id, permission_id) VALUES ('r-editor', 'p-read')`)
    expect([...claims((await refreshed(user)).access_token).perms].sort()).toEqual(['read:notes', 'write:notes'])
  })

  it('super-admin status is re-derived on every refresh and /userinfo, both ways', async () => {
    const boss = await signIn('boss@example.com', 'app-web')
    expect(claims(boss.access_token).sa).toBe(true)

    ;(h.env as Record<string, unknown>).SUPER_ADMIN_EMAILS = ''
    expect((await info(boss.access_token)).sa).toBeUndefined()
    const demoted = await refreshed(boss)
    expect(claims(demoted.access_token).sa).toBeUndefined()
    expect(claims(demoted.access_token).roles).toEqual(['user'])

    ;(h.env as Record<string, unknown>).SUPER_ADMIN_EMAILS = 'boss@example.com'
    expect((await info(demoted.access_token)).roles).toContain('admin')
    const promoted = claims((await refreshed(demoted)).access_token)
    expect(promoted.sa).toBe(true)
    expect(promoted.perms).toEqual(expect.arrayContaining(['read:notes', 'write:notes', 'manage:users', 'manage:admin']))
  })

  it('emits access.changed {sub, tenant_id} to subscribed endpoints on grant and revoke', async () => {
    const admin = (await signIn('appadmin@example.com', 'app-console')).access_token
    const created = await h.request('/api/admin/webhooks', {
      method: 'POST',
      bearer: admin,
      json: { tenant_id: 't-app', action: 'create', url: 'https://hooks.app.test/sso', events: ['access.changed'] },
    })
    expect(created.status).toBe(200)

    await setRole(admin, 'assign')
    await setRole(admin, 'revoke')
    await setRole(admin, 'revoke') // no change, no event
    const events = sent.map((s) => JSON.parse(s.body) as { type: string; tenant_id: string; data: Record<string, unknown> })
    expect(events.map((e) => [e.type, e.data.change])).toEqual([
      ['access.changed', 'assign'],
      ['access.changed', 'revoke'],
    ])
    expect(events[0]).toMatchObject({ tenant_id: 't-app', data: { sub: 'u-user', tenant_id: 't-app', global_account_id: 'ga-user', role_id: 'r-editor' } })
  })
})

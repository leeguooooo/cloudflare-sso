import { beforeEach, describe, expect, it } from 'vitest'
import token from '../../server/routes/token.post'
import login from '../../server/routes/api/auth/login.post'
import refresh from '../../server/routes/api/auth/refresh.post'
import userinfo from '../../server/routes/userinfo.get'
import overview from '../../server/routes/api/admin/overview.get'
import accounts from '../../server/routes/api/admin/accounts/index.get'
import { hashPassword } from '../../server/utils/crypto'
import { cookieFrom, createHarness, decodeJwt } from '../helpers/harness'

const ROUTES = [
  { method: 'post' as const, path: '/token', handler: token },
  { method: 'post' as const, path: '/api/auth/login', handler: login },
  { method: 'post' as const, path: '/api/auth/refresh', handler: refresh },
  { method: 'get' as const, path: '/userinfo', handler: userinfo },
  { method: 'get' as const, path: '/api/admin/overview', handler: overview },
  { method: 'get' as const, path: '/api/admin/accounts', handler: accounts },
]

const PASSWORD = 'correct horse battery'
// Mixed case and spaces on purpose: matching is case-insensitive on both sides.
const SUPER_ADMIN_EMAILS = ' LeeGuooooo@gmail.com , boss@example.com,diff@example.com, mailproof@example.com'
let h: Awaited<ReturnType<typeof createHarness>>

beforeEach(async () => {
  h = await createHarness(ROUTES, { DEFAULT_CLIENT_ID: 'acct-web', ADMIN_CLIENT_IDS: 'app-console', SUPER_ADMIN_EMAILS })
  const hash = await hashPassword(PASSWORD, 'pepper')
  h.db.sqlite.exec(`
    INSERT INTO tenants (id, name) VALUES ('t-platform', 'Platform'), ('t-app', 'App'), ('t-other', 'Other');
    INSERT INTO clients (id, tenant_id, client_id, name, redirect_uris, grant_types, scope) VALUES
      ('c-acct', 't-platform', 'acct-web', 'Account', '["https://sso.test/"]', 'authorization_code pkce refresh_token', 'openid profile email'),
      ('c-app', 't-app', 'app-web', 'App', '["https://app.test/cb"]', 'authorization_code pkce refresh_token', 'openid profile email'),
      ('c-console', 't-app', 'app-console', 'App console', '["https://app.test/admin"]', 'authorization_code pkce refresh_token', 'openid profile email');
    INSERT INTO permissions (id, tenant_id, action, resource) VALUES
      ('p1', 't-app', 'read', 'notes'), ('p2', 't-app', 'write', 'notes'), ('p3', 't-app', 'delete', 'notes'),
      ('p-other', 't-other', 'read', 'other');
    INSERT INTO roles (id, tenant_id, name) VALUES ('r-app-admin', 't-app', 'admin');
    -- Created lazily in production (account-email.ts); the schema step tolerates it existing.
    ALTER TABLE global_accounts ADD COLUMN email_verified_at INTEGER;
  `)
  const accountsSeed: Array<[string, string, number | null]> = [
    ['ga-sa', 'Leeguooooo@Gmail.com', null],
    ['ga-normal', 'normal@example.com', 1700000000],
    ['ga-unverified', 'boss@example.com', null],
    ['ga-diff', 'diff@example.com', null],
    ['ga-mail', 'mailproof@example.com', 1700000000],
    ['ga-appadmin', 'appadmin@example.com', 1700000000],
  ]
  for (const [id, email, verifiedAt] of accountsSeed) {
    h.db.sqlite
      .prepare(`INSERT INTO global_accounts (id, email, password_hash, password_set, email_verified_at) VALUES (?, ?, ?, 1, ?)`)
      .run(id, email, hash, verifiedAt)
  }
  h.db.sqlite.exec(`
    INSERT INTO global_external_identities (id, global_account_id, provider, subject, email, email_verified) VALUES
      ('gei-sa', 'ga-sa', 'google', 'g-sa', 'leeguooooo@gmail.com', 1),
      ('gei-unverified', 'ga-unverified', 'github', 'gh-boss', 'boss@example.com', 0),
      ('gei-diff', 'ga-diff', 'google', 'g-diff', 'someone-else@example.com', 1);
    INSERT INTO users (id, tenant_id, global_account_id, email) VALUES ('u-appadmin', 't-app', 'ga-appadmin', 'appadmin@example.com');
    INSERT INTO user_roles (id, user_id, role_id) VALUES ('ur-appadmin', 'u-appadmin', 'r-app-admin');
  `)
})

type LoginResult = { access_token: string; id_token: string; refresh_token: string; cookie: string }

const signIn = async (email: string, clientId: string): Promise<LoginResult> => {
  const response = await h.request('/api/auth/login', { method: 'POST', json: { email, password: PASSWORD, client_id: clientId } })
  expect(response.status).toBe(200)
  const body = (await response.json()) as Omit<LoginResult, 'cookie'>
  return { ...body, cookie: cookieFrom(response, 'sso_refresh_token') }
}

const claims = (jwt: string) => decodeJwt(jwt) as { roles: string[]; perms?: string[]; sa?: boolean; tid: string; sub: string }

const ALL_APP_PERMS = ['read:notes', 'write:notes', 'delete:notes', 'manage:users', 'manage:admin']

const auditCount = (action: string) =>
  (h.db.sqlite.prepare(`SELECT count(*) AS n FROM audit_logs WHERE action = ?`).get(action) as { n: number }).n

describe('super admin tokens', () => {
  it('gives a verified super admin admin + every tenant permission in a tenant where they have no grants', async () => {
    const before = h.db.sqlite.prepare(`SELECT count(*) AS n FROM users WHERE tenant_id = 't-app' AND global_account_id = 'ga-sa'`).get() as { n: number }
    expect(before.n).toBe(0)

    const { access_token, id_token } = await signIn('leeguooooo@gmail.com', 'app-web')
    const access = claims(access_token)
    expect(access.tid).toBe('t-app')
    expect(access.sa).toBe(true)
    expect(access.roles).toEqual(expect.arrayContaining(['user', 'admin', 'super_admin']))
    expect([...(access.perms || [])].sort()).toEqual([...ALL_APP_PERMS].sort())
    // Never another tenant's permissions.
    expect(access.perms).not.toContain('read:other')

    const id = claims(id_token)
    expect(id.sa).toBe(true)
    expect(id.roles).toEqual(expect.arrayContaining(['admin', 'super_admin']))

    // Provisioned into the app's tenant on first sign-in, like anyone else; elevation is not stored.
    const user = h.db.sqlite.prepare(`SELECT id FROM users WHERE tenant_id = 't-app' AND global_account_id = 'ga-sa'`).get() as { id: string }
    expect(user.id).toBe(access.sub)
    const stored = h.db.sqlite
      .prepare(`SELECT r.name FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?`)
      .all(user.id) as Array<{ name: string }>
    expect(stored.map((r) => r.name)).toEqual(['user'])

    expect(auditCount('auth.super_admin')).toBe(1)
  })

  it('leaves a normal user with their own grants and no sa claim', async () => {
    const access = claims((await signIn('normal@example.com', 'app-web')).access_token)
    expect(access.roles).toEqual(['user'])
    expect(access.perms).toEqual([])
    expect(access.sa).toBeUndefined()
    expect(auditCount('auth.super_admin')).toBe(0)
  })

  it('does not elevate a listed email that is not proven', async () => {
    // Registered with the address, provider says it is not verified.
    const unverified = claims((await signIn('boss@example.com', 'app-web')).access_token)
    expect(unverified.sa).toBeUndefined()
    expect(unverified.roles).not.toContain('admin')
    // A provider verified a different address than the account's.
    const diff = claims((await signIn('diff@example.com', 'app-web')).access_token)
    expect(diff.sa).toBeUndefined()
    expect(diff.roles).not.toContain('admin')
    // Proven by the verification mail instead of a provider: elevated.
    const mail = claims((await signIn('mailproof@example.com', 'app-web')).access_token)
    expect(mail.sa).toBe(true)
  })

  it('does nothing when SUPER_ADMIN_EMAILS is unset', async () => {
    delete (h.env as Record<string, unknown>).SUPER_ADMIN_EMAILS
    const access = claims((await signIn('leeguooooo@gmail.com', 'app-web')).access_token)
    expect(access.sa).toBeUndefined()
    expect(access.roles).toEqual(['user'])
  })

  it('keeps the elevation across refreshes, logging it once per session', async () => {
    const first = await signIn('leeguooooo@gmail.com', 'app-web')
    const viaToken = await h.request('/token', {
      method: 'POST',
      form: { grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: 'app-web' },
    })
    expect(viaToken.status).toBe(200)
    const rotated = (await viaToken.json()) as { access_token: string; refresh_token: string }
    const access = claims(rotated.access_token)
    expect(access.sa).toBe(true)
    expect([...(access.perms || [])].sort()).toEqual([...ALL_APP_PERMS].sort())

    // The app's own refresh token goes in the body (as a cookie it is refused: an app session is not the browser's).
    const viaCookie = await h.request('/api/auth/refresh', { method: 'POST', json: { refresh_token: rotated.refresh_token } })
    expect(viaCookie.status).toBe(200)
    expect(claims(((await viaCookie.json()) as { access_token: string }).access_token).sa).toBe(true)

    expect(auditCount('auth.super_admin')).toBe(1)
  })

  it('/userinfo reports the same roles, perms and sa as the token', async () => {
    const { access_token } = await signIn('leeguooooo@gmail.com', 'app-web')
    const info = (await (await h.request('/userinfo', { bearer: access_token })).json()) as { roles: string[]; perms: string[]; sa?: boolean }
    const access = claims(access_token)
    expect(info.sa).toBe(true)
    expect([...info.roles].sort()).toEqual([...access.roles].sort())
    expect([...info.perms].sort()).toEqual([...(access.perms || [])].sort())
    expect(info.roles).toContain('admin')

    const normal = await signIn('normal@example.com', 'app-web')
    const normalInfo = (await (await h.request('/userinfo', { bearer: normal.access_token })).json()) as { roles: string[]; sa?: boolean }
    expect(normalInfo.roles).toEqual(['user'])
    expect(normalInfo.sa).toBeUndefined()
  })
})

describe('super admin in the admin console', () => {
  it('passes the platform admin guard and every tenant via the account center', async () => {
    const { access_token } = await signIn('leeguooooo@gmail.com', 'acct-web')
    expect((await h.request('/api/admin/accounts', { bearer: access_token })).status).toBe(200)
    expect((await h.request('/api/admin/overview?tenant_id=t-platform', { bearer: access_token })).status).toBe(200)
    expect((await h.request('/api/admin/overview?tenant_id=t-other', { bearer: access_token })).status).toBe(200)

    const normal = await signIn('normal@example.com', 'acct-web')
    expect((await h.request('/api/admin/accounts', { bearer: normal.access_token })).status).toBe(403)
    const unverified = await signIn('boss@example.com', 'acct-web')
    expect((await h.request('/api/admin/accounts', { bearer: unverified.access_token })).status).toBe(403)
  })

  it('crosses tenants from another admin client, where a tenant admin cannot', async () => {
    const sa = await signIn('leeguooooo@gmail.com', 'app-console')
    expect(claims(sa.access_token).tid).toBe('t-app')
    expect((await h.request('/api/admin/overview?tenant_id=t-other', { bearer: sa.access_token })).status).toBe(200)
    expect((await h.request('/api/admin/accounts', { bearer: sa.access_token })).status).toBe(200)

    const appAdmin = await signIn('appadmin@example.com', 'app-console')
    expect((await h.request('/api/admin/overview?tenant_id=t-app', { bearer: appAdmin.access_token })).status).toBe(200)
    expect((await h.request('/api/admin/overview?tenant_id=t-other', { bearer: appAdmin.access_token })).status).toBe(403)

    // Taken off the list: the cross-tenant pass is re-checked, so it stops at once.
    ;(h.env as Record<string, unknown>).SUPER_ADMIN_EMAILS = 'someone@example.com'
    expect((await h.request('/api/admin/overview?tenant_id=t-other', { bearer: sa.access_token })).status).toBe(403)
  })

  it('still needs an account-center (admin) client token', async () => {
    const { access_token } = await signIn('leeguooooo@gmail.com', 'app-web')
    expect(claims(access_token).roles).toContain('admin')
    expect((await h.request('/api/admin/accounts', { bearer: access_token })).status).toBe(403)
    expect((await h.request('/api/admin/overview?tenant_id=t-app', { bearer: access_token })).status).toBe(403)
  })
})

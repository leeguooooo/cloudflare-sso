import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import login from '../../server/routes/api/auth/login.post'
import bootstrap from '../../server/routes/api/admin/apps/bootstrap.post'
import { hashPassword } from '../../server/utils/crypto'
import {
  ManifestError,
  grantStatement,
  manifestStatements,
  normalizeManifest,
  renderStatement,
  toSqlScript,
} from '../../server/lib/app-manifest.mjs'
import { createHarness, decodeJwt } from '../helpers/harness'

const ROUTES = [
  { method: 'post' as const, path: '/api/auth/login', handler: login },
  { method: 'post' as const, path: '/api/admin/apps/bootstrap', handler: bootstrap },
]
const PASSWORD = 'correct horse battery'
const imageManifest = JSON.parse(readFileSync(new URL('../../apps/image.json', import.meta.url), 'utf8'))

let h: Awaited<ReturnType<typeof createHarness>>

beforeEach(async () => {
  h = await createHarness(ROUTES, { DEFAULT_CLIENT_ID: 'acct-web' })
  const hash = await hashPassword(PASSWORD, 'pepper')
  h.db.sqlite.exec(`
    INSERT INTO tenants (id, name) VALUES ('t-platform', 'Platform');
    INSERT INTO clients (id, tenant_id, client_id, name, redirect_uris, grant_types, scope)
      VALUES ('c-acct', 't-platform', 'acct-web', 'Account', '["https://sso.test/"]', 'authorization_code pkce refresh_token', 'openid profile email');
    INSERT INTO roles (id, tenant_id, name) VALUES ('r-platform-admin', 't-platform', 'admin');
  `)
  for (const [ga, email] of [['ga-root', 'root@example.com'], ['ga-ann', 'Ann@Example.com']]) {
    h.db.sqlite.prepare(`INSERT INTO global_accounts (id, email, password_hash) VALUES (?, ?, ?)`).run(ga, email, hash)
  }
  h.db.sqlite.exec(`
    INSERT INTO users (id, tenant_id, global_account_id, email) VALUES ('u-root', 't-platform', 'ga-root', 'root@example.com');
    INSERT INTO user_roles (id, user_id, role_id) VALUES ('ur1', 'u-root', 'r-platform-admin');
  `)
})

const TABLES = ['tenants', 'clients', 'roles', 'permissions', 'role_permissions', 'client_roles', 'user_roles', 'users']
const snapshot = () =>
  Object.fromEntries(TABLES.map((t) => [t, h.db.sqlite.prepare(`SELECT * FROM ${t} ORDER BY 1, 2`).all()]))

const runSql = (sql: string) => h.db.sqlite.exec(sql)

const login_ = async (email: string, clientId: string) => {
  const response = await h.request('/api/auth/login', { method: 'POST', json: { email, password: PASSWORD, client_id: clientId } })
  expect(response.status).toBe(200)
  return decodeJwt(((await response.json()) as { access_token: string }).access_token)
}

describe('normalizeManifest', () => {
  it('accepts apps/image.json and normalises grants and permissions', () => {
    const m = normalizeManifest(imageManifest)
    expect(m.tenant_id).toBe('tenant-image')
    expect(m.clients.map((c) => [c.client_id, c.grant_types])).toEqual([
      ['leeguoo-image-web', 'authorization_code pkce refresh_token'],
      ['leeguoo-image-extension', 'refresh_token urn:ietf:params:oauth:grant-type:device_code'],
    ])
    expect(m.roles.find((r) => r.name === 'admin')?.permissions).toEqual([
      { action: 'upload', resource: 'images' },
      { action: 'manage', resource: 'images' },
    ])
  })

  it.each([
    ['plain http off loopback', { redirect_uris: ['http://example.com/cb'] }, /plain http/],
    ['authorization_code without pkce', { grant_types: 'authorization_code refresh_token' }, /pkce/],
    ['unknown grant', { grant_types: ['client_credentials'] }, /unsupported grant/],
    ['confidential client', { client_secret: 'x' }, /public clients only/],
  ])('rejects a client with %s', (_label, patch, message) => {
    const input = { tenant_id: 't-x', tenant_name: 'X', clients: [{ client_id: 'x-web', name: 'X', redirect_uris: ['https://x.test/cb'], ...patch }] }
    expect(() => normalizeManifest(input)).toThrow(message)
  })

  it('rejects bad permissions, admins without an admin role and unknown fields', () => {
    const base = { tenant_id: 't-x', tenant_name: 'X', clients: [{ client_id: 'x-tv', name: 'X', grant_types: 'refresh_token' }] }
    expect(() => normalizeManifest({ ...base, roles: [{ name: 'a', permissions: ['images'] }] })).toThrow(ManifestError)
    expect(() => normalizeManifest({ ...base, admins: ['a@b.co'] })).toThrow(/role named "admin"/)
    expect(() => normalizeManifest({ ...base, tenant: 'oops' })).toThrow(/unknown manifest field/)
  })

  it('renders quotes safely', () => {
    expect(renderStatement({ sql: "SELECT ?, '?', ?", params: ["it's", null] })).toBe("SELECT 'it''s', '?', NULL")
  })
})

describe('manifest SQL', () => {
  it('registers apps/image.json and a second run changes nothing', () => {
    const sql = toSqlScript(manifestStatements(normalizeManifest(imageManifest)))
    runSql(sql)
    const first = snapshot()
    runSql(sql)
    expect(snapshot()).toEqual(first)
    expect(h.db.sqlite.prepare(`SELECT client_id, redirect_uris, grant_types, client_secret FROM clients WHERE tenant_id = 'tenant-image' ORDER BY client_id`).all()).toEqual([
      { client_id: 'leeguoo-image-extension', redirect_uris: '[]', grant_types: 'refresh_token urn:ietf:params:oauth:grant-type:device_code', client_secret: null },
      {
        client_id: 'leeguoo-image-web',
        redirect_uris: '["https://image.leeguoo.com/auth/callback","http://localhost:8799/auth/callback"]',
        grant_types: 'authorization_code pkce refresh_token',
        client_secret: null,
      },
    ])
    expect(h.db.sqlite.prepare(`SELECT count(*) AS n FROM client_roles cr JOIN roles r ON r.id = cr.role_id WHERE r.tenant_id = 'tenant-image'`).get()).toEqual({ n: 4 })
  })

  it('a new user gets no permissions; --grant gives them admin perms in the token, and only once', async () => {
    runSql(toSqlScript(manifestStatements(normalizeManifest(imageManifest))))
    const grant = toSqlScript([grantStatement('tenant-image', 'ann@example.com', 'admin')])

    runSql(grant) // no tenant user yet: inserts nothing
    expect(h.db.sqlite.prepare(`SELECT count(*) AS n FROM user_roles`).get()).toEqual({ n: 1 })

    const before = await login_('ann@example.com', 'leeguoo-image-web')
    // First sign-in provisions the tenant user with the lazily created, permission-less "user" role.
    expect(before).toMatchObject({ aud: 'leeguoo-image-web', tid: 'tenant-image', roles: ['user'], perms: [] })

    runSql(grant)
    runSql(grant)
    expect(h.db.sqlite.prepare(`SELECT count(*) AS n FROM user_roles`).get()).toEqual({ n: 3 })
    const after = await login_('ann@example.com', 'leeguoo-image-web')
    expect([...(after.roles as string[])].sort()).toEqual(['admin', 'user'])
    expect([...(after.perms as string[])].sort()).toEqual(['manage:images', 'upload:images'])
  })

  // The bootstrap seeds and the manifest describe the same rows: whichever runs second adds nothing,
  // even though bootstrap created its rows with random ids.
  const IPHONE_USE = {
    tenant_id: 'tenant-iphone-use',
    tenant_name: 'iphone-use',
    clients: [
      { client_id: 'leeguoo-iphone-use-ios', name: 'Phone Use Remote', redirect_uris: ['iphoneuse://oauth/callback'] },
      { client_id: 'leeguoo-iphone-use-cli', name: 'iphone-use (Mac)', redirect_uris: [], grant_types: 'refresh_token urn:ietf:params:oauth:grant-type:device_code' },
    ],
    roles: [
      { name: 'admin', description: 'Tenant admin role', permissions: ['manage:users', 'view:logs', 'view:analytics'] },
      { name: 'user', description: 'Default user role' },
    ],
    admins: ['root@example.com'],
  }
  const rootToken = async () => {
    const response = await h.request('/api/auth/login', { method: 'POST', json: { email: 'root@example.com', password: PASSWORD, client_id: 'acct-web' } })
    return ((await response.json()) as { access_token: string }).access_token
  }
  const withoutTimes = (snap: ReturnType<typeof snapshot>) =>
    JSON.parse(JSON.stringify(snap, (key, value) => (key === 'created_at' || key === 'updated_at' ? undefined : value)))

  it('adds nothing after the bootstrap endpoint registered the same app', async () => {
    const response = await h.request('/api/admin/apps/bootstrap', { method: 'POST', bearer: await rootToken(), json: { app_key: 'iphone-use' } })
    expect(response.status).toBe(200)
    const before = withoutTimes(snapshot())
    runSql(toSqlScript(manifestStatements(normalizeManifest(IPHONE_USE))))
    expect(withoutTimes(snapshot())).toEqual(before)
  })

  it('the bootstrap endpoint accepts an inline manifest and is idempotent', async () => {
    const token = await rootToken()
    const first = await h.request('/api/admin/apps/bootstrap', { method: 'POST', bearer: token, json: { manifest: imageManifest } })
    expect(first.status).toBe(200)
    expect(await first.json()).toMatchObject({ tenant_id: 'tenant-image', client_ids: ['leeguoo-image-web', 'leeguoo-image-extension'], default_roles: ['admin', 'uploader'] })
    const snap = withoutTimes(snapshot())
    const again = await h.request('/api/admin/apps/bootstrap', { method: 'POST', bearer: token, json: { manifest: imageManifest } })
    expect(again.status).toBe(200)
    expect(withoutTimes(snapshot())).toEqual(snap)
    // The script's SQL agrees with what the endpoint wrote.
    runSql(toSqlScript(manifestStatements(normalizeManifest(imageManifest))))
    expect(withoutTimes(snapshot())).toEqual(snap)

    const bad = await h.request('/api/admin/apps/bootstrap', { method: 'POST', bearer: token, json: { manifest: { ...imageManifest, tenant_id: 'tenant-other' } } })
    expect(bad.status).toBe(409)
    const invalid = await h.request('/api/admin/apps/bootstrap', { method: 'POST', bearer: token, json: { manifest: { tenant_id: 'x' } } })
    expect(invalid.status).toBe(400)
  })
})

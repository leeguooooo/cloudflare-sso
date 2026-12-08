import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import token from '../../server/routes/token.post'
import login from '../../server/routes/api/auth/login.post'
import accountKeysGet from '../../server/routes/api/account/api-keys.get'
import accountKeysPost from '../../server/routes/api/account/api-keys.post'
import adminKeysGet from '../../server/routes/api/admin/api-keys/index.get'
import adminKeysPost from '../../server/routes/api/admin/api-keys/index.post'
import introspect from '../../server/routes/api/keys/introspect.post'
import clientsManage from '../../server/routes/api/admin/clients.post'
import webhooksManage from '../../server/routes/api/admin/webhooks/index.post'
import { hashPassword } from '../../server/utils/crypto'
import { hashClientSecret } from '../../server/utils/client-auth'
import { createHarness } from '../helpers/harness'
import { keyApps } from '../../server/utils/api-key-account'
import { ownerAccess } from '../../server/utils/api-keys'
import type { H3Event } from 'h3'

const ROUTES = [
  { method: 'post' as const, path: '/token', handler: token },
  { method: 'post' as const, path: '/api/auth/login', handler: login },
  { method: 'get' as const, path: '/api/account/api-keys', handler: accountKeysGet },
  { method: 'post' as const, path: '/api/account/api-keys', handler: accountKeysPost },
  { method: 'get' as const, path: '/api/admin/api-keys', handler: adminKeysGet },
  { method: 'post' as const, path: '/api/admin/api-keys', handler: adminKeysPost },
  { method: 'post' as const, path: '/api/keys/introspect', handler: introspect },
  { method: 'post' as const, path: '/api/admin/clients', handler: clientsManage },
  { method: 'post' as const, path: '/api/admin/webhooks', handler: webhooksManage },
]

const PASSWORD = 'correct horse battery'
const IMG_SECRET = 'image-api-secret'
const OTHER_SECRET = 'other-api-secret'
let h: Awaited<ReturnType<typeof createHarness>>
let sent: Array<{ body: string }> = []

beforeEach(async () => {
  sent = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    sent.push({ body: String(init.body) })
    return new Response('{}', { status: 200 })
  })
  h = await createHarness(ROUTES, { DEFAULT_CLIENT_ID: 'acct-web', ADMIN_CLIENT_IDS: 'img-console', SUPER_ADMIN_EMAILS: 'boss@example.com', MFA_SECRET_KEY: 'k' })
  const hash = await hashPassword(PASSWORD, 'pepper')
  h.db.sqlite.exec(`
    INSERT INTO tenants (id, name) VALUES ('t-platform', 'Platform'), ('t-img', 'Image Host'), ('t-other', 'Other');
    INSERT INTO clients (id, tenant_id, client_id, name, redirect_uris, grant_types, scope) VALUES
      ('c-acct', 't-platform', 'acct-web', 'Account', '["https://sso.test/"]', 'authorization_code pkce refresh_token', 'openid profile email'),
      ('c-img-web', 't-img', 'img-web', 'Image web', '["https://img.test/cb"]', 'authorization_code pkce refresh_token', 'openid profile email'),
      ('c-img-console', 't-img', 'img-console', 'Image console', '["https://img.test/admin"]', 'authorization_code pkce refresh_token', 'openid profile email');
    INSERT INTO permissions (id, tenant_id, action, resource) VALUES
      ('p-up', 't-img', 'upload', 'images'), ('p-manage', 't-img', 'manage', 'images'), ('p-other', 't-other', 'read', 'other');
    INSERT INTO roles (id, tenant_id, name) VALUES ('r-uploader', 't-img', 'uploader'), ('r-img-admin', 't-img', 'admin');
    INSERT INTO role_permissions (role_id, permission_id) VALUES ('r-uploader', 'p-up'), ('r-img-admin', 'p-up'), ('r-img-admin', 'p-manage');
  `)
  const insertClient = h.db.sqlite.prepare(
    `INSERT INTO clients (id, tenant_id, client_id, client_secret, name, redirect_uris, grant_types, scope) VALUES (?, ?, ?, ?, ?, '[]', 'client_credentials', ?)`,
  )
  insertClient.run('c-img-api', 't-img', 'img-api', await hashClientSecret(IMG_SECRET), 'Image API', 'keys:introspect')
  insertClient.run('c-other-api', 't-other', 'other-api', await hashClientSecret(OTHER_SECRET), 'Other API', 'keys:introspect')
  insertClient.run('c-img-nointro', 't-img', 'img-nointro', await hashClientSecret('x-secret'), 'No introspect', 'billing:events.write')
  for (const [id, email] of [['ga-user', 'user@example.com'], ['ga-admin', 'imgadmin@example.com'], ['ga-boss', 'boss@example.com'], ['ga-none', 'none@example.com']]) {
    h.db.sqlite.prepare(`INSERT INTO global_accounts (id, email, password_hash, password_set) VALUES (?, ?, ?, 1)`).run(id, email, hash)
  }
  h.db.sqlite.exec(`
    INSERT INTO global_external_identities (id, global_account_id, provider, subject, email, email_verified) VALUES ('gei-boss', 'ga-boss', 'google', 'g-boss', 'boss@example.com', 1);
    INSERT INTO users (id, tenant_id, global_account_id, email) VALUES
      ('u-img-user', 't-img', 'ga-user', 'user@example.com'),
      ('u-img-admin', 't-img', 'ga-admin', 'imgadmin@example.com');
    INSERT INTO user_roles (id, user_id, role_id) VALUES ('ur-up', 'u-img-user', 'r-uploader'), ('ur-adm', 'u-img-admin', 'r-img-admin');
  `)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const signIn = async (email: string, clientId = 'acct-web') => {
  const response = await h.request('/api/auth/login', { method: 'POST', json: { email, password: PASSWORD, client_id: clientId } })
  expect(response.status).toBe(200)
  return ((await response.json()) as { access_token: string }).access_token
}

type Created = { key: string; api_key: { id: string; prefix: string; scopes: string[]; status: string } }

const createPersonal = async (bearer: string, body: Record<string, unknown>) => h.request('/api/account/api-keys', { method: 'POST', bearer, json: { action: 'create', ...body } })

const personalKey = async (email = 'user@example.com', body: Record<string, unknown> = { tenant_id: 't-img', name: 'uploader script', scopes: ['upload:images'] }) => {
  const response = await createPersonal(await signIn(email), body)
  expect(response.status).toBe(200)
  return (await response.json()) as Created
}

const basic = (id: string, secret: string) => ({ authorization: `Basic ${btoa(`${id}:${secret}`)}` })

const check = async (key: string, headers: Record<string, string> = basic('img-api', IMG_SECRET)) => {
  const response = await h.request('/api/keys/introspect', { method: 'POST', headers, json: { key } })
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

const keyRow = (id: string) => h.db.sqlite.prepare(`SELECT * FROM sso_api_keys WHERE id = ?`).get(id) as Record<string, unknown>

describe('personal API keys', () => {
  it('create → introspect active with the scopes; only a hash of the secret is stored', async () => {
    const { key, api_key } = await personalKey()
    expect(key).toMatch(/^lgk_[0-9A-Za-z]{16}_[0-9A-Za-z]{43}$/)
    expect(api_key.prefix).toBe(key.slice(0, 20))
    expect(api_key).not.toHaveProperty('secret_hash')
    const row = keyRow(api_key.id)
    const secret = key.split('_')[2]
    expect(String(row.secret_hash)).toMatch(/^sha256\$/)
    expect(JSON.stringify(row)).not.toContain(secret)

    const { status, body } = await check(key)
    expect(status).toBe(200)
    expect(body).toMatchObject({
      active: true,
      key_id: api_key.id,
      kind: 'personal',
      tenant_id: 't-img',
      client_id: null,
      sub: 'u-img-user',
      gaid: 'ga-user',
      perms: ['upload:images'],
      name: 'uploader script',
      expires_at: null,
    })
    const audit = h.db.sqlite.prepare(`SELECT payload_json FROM audit_logs WHERE action = 'api_key.create'`).get() as { payload_json: string }
    expect(audit.payload_json).not.toContain(secret)
  })

  it('lists the apps and current permissions; scopes must be held now', async () => {
    const bearer = await signIn('user@example.com')
    const list = (await (await h.request('/api/account/api-keys', { bearer })).json()) as { apps: Array<{ tenant_id: string; perms: string[] }> }
    expect(list.apps).toEqual([{ tenant_id: 't-img', name: 'Image Host', perms: ['upload:images'] }])
    expect((await createPersonal(bearer, { tenant_id: 't-img', name: 'x', scopes: ['manage:images'] })).status).toBe(403)
    expect((await createPersonal(bearer, { tenant_id: 't-other', name: 'x', scopes: ['read:other'] })).status).toBe(403)
    expect((await createPersonal(bearer, { tenant_id: 't-img', name: 'x', scopes: [] })).status).toBe(400)
    const none = (await (await h.request('/api/account/api-keys', { bearer: await signIn('none@example.com') })).json()) as { apps: unknown[] }
    expect(none.apps).toEqual([])
  })

  it('is managed only with an account-center token', async () => {
    const appToken = await signIn('user@example.com', 'img-web')
    expect((await h.request('/api/account/api-keys', { bearer: appToken })).status).toBe(403)
    expect((await createPersonal(appToken, { tenant_id: 't-img', name: 'x', scopes: ['upload:images'] })).status).toBe(403)
  })

  it('revoke → inactive, audited, api_key.revoked webhook; only the owner can revoke', async () => {
    const admin = await signIn('imgadmin@example.com', 'img-console')
    const hook = await h.request('/api/admin/webhooks', {
      method: 'POST',
      bearer: admin,
      json: { tenant_id: 't-img', action: 'create', url: 'https://hooks.img.test/sso', events: ['api_key.revoked'] },
    })
    expect(hook.status).toBe(200)
    const { key, api_key } = await personalKey()
    const bearer = await signIn('user@example.com')
    const revoked = await h.request('/api/account/api-keys', { method: 'POST', bearer, json: { action: 'revoke', id: api_key.id } })
    expect(revoked.status).toBe(200)
    expect(((await revoked.json()) as Created).api_key.status).toBe('revoked')
    expect(await check(key)).toEqual({ status: 200, body: { active: false } })
    expect((h.db.sqlite.prepare(`SELECT count(*) AS n FROM audit_logs WHERE action = 'api_key.revoke'`).get() as { n: number }).n).toBe(1)
    const events = sent.map((s) => JSON.parse(s.body) as { type: string; data: Record<string, unknown> })
    expect(events).toEqual([
      expect.objectContaining({ type: 'api_key.revoked', data: expect.objectContaining({ key_id: api_key.id, kind: 'personal', sub: 'u-img-user', global_account_id: 'ga-user' }) }),
    ])
    expect(JSON.stringify(events)).not.toContain(key.split('_')[2])
    // Someone else's key cannot be revoked from another account.
    const other = await personalKey()
    const stranger = await signIn('imgadmin@example.com')
    expect((await h.request('/api/account/api-keys', { method: 'POST', bearer: stranger, json: { action: 'revoke', id: other.api_key.id } })).status).toBe(404)
  })

  it("follows the owner's current access: role removed → perms shrink; account suspended → inactive", async () => {
    const { key } = await personalKey('imgadmin@example.com', { tenant_id: 't-img', name: 'ops', scopes: ['upload:images', 'manage:images'] })
    expect((await check(key)).body.perms).toEqual(['upload:images', 'manage:images'])
    h.db.sqlite.exec(`DELETE FROM user_roles WHERE id = 'ur-adm'; INSERT INTO user_roles (id, user_id, role_id) VALUES ('ur-adm2', 'u-img-admin', 'r-uploader')`)
    expect((await check(key)).body).toMatchObject({ active: true, perms: ['upload:images'] })
    h.db.sqlite.exec(`DELETE FROM user_roles WHERE user_id = 'u-img-admin'`)
    expect((await check(key)).body).toMatchObject({ active: true, perms: [] })
    h.db.sqlite.exec(`UPDATE global_accounts SET status = 'disabled' WHERE id = 'ga-admin'`)
    expect((await check(key)).body).toEqual({ active: false })
  })

  it('expires', async () => {
    const { key, api_key } = await personalKey('user@example.com', { tenant_id: 't-img', name: 'tmp', scopes: ['upload:images'], expires_in_days: 1 })
    expect((await check(key)).body.active).toBe(true)
    h.db.sqlite.prepare(`UPDATE sso_api_keys SET expires_at = ? WHERE id = ?`).run(Math.floor(Date.now() / 1000) - 1, api_key.id)
    expect((await check(key)).body).toEqual({ active: false })
  })

  it("carries the super admin's elevation, provisions the tenant user, and drops it when the account leaves the list", async () => {
    const { key } = await personalKey('boss@example.com', { tenant_id: 't-other', name: 'boss', scopes: ['read:other'] })
    const user = h.db.sqlite.prepare(`SELECT id FROM users WHERE tenant_id = 't-other' AND global_account_id = 'ga-boss'`).get() as { id: string }
    const checked = await check(key, basic('other-api', OTHER_SECRET))
    expect(checked.body).toMatchObject({ active: true, sub: user.id, perms: ['read:other'] })
    ;(h.env as Record<string, unknown>).SUPER_ADMIN_EMAILS = ''
    expect((await check(key, basic('other-api', OTHER_SECRET))).body).toMatchObject({ active: true, perms: [] })
  })
})

describe('introspection callers', () => {
  it("another tenant's caller and an unknown key get the same answer", async () => {
    const { key } = await personalKey()
    const wrongTenant = await check(key, basic('other-api', OTHER_SECRET))
    const unknown = await check(`lgk_${'A'.repeat(16)}_${'b'.repeat(43)}`)
    const wrongSecret = await check(key.slice(0, -1) + (key.endsWith('a') ? 'b' : 'a'))
    expect(wrongTenant).toEqual({ status: 200, body: { active: false } })
    expect(unknown).toEqual(wrongTenant)
    expect(wrongSecret).toEqual(wrongTenant)
    expect(await check('not-a-key')).toEqual(wrongTenant)
  })

  it('needs a confidential client with keys:introspect, or a service token carrying it', async () => {
    const { key } = await personalKey()
    expect((await check(key, basic('img-api', 'wrong'))).status).toBe(401)
    expect((await check(key, basic('img-web', ''))).status).toBe(401)
    expect((await check(key, basic('img-nointro', 'x-secret'))).status).toBe(401)
    expect((await check(key, {})).status).toBe(401)
    // Body credentials work as well as Basic.
    const viaBody = await h.request('/api/keys/introspect', { method: 'POST', json: { key, client_id: 'img-api', client_secret: IMG_SECRET } })
    expect(((await viaBody.json()) as { active: boolean }).active).toBe(true)

    const tokenResponse = await h.request('/token', { method: 'POST', headers: basic('img-api', IMG_SECRET), form: { grant_type: 'client_credentials', scope: 'keys:introspect' } })
    expect(tokenResponse.status).toBe(200)
    const service = ((await tokenResponse.json()) as { access_token: string }).access_token
    expect((await check(key, { authorization: `Bearer ${service}` })).body).toMatchObject({ active: true, perms: ['upload:images'] })
    // A user's token is not an app backend.
    expect((await check(key, { authorization: `Bearer ${await signIn('user@example.com', 'img-web')}` })).status).toBe(403)
  })

  it('rate-limits failed introspections per caller, never valid keys; successes do not count', async () => {
    const { key } = await personalKey()
    for (let i = 0; i < 5; i += 1) expect((await check(key)).body.active).toBe(true)
    const failures = () =>
      (h.db.sqlite.prepare(`SELECT count(*) AS n FROM rate_events WHERE bucket = 'keys_introspect_fail' AND key = 'img-api'`).get() as { n: number }).n
    expect(failures()).toBe(0)
    await check('nope')
    expect(failures()).toBe(1)
    const insert = h.db.sqlite.prepare(`INSERT INTO rate_events (bucket, key, created_at) VALUES ('keys_introspect_fail', 'img-api', ?)`)
    for (let i = 0; i < 99; i += 1) insert.run(Math.floor(Date.now() / 1000))
    expect((await check('nope')).status).toBe(429)
    // Junk sprayed through the app does not lock out a valid key.
    expect(await check(key)).toMatchObject({ status: 200, body: { active: true } })
    // Another app is not affected.
    expect((await check('nope', basic('other-api', OTHER_SECRET))).status).toBe(200)
  })

  it('a key bound to one app is inactive when checked for another app (for_client)', async () => {
    const { key } = await personalKey('user@example.com', { tenant_id: 't-img', name: 'web only', scopes: ['upload:images'], client_id: 'img-web' })
    const forClient = async (target?: string) =>
      (await h.request('/api/keys/introspect', { method: 'POST', headers: basic('img-api', IMG_SECRET), json: { key, ...(target ? { for_client: target } : {}) } })).json()
    expect(await forClient('img-web')).toMatchObject({ active: true, client_id: 'img-web' })
    expect(await forClient('img-console')).toEqual({ active: false })
    expect(await forClient()).toMatchObject({ active: true, client_id: 'img-web' })
  })

  it('works with a confidential client created through the admin clients API, as documented', async () => {
    const { key } = await personalKey()
    const admin = await signIn('imgadmin@example.com', 'img-console')
    const created = await h.request('/api/admin/clients', {
      method: 'POST',
      bearer: admin,
      json: { tenant_id: 't-img', client_id: 'img-backend', name: 'Image backend', grant_types: 'client_credentials', scope: 'keys:introspect', generate_secret: true },
    })
    expect(created.status).toBe(200)
    const { client_secret } = (await created.json()) as { client_secret: string }
    expect(client_secret).toBeTruthy()
    expect((await check(key, basic('img-backend', client_secret))).body).toMatchObject({ active: true, perms: ['upload:images'] })
  })

  it('writes last_used_at at most once an hour', async () => {
    const { key, api_key } = await personalKey()
    expect(keyRow(api_key.id).last_used_at).toBeNull()
    await check(key)
    const first = Number(keyRow(api_key.id).last_used_at)
    expect(first).toBeGreaterThan(0)
    h.db.sqlite.prepare(`UPDATE sso_api_keys SET last_used_at = ? WHERE id = ?`).run(first - 600, api_key.id)
    await check(key)
    expect(Number(keyRow(api_key.id).last_used_at)).toBe(first - 600)
    h.db.sqlite.prepare(`UPDATE sso_api_keys SET last_used_at = ? WHERE id = ?`).run(first - 4000, api_key.id)
    await check(key)
    expect(Number(keyRow(api_key.id).last_used_at)).toBeGreaterThanOrEqual(first)
  })
})

describe('admin console', () => {
  it('a tenant admin creates service keys, sees every key of the tenant and revokes any', async () => {
    const personal = await personalKey()
    const admin = await signIn('imgadmin@example.com', 'img-console')
    const bad = await h.request('/api/admin/api-keys', { method: 'POST', bearer: admin, json: { tenant_id: 't-img', action: 'create', name: 'ci', scopes: ['read:other'] } })
    expect(bad.status).toBe(400)
    const created = await h.request('/api/admin/api-keys', { method: 'POST', bearer: admin, json: { tenant_id: 't-img', action: 'create', name: 'ci', scopes: ['manage:images'] } })
    expect(created.status).toBe(200)
    const service = (await created.json()) as Created
    expect((await check(service.key)).body).toMatchObject({ active: true, kind: 'service', sub: null, gaid: null, perms: ['manage:images'] })

    const list = (await (await h.request('/api/admin/api-keys?tenant_id=t-img', { bearer: admin })).json()) as {
      keys: Array<Record<string, unknown>>
      permissions: string[]
    }
    expect(list.keys.map((k) => k.kind).sort()).toEqual(['personal', 'service'])
    expect(list.keys.find((k) => k.kind === 'personal')).toMatchObject({ owner_email: 'user@example.com' })
    expect(JSON.stringify(list)).not.toContain('sha256$')
    expect(list.permissions).toEqual(['manage:images', 'upload:images'])

    const revoke = await h.request('/api/admin/api-keys', { method: 'POST', bearer: admin, json: { tenant_id: 't-img', action: 'revoke', id: personal.api_key.id } })
    expect(revoke.status).toBe(200)
    expect((await check(personal.key)).body).toEqual({ active: false })
    // Not an admin of another tenant.
    expect((await h.request('/api/admin/api-keys?tenant_id=t-other', { bearer: admin })).status).toBe(403)
    // A normal user is not an admin.
    expect((await h.request('/api/admin/api-keys?tenant_id=t-img', { bearer: await signIn('user@example.com') })).status).toBe(403)
  })

  it('a super admin manages keys of every tenant', async () => {
    const boss = await signIn('boss@example.com')
    expect((await h.request('/api/admin/api-keys?tenant_id=t-other', { bearer: boss })).status).toBe(200)
    const created = await h.request('/api/admin/api-keys', { method: 'POST', bearer: boss, json: { tenant_id: 't-other', action: 'create', name: 'svc', scopes: ['read:other'] } })
    expect(created.status).toBe(200)
  })
})

describe('apps for personal keys', () => {
  const eventOf = () => ({ context: { cloudflare: { env: h.env } } }) as unknown as H3Event

  /** The per-tenant definition keyApps() must agree with. */
  const expected = async (globalAccountId: string) => {
    const tenants = h.db.sqlite.prepare(`SELECT id, name FROM tenants ORDER BY name`).all() as Array<{ id: string; name: string }>
    const apps = []
    for (const tenant of tenants) {
      const access = await ownerAccess(eventOf(), globalAccountId, tenant.id)
      if (access.active && access.perms.length) apps.push({ tenant_id: tenant.id, name: tenant.name, perms: [...access.perms].sort() })
    }
    return apps
  }

  it('matches ownerAccess for every kind of account', async () => {
    h.db.sqlite.exec(`
      INSERT INTO roles (id, tenant_id, name) VALUES ('r-other-reader', 't-other', 'reader');
      INSERT INTO role_permissions (role_id, permission_id) VALUES ('r-other-reader', 'p-other');
      INSERT INTO users (id, tenant_id, global_account_id, email, status) VALUES ('u-other-user', 't-other', 'ga-user', 'user@example.com', 'disabled');
      INSERT INTO user_roles (id, user_id, role_id) VALUES ('ur-other', 'u-other-user', 'r-other-reader');
      INSERT INTO user_roles (id, user_id, role_id, client_id) VALUES ('ur-client', 'u-img-user', 'r-img-admin', 'c-img-web');
      INSERT INTO users (id, tenant_id, global_account_id, email) VALUES ('u-boss-img', 't-img', 'ga-boss', 'boss@example.com');
      INSERT INTO user_roles (id, user_id, role_id) VALUES ('ur-boss', 'u-boss-img', 'r-uploader');
    `)
    for (const id of ['ga-user', 'ga-admin', 'ga-boss', 'ga-none']) {
      expect(await keyApps(eventOf(), id)).toEqual(await expected(id))
    }
    expect((await keyApps(eventOf(), 'ga-boss')).map((app) => app.tenant_id)).toEqual(['t-img', 't-other', 't-platform'])
    h.db.sqlite.exec(`UPDATE global_accounts SET status = 'disabled' WHERE id = 'ga-admin'`)
    expect(await keyApps(eventOf(), 'ga-admin')).toEqual([])
  })

  it('takes the same few queries however many tenants a super admin sees', async () => {
    const countQueries = async () => {
      const prepare = h.db.prepare.bind(h.db)
      let queries = 0
      h.db.prepare = ((sql: string) => {
        queries += 1
        return prepare(sql)
      }) as typeof h.db.prepare
      try {
        return { apps: await keyApps(eventOf(), 'ga-boss'), queries }
      } finally {
        h.db.prepare = prepare
      }
    }
    await countQueries() // the first call also creates lazily-added columns
    const few = await countQueries()
    const insertTenant = h.db.sqlite.prepare(`INSERT INTO tenants (id, name) VALUES (?, ?)`)
    const insertPerm = h.db.sqlite.prepare(`INSERT INTO permissions (id, tenant_id, action, resource) VALUES (?, ?, 'read', 'things')`)
    for (let i = 0; i < 12; i += 1) {
      insertTenant.run(`t-extra-${i}`, `Extra ${String(i).padStart(2, '0')}`)
      insertPerm.run(`p-extra-${i}`, `t-extra-${i}`)
    }
    const many = await countQueries()
    expect(few.apps).toHaveLength(3)
    expect(many.apps).toHaveLength(15)
    expect(many.queries).toBe(few.queries)
  })
})

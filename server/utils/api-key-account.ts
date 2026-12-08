import { createError, H3Event } from 'h3'
import { getDb } from './env'
import { adminClientIds } from './guard'
import { requireAccountUserContext } from './account'
import { isSuperAdminAccount } from './super-admin'

/**
 * The signed-in account for the API key pages. Only tokens of the account center (or another
 * admin client) qualify: a token an app holds must not be able to mint keys for other apps.
 */
export const requireKeyOwner = async (event: H3Event) => {
  const ctx = await requireAccountUserContext(event)
  if (!ctx.principal.aud || !adminClientIds(event).has(ctx.principal.aud)) {
    throw createError({ statusCode: 403, statusMessage: 'Manage API keys from the account center' })
  }
  const account = ctx.globalAccount
  if (!account?.id || account.status !== 'active') throw createError({ statusCode: 403, statusMessage: 'Account unavailable' })
  return { ctx, account }
}

/**
 * Apps (tenants) the account can make personal keys for, with the permissions it holds there
 * now: every tenant it has signed in to, and every tenant for a super admin.
 *
 * Same answer as ownerAccess() per tenant (tenant-wide roles, no client), but in a fixed number
 * of queries: per-tenant calls cost 7–8 sequential D1 round trips each, which took ~10 s for a
 * super admin with a dozen tenants.
 */
export const keyApps = async (event: H3Event, globalAccountId: string) => {
  const db = getDb(event)
  const [account, superAdmin, userRows, grantRows] = await Promise.all([
    db.prepare(`SELECT status FROM global_accounts WHERE id = ?`).bind(globalAccountId).first<{ status?: string | null }>(),
    isSuperAdminAccount(event, globalAccountId),
    db
      .prepare(`SELECT u.tenant_id, u.status, t.name FROM users u JOIN tenants t ON t.id = u.tenant_id WHERE u.global_account_id = ?`)
      .bind(globalAccountId)
      .all<{ tenant_id: string; status?: string | null; name: string }>(),
    // Tenant-wide roles only (client_id IS NULL), as ownerAccess() without a client.
    db
      .prepare(
        `SELECT DISTINCT u.tenant_id, p.action || ':' || p.resource AS name
         FROM users u
         JOIN user_roles ur ON ur.user_id = u.id AND ur.client_id IS NULL
         JOIN roles r ON r.id = ur.role_id AND r.tenant_id = u.tenant_id
         JOIN role_permissions rp ON rp.role_id = r.id
         JOIN permissions p ON p.id = rp.permission_id
         WHERE u.global_account_id = ?`,
      )
      .bind(globalAccountId)
      .all<{ tenant_id: string; name: string }>(),
  ])
  if (!account || (account.status || 'active') !== 'active') return []

  const perms = new Map<string, Set<string>>()
  const add = (tenantId: string, name: string) => {
    if (!perms.has(tenantId)) perms.set(tenantId, new Set())
    perms.get(tenantId)!.add(name)
  }
  for (const row of grantRows.results || []) add(row.tenant_id, row.name)

  const users = new Map((userRows.results || []).map((row) => [row.tenant_id, row]))
  let tenants = (userRows.results || []).map((row) => ({ id: row.tenant_id, name: row.name }))
  if (superAdmin) {
    const [allTenants, allPerms] = await Promise.all([
      db.prepare(`SELECT id, name FROM tenants`).all<{ id: string; name: string }>(),
      db.prepare(`SELECT tenant_id, action || ':' || resource AS name FROM permissions`).all<{ tenant_id: string; name: string }>(),
    ])
    tenants = allTenants.results || []
    for (const row of allPerms.results || []) add(row.tenant_id, row.name)
    for (const tenant of tenants) {
      add(tenant.id, 'manage:users')
      add(tenant.id, 'manage:admin')
    }
  }

  return tenants
    .filter((tenant) => (users.get(tenant.id)?.status || 'active') === 'active')
    .map((tenant) => ({ tenant_id: tenant.id, name: tenant.name, perms: [...(perms.get(tenant.id) || [])].sort() }))
    .filter((app) => app.perms.length)
    .sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0))
}

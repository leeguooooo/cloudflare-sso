import { createError, H3Event } from 'h3'
import { getDb } from './env'
import { adminClientIds } from './guard'
import { requireAccountUserContext } from './account'
import { isSuperAdminAccount } from './super-admin'
import { ownerAccess } from './api-keys'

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
 */
export const keyApps = async (event: H3Event, globalAccountId: string) => {
  const db = getDb(event)
  const superAdmin = await isSuperAdminAccount(event, globalAccountId)
  const tenants =
    (
      await db
        .prepare(
          superAdmin
            ? `SELECT id, name FROM tenants ORDER BY name`
            : `SELECT t.id, t.name FROM tenants t JOIN users u ON u.tenant_id = t.id WHERE u.global_account_id = ? ORDER BY t.name`,
        )
        .bind(...(superAdmin ? [] : [globalAccountId]))
        .all<{ id: string; name: string }>()
    ).results || []
  const apps = []
  for (const tenant of tenants) {
    const access = await ownerAccess(event, globalAccountId, tenant.id)
    if (access.active && access.perms.length) apps.push({ tenant_id: tenant.id, name: tenant.name, perms: access.perms.sort() })
  }
  return apps
}

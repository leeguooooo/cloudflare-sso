import { H3Event } from 'h3'
import { getDb, getEnv } from './env'
import { accountEmailVerified } from './account-email'

/**
 * Super admins: global accounts listed in SUPER_ADMIN_EMAILS are admins of every tenant.
 *
 * An account qualifies only while all of these hold:
 * - its current email (global_accounts.email, case-insensitive) is in SUPER_ADMIN_EMAILS;
 * - that email is proven (accountEmailVerified): clicked a verification link, or a linked
 *   Google / GitHub / Apple identity vouches for that same address. Registration never verifies
 *   email, so an account that merely registered with the address does not qualify;
 * - the account is active.
 *
 * Unset or empty SUPER_ADMIN_EMAILS costs nothing: no query runs and nobody is elevated.
 */
export const SUPER_ADMIN_ROLES = ['admin', 'super_admin'] as const
const SUPER_ADMIN_PERMS = ['manage:users', 'manage:admin'] as const

export const superAdminEmails = (event: H3Event) =>
  new Set(
    (getEnv(event).SUPER_ADMIN_EMAILS || '')
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  )

export const isSuperAdminAccount = async (event: H3Event, globalAccountId: string | null | undefined) => {
  if (!globalAccountId) return false
  const emails = superAdminEmails(event)
  if (!emails.size) return false
  const row = await getDb(event)
    .prepare(`SELECT email, status FROM global_accounts WHERE id = ?`)
    .bind(globalAccountId)
    .first<{ email: string; status?: string | null }>()
  if (!row || (row.status || 'active') !== 'active') return false
  if (!emails.has(String(row.email || '').trim().toLowerCase())) return false
  return accountEmailVerified(event, globalAccountId)
}

/** Every permission defined in the tenant, as `action:resource`. */
export const tenantPermissionNames = async (event: H3Event, tenantId: string) => {
  const rows = await getDb(event)
    .prepare(`SELECT action || ':' || resource AS name FROM permissions WHERE tenant_id = ?`)
    .bind(tenantId)
    .all<{ name: string }>()
  return (rows.results || []).map((row) => row.name)
}

export type EffectiveGrants = { roles: string[]; perms: string[]; superAdmin: boolean }

/**
 * Roles and permissions a user's tokens and /userinfo carry: what the tenant granted, plus, for a
 * super admin, the admin and super_admin roles and every permission the tenant defines.
 */
export const effectiveGrants = async (
  event: H3Event,
  user: { id: string; tenant_id: string; global_account_id?: string | null },
  roles: string[],
  perms: string[],
): Promise<EffectiveGrants> => {
  if (!superAdminEmails(event).size) return { roles, perms, superAdmin: false }
  let globalAccountId = user.global_account_id
  if (globalAccountId === undefined) {
    const row = await getDb(event)
      .prepare(`SELECT global_account_id FROM users WHERE id = ?`)
      .bind(user.id)
      .first<{ global_account_id?: string | null }>()
    globalAccountId = row?.global_account_id
  }
  if (!(await isSuperAdminAccount(event, globalAccountId))) return { roles, perms, superAdmin: false }
  const all = await tenantPermissionNames(event, user.tenant_id)
  return {
    roles: Array.from(new Set([...roles, ...SUPER_ADMIN_ROLES])),
    perms: Array.from(new Set([...perms, ...all, ...SUPER_ADMIN_PERMS])),
    superAdmin: true,
  }
}

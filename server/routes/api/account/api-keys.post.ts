import { createError, defineEventHandler, readBody, setResponseHeader } from 'h3'
import { getDb } from '../../../utils/env'
import { requireRecentAuth } from '../../../utils/sign-in-methods'
import { provisionTenantUserForGlobalAccount } from '../../../utils/identity'
import {
  assertTenantClient,
  auditKeyCreated,
  ensureApiKeySchema,
  insertApiKey,
  MAX_KEYS_PER_OWNER_TENANT,
  normalizeExpiry,
  normalizeKeyName,
  normalizeScopes,
  ownerAccess,
  publicApiKey,
  revokeApiKey,
  type ApiKeyRow,
} from '../../../utils/api-keys'
import { requireKeyOwner } from '../../../utils/api-key-account'

/**
 * POST /api/account/api-keys { action, ... } — personal keys.
 * - `create { tenant_id, name, scopes, client_id?, expires_in_days? }` → `{ key, api_key }`; the key is shown once.
 *   Scopes must be permissions the account holds in that tenant now; needs a sign-in within 15 minutes.
 * - `revoke { id }`
 */
export default defineEventHandler(async (event) => {
  const { ctx, account } = await requireKeyOwner(event)
  const body = ((await readBody(event).catch(() => ({}))) || {}) as Record<string, unknown>
  setResponseHeader(event, 'cache-control', 'no-store')
  await ensureApiKeySchema(event)
  const db = getDb(event)

  if (body.action === 'create') {
    await requireRecentAuth(event, ctx)
    const tenantId = String(body.tenant_id || '').trim()
    if (!tenantId) throw createError({ statusCode: 400, statusMessage: 'tenant_id required' })
    const name = normalizeKeyName(body.name)
    const scopes = normalizeScopes(body.scopes)
    const clientId = await assertTenantClient(event, tenantId, body.client_id)
    const expiresAt = normalizeExpiry(body.expires_in_days)

    const access = await ownerAccess(event, account.id, tenantId, clientId)
    if (!access.active) throw createError({ statusCode: 403, statusMessage: 'You have no access to this app' })
    const denied = scopes.filter((s) => !access.perms.includes(s))
    if (denied.length) throw createError({ statusCode: 403, statusMessage: `You do not hold: ${denied.join(' ')}` })

    const count = await db
      .prepare(`SELECT count(*) AS n FROM sso_api_keys WHERE owner_global_account_id = ? AND tenant_id = ? AND revoked_at IS NULL`)
      .bind(account.id, tenantId)
      .first<{ n: number }>()
    if (Number(count?.n || 0) >= MAX_KEYS_PER_OWNER_TENANT) {
      throw createError({ statusCode: 400, statusMessage: `At most ${MAX_KEYS_PER_OWNER_TENANT} active keys per app` })
    }
    // A super admin may not have signed in to the app yet: give the key a tenant user (`sub`).
    if (!access.userId) {
      await provisionTenantUserForGlobalAccount(event, { tenantId, globalAccountId: account.id, email: account.email, locale: account.locale || 'en' })
    }

    const created = await insertApiKey(event, {
      tenantId,
      clientId,
      kind: 'personal',
      ownerGlobalAccountId: account.id,
      name,
      scopes,
      createdBy: account.id,
      expiresAt,
    })
    await auditKeyCreated(event, created.row, ctx.user.id)
    return { key: created.key, api_key: publicApiKey(created.row) }
  }

  if (body.action === 'revoke') {
    const row = await db
      .prepare(`SELECT * FROM sso_api_keys WHERE id = ? AND owner_global_account_id = ? AND kind = 'personal'`)
      .bind(String(body.id || ''), account.id)
      .first<ApiKeyRow>()
    if (!row) throw createError({ statusCode: 404, statusMessage: 'Key not found' })
    await revokeApiKey(event, row, { userId: ctx.user.id, globalAccountId: account.id })
    const after = await db.prepare(`SELECT * FROM sso_api_keys WHERE id = ?`).bind(row.id).first<ApiKeyRow>()
    return { api_key: publicApiKey(after!) }
  }

  throw createError({ statusCode: 400, statusMessage: 'action must be create or revoke' })
})

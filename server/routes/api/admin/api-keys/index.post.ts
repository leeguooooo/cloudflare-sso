import { createError, defineEventHandler, readBody, setResponseHeader } from 'h3'
import { getDb } from '../../../../utils/env'
import { requireTenantAdmin } from '../../../../utils/guard'
import {
  assertTenantClient,
  auditKeyCreated,
  ensureApiKeySchema,
  insertApiKey,
  normalizeExpiry,
  normalizeKeyName,
  normalizeScopes,
  publicApiKey,
  revokeApiKey,
  type ApiKeyRow,
} from '../../../../utils/api-keys'
import { tenantPermissionNames } from '../../../../utils/super-admin'

/**
 * POST /api/admin/api-keys { tenant_id, action, ... } — tenant admins (super admins: any tenant).
 * - `create { name, scopes, client_id?, expires_in_days? }`: a service key (no owner) → `{ key, api_key }`, shown once.
 *   Scopes must be permissions defined in the tenant.
 * - `revoke { id }`: any key of the tenant, personal or service.
 */
export default defineEventHandler(async (event) => {
  const body = ((await readBody(event).catch(() => ({}))) || {}) as Record<string, unknown>
  const tenantId = String(body.tenant_id || '').trim()
  const principal = await requireTenantAdmin(event, tenantId)
  setResponseHeader(event, 'cache-control', 'no-store')
  await ensureApiKeySchema(event)
  const db = getDb(event)
  const actorGaid = typeof principal.payload.gaid === 'string' ? principal.payload.gaid : null

  if (body.action === 'create') {
    const name = normalizeKeyName(body.name)
    const scopes = normalizeScopes(body.scopes)
    const defined = await tenantPermissionNames(event, tenantId)
    const unknown = scopes.filter((s) => !defined.includes(s))
    if (unknown.length) throw createError({ statusCode: 400, statusMessage: `Not a permission of this tenant: ${unknown.join(' ')}` })
    const clientId = await assertTenantClient(event, tenantId, body.client_id)
    const created = await insertApiKey(event, {
      tenantId,
      clientId,
      kind: 'service',
      ownerGlobalAccountId: null,
      name,
      scopes,
      createdBy: actorGaid || principal.sub,
      expiresAt: normalizeExpiry(body.expires_in_days),
    })
    await auditKeyCreated(event, created.row, principal.sub)
    return { key: created.key, api_key: publicApiKey(created.row) }
  }

  if (body.action === 'revoke') {
    const row = await db.prepare(`SELECT * FROM sso_api_keys WHERE id = ? AND tenant_id = ?`).bind(String(body.id || ''), tenantId).first<ApiKeyRow>()
    if (!row) throw createError({ statusCode: 404, statusMessage: 'Key not found' })
    await revokeApiKey(event, row, { userId: principal.sub, globalAccountId: actorGaid })
    const after = await db.prepare(`SELECT * FROM sso_api_keys WHERE id = ?`).bind(row.id).first<ApiKeyRow>()
    return { api_key: publicApiKey(after!) }
  }

  throw createError({ statusCode: 400, statusMessage: 'action must be create or revoke' })
})

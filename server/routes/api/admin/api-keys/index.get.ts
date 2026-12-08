import { defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { getDb } from '../../../../utils/env'
import { requireTenantAdmin } from '../../../../utils/guard'
import { ensureApiKeySchema, publicApiKey, type ApiKeyRow } from '../../../../utils/api-keys'
import { tenantPermissionNames } from '../../../../utils/super-admin'

/** GET /api/admin/api-keys?tenant_id= — every key of the tenant (personal and service, no secrets), its permissions and apps. */
export default defineEventHandler(async (event) => {
  const tenantId = String(getQuery(event).tenant_id || '')
  await requireTenantAdmin(event, tenantId)
  setResponseHeader(event, 'cache-control', 'no-store')
  await ensureApiKeySchema(event)
  const db = getDb(event)
  const rows =
    (
      await db
        .prepare(
          `SELECT k.*, ga.email AS owner_email FROM sso_api_keys k
           LEFT JOIN global_accounts ga ON ga.id = k.owner_global_account_id
           WHERE k.tenant_id = ? ORDER BY k.revoked_at IS NOT NULL, k.created_at DESC LIMIT 500`,
        )
        .bind(tenantId)
        .all<ApiKeyRow & { owner_email: string | null }>()
    ).results || []
  const clients =
    (await db.prepare(`SELECT client_id, name FROM clients WHERE tenant_id = ? ORDER BY name`).bind(tenantId).all<{ client_id: string; name: string }>())
      .results || []
  return { keys: rows.map(publicApiKey), permissions: (await tenantPermissionNames(event, tenantId)).sort(), clients }
})

import { defineEventHandler, setResponseHeader } from 'h3'
import { getDb } from '../../../utils/env'
import { ensureApiKeySchema, publicApiKey, type ApiKeyRow } from '../../../utils/api-keys'
import { keyApps, requireKeyOwner } from '../../../utils/api-key-account'

/** GET /api/account/api-keys — the account's personal keys (no secrets) and the apps it can make keys for. */
export default defineEventHandler(async (event) => {
  const { account } = await requireKeyOwner(event)
  setResponseHeader(event, 'cache-control', 'no-store')
  await ensureApiKeySchema(event)
  const [keyRows, apps] = await Promise.all([
    getDb(event)
      .prepare(
        `SELECT k.*, t.name AS tenant_name FROM sso_api_keys k LEFT JOIN tenants t ON t.id = k.tenant_id
         WHERE k.owner_global_account_id = ? AND k.kind = 'personal' ORDER BY k.created_at DESC`,
      )
      .bind(account.id)
      .all<ApiKeyRow & { tenant_name: string | null }>(),
    keyApps(event, account.id),
  ])
  return { keys: (keyRows.results || []).map(publicApiKey), apps }
})

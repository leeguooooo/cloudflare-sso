import { createError, defineEventHandler, getRequestHeader, readBody, setResponseHeader } from 'h3'
import { getDb } from '../../../utils/env'
import { requireUserOrServiceScope } from '../../../utils/guard'
import { verifyClientSecret } from '../../../utils/client-auth'
import { readClientCredentials } from '../../../utils/oauth-error'
import { countRateEvents, recordRateEvent, requestIp } from '../../../utils/rate-limit'
import { introspectApiKey } from '../../../utils/api-keys'

export const INTROSPECT_SCOPE = 'keys:introspect'
const WINDOW_SECONDS = 10 * 60
/** Inactive answers that look like guessing, per calling app. */
const MAX_KEY_FAILURES = 100
/** Bad client credentials, per IP. */
const MAX_AUTH_FAILURES = 30

/**
 * Who is asking: an app's backend, never a browser. Either a client_credentials token carrying
 * `keys:introspect`, or the confidential client's id + secret (HTTP Basic or form/JSON body)
 * when that client's scope lists `keys:introspect`.
 */
const authenticateCaller = async (event: Parameters<typeof requestIp>[0], body: Record<string, unknown>) => {
  const auth = getRequestHeader(event, 'authorization') || ''
  if (auth.startsWith('Bearer ')) {
    const principal = await requireUserOrServiceScope(event, INTROSPECT_SCOPE)
    if (!principal.clientOnly) throw createError({ statusCode: 403, statusMessage: 'A service token is required' })
    return { tenantId: principal.tid, clientId: String(principal.payload.client_id || principal.aud || '') }
  }

  const ip = requestIp(event) || 'unknown'
  if ((await countRateEvents(event, 'keys_introspect_auth', ip, WINDOW_SECONDS)) >= MAX_AUTH_FAILURES) {
    setResponseHeader(event, 'retry-after', String(WINDOW_SECONDS))
    throw createError({ statusCode: 429, statusMessage: 'Too many failed requests, try again later' })
  }
  const { clientId, clientSecret } = readClientCredentials(auth, body)
  const client = clientId
    ? await getDb(event)
        .prepare(`SELECT tenant_id, client_secret, scope, COALESCE(status, 'active') AS status FROM clients WHERE client_id = ?`)
        .bind(clientId)
        .first<{ tenant_id: string; client_secret: string | null; scope: string | null; status: string }>()
    : null
  const ok =
    client &&
    client.client_secret &&
    client.status === 'active' &&
    (await verifyClientSecret(clientSecret, client.client_secret)) &&
    (client.scope || '').split(/[\s,]+/).includes(INTROSPECT_SCOPE)
  if (!ok || !client || !clientId) {
    await recordRateEvent(event, 'keys_introspect_auth', ip)
    throw createError({ statusCode: 401, statusMessage: 'invalid_client' })
  }
  return { tenantId: client.tenant_id, clientId }
}

/**
 * POST /api/keys/introspect { key, for_client? } — an app's backend checks an API key a caller presented.
 * `for_client` (public client_id of the app the key is being used on): a key bound to another client
 * of the tenant is then inactive. Without it the app compares `client_id` itself.
 * `{ active: false }` for anything unusable (unknown, wrong secret, revoked, expired, another
 * tenant's key, owner without access), with no reason. Otherwise
 * `{ active: true, key_id, kind, tenant_id, client_id, sub, gaid, perms, scopes, name, expires_at }`;
 * `perms` is what the key may do now. Cache an answer for at most 60 s.
 */
export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'no-store')
  const body = ((await readBody(event).catch(() => ({}))) || {}) as Record<string, unknown>
  const caller = await authenticateCaller(event, body)

  const forClient = typeof body.for_client === 'string' && body.for_client.trim() ? body.for_client.trim() : null
  const { result, failure } = await introspectApiKey(event, body.key, caller.tenantId, requestIp(event) || '', forClient)
  // Only bad keys are limited, and only after the lookup: someone spraying junk keys through an
  // app must not lock out the valid keys that app checks.
  if (failure) {
    if ((await countRateEvents(event, 'keys_introspect_fail', caller.clientId, WINDOW_SECONDS)) >= MAX_KEY_FAILURES) {
      setResponseHeader(event, 'retry-after', String(WINDOW_SECONDS))
      throw createError({ statusCode: 429, statusMessage: 'Too many invalid keys, try again later' })
    }
    await recordRateEvent(event, 'keys_introspect_fail', caller.clientId)
  }
  return result
})

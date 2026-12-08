import { createError, defineEventHandler, getCookie, H3Event, readBody, setCookie } from 'h3'
import { getDb } from '../../../utils/env'
import { assertUserActive, getSessionByRefreshToken, issueTokens, rotateSession, type RefreshSession } from '../../../utils/auth'
import { getUserRolesForClient } from '../../../utils/access'
import { ensureClientManagementSchema, provisionTenantUserForGlobalAccount } from '../../../utils/identity'
import { writeAuditLog } from '../../../utils/audit'
import { adminClientIds } from '../../../utils/guard'
import { resolveDefaultClientId } from '../../../utils/default-client'

const setSessionCookie = (event: H3Event, refreshToken: string, expiresAt: number) =>
  setCookie(event, 'sso_refresh_token', refreshToken, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    expires: new Date(expiresAt * 1000),
  })

/**
 * The account center's own pages refresh through the first-party cookie, but that cookie holds
 * whatever session the user last signed in with, often an app's (signing in through an app's
 * login page, or since /authorize carries sessions across tenants). Its tokens would be for that
 * app and refused by the account center. So a cookie session of a non-admin client is moved to
 * the account center: same global account, its user in the account center's tenant, a new
 * session keeping the original auth_time (re-auth windows still count from the real sign-in),
 * and the old browser session revoked. Apps hold their own sessions from /token, unaffected.
 * Only sessions opened by our own sign-in pages qualify (sessions.browser): a refresh token an
 * app got from /token or a native sign-in, sent here as a cookie, must not become an
 * account-center token.
 */
const moveToAccountCenter = async (event: H3Event, session: RefreshSession, fromClientId: string) => {
  const db = getDb(event)
  const target = await db
    .prepare(`SELECT id, client_id, tenant_id, scope, COALESCE(status, 'active') AS status FROM clients WHERE client_id = ?`)
    .bind(resolveDefaultClientId(event))
    .first<{ id: string; client_id: string; tenant_id: string; scope: string; status: string }>()
  if (!target || target.status !== 'active') throw createError({ statusCode: 500, statusMessage: 'Account center client not configured' })

  await assertUserActive(event, session.user_id)
  const account = await db
    .prepare(`SELECT ga.id, ga.email, ga.locale FROM users u JOIN global_accounts ga ON ga.id = u.global_account_id WHERE u.id = ?`)
    .bind(session.user_id)
    .first<{ id: string; email: string; locale?: string | null }>()
  if (!account) throw createError({ statusCode: 401, statusMessage: 'Session has no account' })
  const provisioned = await provisionTenantUserForGlobalAccount(event, {
    tenantId: target.tenant_id,
    globalAccountId: account.id,
    email: account.email,
    locale: account.locale || 'en',
  })
  await assertUserActive(event, provisioned.user.id)

  // Retire the old session first, compare-and-swap like a rotation, so two tabs cannot both move it.
  const retired = await db
    .prepare(`UPDATE sessions SET revoked_at = strftime('%s', 'now') WHERE id = ? AND refresh_token_hash = ? AND revoked_at IS NULL`)
    .bind(session.id, session.refresh_token_hash)
    .run()
  if (!retired.meta?.changes) throw createError({ statusCode: 401, statusMessage: 'Invalid refresh token' })

  const roles = await getUserRolesForClient(event, provisioned.user.id, target.tenant_id, target.id)
  const scope = target.scope || 'openid profile email'
  const tokens = await issueTokens(event, provisioned.user, target, scope, {
    roles,
    authTime: Number(session.auth_time || session.created_at || 0) || undefined,
    browser: true,
  })
  setSessionCookie(event, tokens.refreshToken, tokens.refreshTokenExpiresAt)

  await writeAuditLog(event, {
    tenantId: target.tenant_id,
    userId: provisioned.user.id,
    action: 'auth.refresh.account_center',
    payload: { from_client_id: fromClientId, from_session_id: session.id, session_id: tokens.sessionId, global_account_id: account.id },
  })

  return {
    token_type: 'Bearer',
    access_token: tokens.accessToken,
    id_token: tokens.idToken,
    refresh_token: tokens.refreshToken,
    expires_in: tokens.accessTokenExpiresIn,
    scope,
  }
}

export default defineEventHandler(async (event) => {
  // A cookie-only refresh may have no body at all (readBody resolves undefined then).
  const body = ((await readBody(event).catch(() => ({}))) || {}) as { refresh_token?: string }
  const fromCookie = !body.refresh_token
  const refreshToken = body.refresh_token || getCookie(event, 'sso_refresh_token')
  if (!refreshToken) throw createError({ statusCode: 400, statusMessage: 'refresh_token required' })

  const session = await getSessionByRefreshToken(event, refreshToken)
  if (!session) throw createError({ statusCode: 401, statusMessage: 'Invalid refresh token' })

  const db = getDb(event)
  await ensureClientManagementSchema(event)
  const client = await db
    .prepare(`SELECT id, client_id, scope, status FROM clients WHERE id = ?`)
    .bind(session.client_id)
    .first<{ id: string; client_id: string; scope: string; status?: string }>()
  if (!client) throw createError({ statusCode: 400, statusMessage: 'Client not found for session' })
  if ((client.status || 'active') !== 'active') {
    throw createError({ statusCode: 403, statusMessage: 'Client disabled' })
  }

  // A refresh token sent in the body keeps its own client (native apps); the cookie serves the account center.
  if (fromCookie && !adminClientIds(event).has(client.client_id)) {
    if (session.browser) return moveToAccountCenter(event, session, client.client_id)
    // An app's session (or one from before sessions were marked): no account-center token from it.
    throw createError({ statusCode: 401, statusMessage: 'Sign in again' })
  }

  await assertUserActive(event, session.user_id)
  const user = await db
    .prepare(`SELECT id, email, locale, tenant_id, global_account_id FROM users WHERE id = ?`)
    .bind(session.user_id)
    .first<{ id: string; email: string; locale?: string; tenant_id: string; global_account_id?: string | null }>()
  if (!user) throw createError({ statusCode: 404, statusMessage: 'User not found' })

  const roles = await getUserRolesForClient(event, user.id, user.tenant_id, client.id)
  const tokens = await rotateSession(event, session, user, client, roles)

  setSessionCookie(event, tokens.refreshToken, tokens.refreshTokenExpiresAt)

  await writeAuditLog(event, {
    tenantId: user.tenant_id,
    userId: user.id,
    action: 'auth.refresh',
    payload: { client_id: client.client_id, session_id: session.id },
  })

  return {
    token_type: 'Bearer',
    access_token: tokens.accessToken,
    id_token: tokens.idToken,
    refresh_token: tokens.refreshToken,
    expires_in: tokens.accessTokenExpiresIn,
    scope: tokens.scope,
  }
})

import { createError, H3Event } from 'h3'
import { getDb } from './env'
import { hashToken, nowInSeconds } from './crypto'
import { oncePerDb } from './schema-once'
import { timingSafeEqual } from './oauth-error'
import { getUserRolesForClient, flattenPermissions } from './access'
import { effectiveGrants, isSuperAdminAccount, tenantPermissionNames } from './super-admin'
import { writeAuditLog } from './audit'
import { emitTenantEvent } from './webhooks'

/**
 * API keys: long-lived credentials for scripts and tools, verified by an app's backend through
 * POST /api/keys/introspect.
 *
 * Format `lgk_<id>_<secret>`: id is 16 base62 characters (the row id, safe to show), secret is
 * 43 base62 characters (~256 bits). Only SHA-256 of the secret is stored; the full key is shown
 * once, at creation.
 *
 * Two kinds, both bound to one tenant (app):
 * - personal: owned by a global account. What it can do is its scopes ∩ the owner's CURRENT
 *   permissions in the tenant (roles, super-admin elevation), so a removed role, a suspended
 *   account or a revoked key takes effect on the next introspection.
 * - service: created by a tenant admin, no owner; its scopes as granted.
 *
 * The table is `sso_api_keys`: `api_keys` in the shared database belongs to another app.
 */
export const KEY_PREFIX = 'lgk_'
const ID_LENGTH = 16
const SECRET_LENGTH = 43
const KEY_PATTERN = /^lgk_([0-9A-Za-z]{16})_([0-9A-Za-z]{43})$/
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
/** last_used_at is written at most this often per key (each write is a D1 write). */
export const LAST_USED_RESOLUTION_SECONDS = 3600
export const MAX_KEYS_PER_OWNER_TENANT = 20
const PERM_PATTERN = /^[^:\s]+:[^\s]+$/

export type ApiKeyRow = {
  id: string
  tenant_id: string
  client_id: string | null
  kind: 'personal' | 'service'
  owner_global_account_id: string | null
  name: string
  prefix: string
  secret_hash: string
  scopes: string
  created_by: string | null
  created_at: number
  expires_at: number | null
  revoked_at: number | null
  revoked_by: string | null
  last_used_at: number | null
  last_used_ip: string | null
}

const apiKeySchema = oncePerDb(async (db) => {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS sso_api_keys (
         id TEXT PRIMARY KEY,
         tenant_id TEXT NOT NULL,
         client_id TEXT,
         kind TEXT NOT NULL CHECK (kind IN ('personal', 'service')),
         owner_global_account_id TEXT,
         name TEXT NOT NULL,
         prefix TEXT NOT NULL,
         secret_hash TEXT NOT NULL,
         scopes TEXT NOT NULL DEFAULT '[]',
         created_by TEXT,
         created_at INTEGER NOT NULL,
         expires_at INTEGER,
         revoked_at INTEGER,
         revoked_by TEXT,
         last_used_at INTEGER,
         last_used_ip TEXT
       )`,
    )
    .run()
  await db.prepare(`CREATE INDEX IF NOT EXISTS idx_sso_api_keys_tenant ON sso_api_keys (tenant_id, created_at)`).run()
  await db.prepare(`CREATE INDEX IF NOT EXISTS idx_sso_api_keys_owner ON sso_api_keys (owner_global_account_id, tenant_id)`).run()
})

export const ensureApiKeySchema = (event: H3Event) => apiKeySchema(getDb(event))

/** Uniform base62 from rejection sampling (bytes >= 248 are dropped so every character is equally likely). */
const base62 = (length: number) => {
  let out = ''
  while (out.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(length * 2))) {
      if (byte < 248 && out.length < length) out += BASE62[byte % 62]
    }
  }
  return out
}

const hashSecret = async (secret: string) => `sha256$${await hashToken(secret)}`

export const generateApiKey = async () => {
  const id = base62(ID_LENGTH)
  const secret = base62(SECRET_LENGTH)
  return { id, key: `${KEY_PREFIX}${id}_${secret}`, prefix: `${KEY_PREFIX}${id}`, secretHash: await hashSecret(secret) }
}

export const parseApiKey = (raw: unknown) => {
  const match = typeof raw === 'string' ? KEY_PATTERN.exec(raw.trim()) : null
  return match ? { id: match[1], secret: match[2] } : null
}

export const parseScopes = (value: string | null | undefined): string[] => {
  try {
    const parsed = JSON.parse(value || '[]')
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === 'string') : []
  } catch {
    return []
  }
}

/** A clean, de-duplicated list of `action:resource` strings, or a 400. */
export const normalizeScopes = (input: unknown) => {
  if (!Array.isArray(input) || !input.length) throw createError({ statusCode: 400, statusMessage: 'scopes must be a non-empty list of permissions' })
  const scopes = Array.from(new Set(input.map((s) => String(s).trim()).filter(Boolean)))
  const bad = scopes.filter((s) => !PERM_PATTERN.test(s))
  if (bad.length || !scopes.length) throw createError({ statusCode: 400, statusMessage: `Invalid scope: ${bad.join(' ')}` })
  return scopes
}

export const normalizeExpiry = (days: unknown) => {
  if (days === undefined || days === null || days === '') return null
  const n = Number(days)
  if (!Number.isFinite(n) || n < 1 || n > 3650) throw createError({ statusCode: 400, statusMessage: 'expires_in_days must be 1-3650' })
  return nowInSeconds() + Math.round(n) * 86400
}

/** Public view of a key: never the hash. */
export const publicApiKey = (row: ApiKeyRow & { owner_email?: string | null; tenant_name?: string | null }) => ({
  id: row.id,
  tenant_id: row.tenant_id,
  tenant_name: row.tenant_name ?? undefined,
  client_id: row.client_id,
  kind: row.kind,
  owner_global_account_id: row.owner_global_account_id,
  owner_email: row.owner_email ?? undefined,
  name: row.name,
  prefix: row.prefix,
  scopes: parseScopes(row.scopes),
  created_at: row.created_at,
  expires_at: row.expires_at,
  revoked_at: row.revoked_at,
  last_used_at: row.last_used_at,
  status: row.revoked_at ? 'revoked' : row.expires_at && row.expires_at <= nowInSeconds() ? 'expired' : 'active',
})

const internalClientId = async (event: H3Event, tenantId: string, clientId: string | null | undefined) => {
  if (!clientId) return undefined
  const row = await getDb(event)
    .prepare(`SELECT id FROM clients WHERE client_id = ? AND tenant_id = ?`)
    .bind(clientId, tenantId)
    .first<{ id: string }>()
  return row?.id || null
}

/** A client (public client_id) of the tenant, or a 400. */
export const assertTenantClient = async (event: H3Event, tenantId: string, clientId: unknown) => {
  if (clientId === undefined || clientId === null || clientId === '') return null
  const id = String(clientId).trim()
  if (!(await internalClientId(event, tenantId, id))) throw createError({ statusCode: 400, statusMessage: 'client_id is not an app of this tenant' })
  return id
}

export type OwnerAccess = { active: boolean; userId: string | null; perms: string[] }

/**
 * What the account may do in the tenant right now: its tenant user's roles (tenant-wide, plus
 * the client's when the key is bound to one) and super-admin elevation. A super admin who never
 * signed in to the app has no tenant user yet but still holds every permission there.
 */
export const ownerAccess = async (event: H3Event, globalAccountId: string, tenantId: string, clientId?: string | null): Promise<OwnerAccess> => {
  const db = getDb(event)
  const account = await db.prepare(`SELECT status FROM global_accounts WHERE id = ?`).bind(globalAccountId).first<{ status?: string | null }>()
  if (!account || (account.status || 'active') !== 'active') return { active: false, userId: null, perms: [] }
  const user = await db
    .prepare(`SELECT id, status FROM users WHERE tenant_id = ? AND global_account_id = ?`)
    .bind(tenantId, globalAccountId)
    .first<{ id: string; status?: string | null }>()
  if (!user) {
    if (!(await isSuperAdminAccount(event, globalAccountId))) return { active: false, userId: null, perms: [] }
    return { active: true, userId: null, perms: [...(await tenantPermissionNames(event, tenantId)), 'manage:users', 'manage:admin'] }
  }
  if ((user.status || 'active') !== 'active') return { active: false, userId: user.id, perms: [] }
  const client = await internalClientId(event, tenantId, clientId)
  if (client === null) return { active: false, userId: user.id, perms: [] }
  const roles = await getUserRolesForClient(event, user.id, tenantId, client)
  const grants = await effectiveGrants(
    event,
    { id: user.id, tenant_id: tenantId, global_account_id: globalAccountId },
    roles.map((r) => r.name),
    flattenPermissions(roles),
  )
  return { active: true, userId: user.id, perms: grants.perms }
}

export type Introspection =
  | { active: false }
  | {
      active: true
      key_id: string
      kind: 'personal' | 'service'
      tenant_id: string
      client_id: string | null
      sub: string | null
      gaid: string | null
      perms: string[]
      scopes: string[]
      name: string
      expires_at: number | null
    }

/**
 * Checks a presented key for a caller of `tenantId`. `failure` marks answers that look like
 * guessing (malformed, unknown, wrong secret, another tenant's key) for the rate limiter; a
 * revoked or expired key is inactive but not suspicious.
 */
export const introspectApiKey = async (
  event: H3Event,
  raw: unknown,
  tenantId: string,
  ip: string,
  forClient: string | null = null,
): Promise<{ result: Introspection; failure: boolean }> => {
  const inactive = (failure: boolean) => ({ result: { active: false } as const, failure })
  const parsed = parseApiKey(raw)
  if (!parsed) return inactive(true)
  await ensureApiKeySchema(event)
  const db = getDb(event)
  const row = await db.prepare(`SELECT * FROM sso_api_keys WHERE id = ?`).bind(parsed.id).first<ApiKeyRow>()
  // Hash even when the id is unknown, so timing does not tell which ids exist.
  const presented = await hashSecret(parsed.secret)
  if (!row || !(await timingSafeEqual(presented, row.secret_hash))) return inactive(true)
  if (row.tenant_id !== tenantId) return inactive(true)
  const now = nowInSeconds()
  if (row.revoked_at || (row.expires_at && row.expires_at <= now)) return inactive(false)
  // A key bound to one app is not valid on another app of the tenant.
  if (row.client_id && forClient && row.client_id !== forClient) return inactive(false)

  const scopes = parseScopes(row.scopes)
  let perms = scopes
  let sub: string | null = null
  if (row.kind === 'personal') {
    if (!row.owner_global_account_id) return inactive(false)
    const owner = await ownerAccess(event, row.owner_global_account_id, row.tenant_id, row.client_id)
    if (!owner.active) return inactive(false)
    perms = scopes.filter((s) => owner.perms.includes(s))
    sub = owner.userId
  }

  if (!row.last_used_at || row.last_used_at < now - LAST_USED_RESOLUTION_SECONDS) {
    await db
      .prepare(`UPDATE sso_api_keys SET last_used_at = ?, last_used_ip = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)`)
      .bind(now, ip || null, row.id, now - LAST_USED_RESOLUTION_SECONDS)
      .run()
  }

  return {
    result: {
      active: true,
      key_id: row.id,
      kind: row.kind,
      tenant_id: row.tenant_id,
      client_id: row.client_id,
      sub,
      gaid: row.owner_global_account_id,
      perms,
      scopes,
      name: row.name,
      expires_at: row.expires_at,
    },
    failure: false,
  }
}

export const insertApiKey = async (
  event: H3Event,
  input: { tenantId: string; clientId: string | null; kind: 'personal' | 'service'; ownerGlobalAccountId: string | null; name: string; scopes: string[]; createdBy: string; expiresAt: number | null },
) => {
  await ensureApiKeySchema(event)
  const generated = await generateApiKey()
  const now = nowInSeconds()
  await getDb(event)
    .prepare(
      `INSERT INTO sso_api_keys (id, tenant_id, client_id, kind, owner_global_account_id, name, prefix, secret_hash, scopes, created_by, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      generated.id,
      input.tenantId,
      input.clientId,
      input.kind,
      input.ownerGlobalAccountId,
      input.name,
      generated.prefix,
      generated.secretHash,
      JSON.stringify(input.scopes),
      input.createdBy,
      now,
      input.expiresAt,
    )
    .run()
  const row = await getDb(event).prepare(`SELECT * FROM sso_api_keys WHERE id = ?`).bind(generated.id).first<ApiKeyRow>()
  return { key: generated.key, row: row! }
}

export const normalizeKeyName = (name: unknown) => {
  const value = String(name || '').trim().slice(0, 60)
  if (!value) throw createError({ statusCode: 400, statusMessage: 'name required' })
  return value
}

/** Audits a new key (never the key itself). */
export const auditKeyCreated = (event: H3Event, row: ApiKeyRow, actorUserId: string | null) =>
  writeAuditLog(event, {
    tenantId: row.tenant_id,
    userId: actorUserId,
    action: 'api_key.create',
    payload: { key_id: row.id, kind: row.kind, client_id: row.client_id, owner_global_account_id: row.owner_global_account_id, scopes: parseScopes(row.scopes), expires_at: row.expires_at },
  })

/** Revokes a key once (idempotent), audits it and tells the tenant's webhooks (`api_key.revoked`). */
export const revokeApiKey = async (event: H3Event, row: ApiKeyRow, actor: { userId: string | null; globalAccountId?: string | null }) => {
  if (row.revoked_at) return false
  const now = nowInSeconds()
  const result = await getDb(event)
    .prepare(`UPDATE sso_api_keys SET revoked_at = ?, revoked_by = ? WHERE id = ? AND revoked_at IS NULL`)
    .bind(now, actor.globalAccountId || actor.userId || null, row.id)
    .run()
  if (!Number(result.meta?.changes || 0)) return false
  await writeAuditLog(event, {
    tenantId: row.tenant_id,
    userId: actor.userId,
    action: 'api_key.revoke',
    payload: { key_id: row.id, kind: row.kind, owner_global_account_id: row.owner_global_account_id },
  })
  const owner = row.owner_global_account_id
    ? await getDb(event)
        .prepare(`SELECT id FROM users WHERE tenant_id = ? AND global_account_id = ?`)
        .bind(row.tenant_id, row.owner_global_account_id)
        .first<{ id: string }>()
    : null
  await emitTenantEvent(event, {
    tenantId: row.tenant_id,
    type: 'api_key.revoked',
    data: { key_id: row.id, kind: row.kind, client_id: row.client_id, sub: owner?.id || null, global_account_id: row.owner_global_account_id },
  })
  return true
}

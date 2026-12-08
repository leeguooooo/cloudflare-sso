import { createError, defineEventHandler, readBody } from 'h3'
import type { H3Event } from 'h3'
import { getDb } from '../../../../utils/env'
import { writeAuditLog } from '../../../../utils/audit'
import { requirePlatformAdmin } from '../../../../utils/guard'
import {
  ensureClientManagementSchema,
  ensureGlobalIdentitySchema,
  ensureTenantExists,
  findUserById,
  provisionTenantUserForGlobalAccount,
} from '../../../../utils/identity'
import { DEVICE_CODE_GRANT } from '../../../../utils/device'
import { ManifestError, manifestStatements, normalizeManifest } from '../../../../lib/app-manifest.mjs'
import type { AppManifestInput } from '../../../../lib/app-manifest.mjs'

type BootstrapBody = {
  app_key?: string
  app_keys?: string[]
  /** An app manifest (same format as apps/*.json, see docs/APP_ONBOARDING.md) instead of a built-in app key. */
  manifest?: AppManifestInput
}

type ClientSeed = {
  client_id: string
  name: string
  redirect_uris: string[]
  /** Space separated; defaults to DEFAULT_GRANT_TYPES. */
  grant_types?: string
}

const DEFAULT_GRANT_TYPES = 'authorization_code pkce refresh_token'

type AppSeed = {
  tenantId: string
  tenantName: string
  clients: ClientSeed[]
}

const APP_SEEDS: Record<string, AppSeed> = {
  blog: {
    tenantId: 'tenant-blog',
    tenantName: 'Blog Tenant',
    clients: [
      {
        client_id: 'blog-web',
        name: 'Blog Web',
        redirect_uris: ['http://localhost:4321/auth/callback'],
      },
    ],
  },
  paste: {
    tenantId: 'tenant-paste',
    tenantName: 'Paste Tenant',
    clients: [
      {
        client_id: 'paste-web',
        name: 'Paste Web',
        redirect_uris: ['http://localhost:5173/auth/callback'],
      },
      {
        client_id: 'paste-macos',
        name: 'Paste macOS',
        redirect_uris: ['paste://oauth/callback'],
      },
    ],
  },
  misonote: {
    tenantId: 'tenant-misonote',
    tenantName: 'Misonote Tenant',
    clients: [
      {
        client_id: 'misonote-app-web',
        name: 'Misonote App Web',
        redirect_uris: ['http://localhost:3000/auth/callback', 'https://app.misonote.com/auth/callback'],
      },
      {
        client_id: 'misonote-paste-web',
        name: 'Misonote Paste Web',
        redirect_uris: [
          'http://localhost:3000/',
          'http://localhost:3000/auth/callback',
          'https://paste.misonote.com/',
          'https://paste.misonote.com/auth/callback',
          'https://paste-web.misonote.com/',
          'https://paste-web.misonote.com/auth/callback',
        ],
      },
      {
        client_id: 'misonote-paste-macos',
        name: 'Misonote Paste macOS',
        redirect_uris: ['http://127.0.0.1:45897/auth/sso/callback'],
      },
      {
        client_id: 'misonote-choose-browser-web',
        name: 'Misonote Choose Browser Web',
        redirect_uris: ['http://localhost:5174/auth/callback', 'https://choose-browser.misonote.com/auth/callback'],
      },
      {
        client_id: 'misonote-blog-web',
        name: 'Misonote Blog Web',
        redirect_uris: ['http://localhost:4321/auth/callback', 'https://blog.misonote.com/auth/callback'],
      },
    ],
  },
  cherry: {
    tenantId: 'tenant-cherry',
    tenantName: 'Cherry Tenant',
    clients: [
      {
        client_id: 'cherry-admin-web',
        name: 'Cherry Admin Web',
        redirect_uris: ['http://localhost:5174/auth/callback'],
      },
      {
        client_id: 'cherry-consumer',
        name: 'Cherry Consumer',
        redirect_uris: ['cherry-consumer://oauth/callback'],
      },
      {
        client_id: 'cherry-leader',
        name: 'Cherry Leader',
        redirect_uris: ['cherry-leader://oauth/callback'],
      },
      {
        client_id: 'cherry-admin-mp',
        name: 'Cherry Admin Mini Program',
        redirect_uris: ['https://localhost.invalid/cherry-admin-mp/callback'],
      },
    ],
  },
  jrkan: {
    tenantId: 'tenant-jrkan',
    tenantName: 'leeguoo sports',
    clients: [
      {
        client_id: 'leeguoo-jrkan-tv',
        name: 'leeguoo sports Apple TV',
        redirect_uris: [],
        grant_types: `refresh_token ${DEVICE_CODE_GRANT}`,
      },
      {
        client_id: 'leeguoo-jrkan-ios',
        name: 'leeguoo sports iOS/Mac',
        redirect_uris: ['com.leeguoo.jrskan.tv:/oauth/callback'],
      },
      {
        // Web version: the sports.leeguoo.com Worker is the (public, PKCE) client.
        client_id: 'leeguoo-sports-web',
        name: 'leeguoo sports 网页版',
        redirect_uris: ['https://sports.leeguoo.com/auth/callback'],
      },
    ],
  },
  'iphone-use': {
    tenantId: 'tenant-iphone-use',
    tenantName: 'iphone-use',
    clients: [
      {
        // Phone Use Remote (iOS): authorization code + PKCE in ASWebAuthenticationSession.
        // The scheme is fixed (not the bundle id) because self-built copies use their own bundle ids.
        client_id: 'leeguoo-iphone-use-ios',
        name: 'Phone Use Remote',
        redirect_uris: ['iphoneuse://oauth/callback'],
      },
      {
        // The iphone-use daemon on a Mac: `iphone-use login` (device code grant).
        client_id: 'leeguoo-iphone-use-cli',
        name: 'iphone-use (Mac)',
        redirect_uris: [],
        grant_types: `refresh_token ${DEVICE_CODE_GRANT}`,
      },
    ],
  },
  fishing: {
    tenantId: 'tenant-fishing',
    tenantName: 'Fishing',
    clients: [
      {
        client_id: 'leeguoo-fishing-ios',
        name: 'Fishing iOS',
        redirect_uris: ['com.leeguoo.fishing:/oauth/callback'],
      },
    ],
  },
}

const ensurePermission = async (db: D1Database, tenantId: string, action: string, resource: string) => {
  const existing = await db
    .prepare(`SELECT id FROM permissions WHERE tenant_id = ? AND action = ? AND resource = ?`)
    .bind(tenantId, action, resource)
    .first<{ id: string }>()
  if (existing?.id) return existing.id
  const permId = crypto.randomUUID()
  await db.prepare(`INSERT INTO permissions (id, tenant_id, action, resource) VALUES (?, ?, ?, ?)`).bind(permId, tenantId, action, resource).run()
  return permId
}

const ensureRole = async (db: D1Database, tenantId: string, name: string, description: string) => {
  const existing = await db
    .prepare(`SELECT id FROM roles WHERE tenant_id = ? AND name = ?`)
    .bind(tenantId, name)
    .first<{ id: string }>()
  if (existing?.id) return existing.id
  const roleId = crypto.randomUUID()
  await db
    .prepare(`INSERT INTO roles (id, tenant_id, name, description, built_in) VALUES (?, ?, ?, ?, 1)`)
    .bind(roleId, tenantId, name, description)
    .run()
  return roleId
}

const ensureClient = async (db: D1Database, tenantId: string, seed: ClientSeed) => {
  const existing = await db
    .prepare(`SELECT id, client_id FROM clients WHERE client_id = ?`)
    .bind(seed.client_id)
    .first<{ id: string; client_id: string }>()
  if (existing?.id) return existing.id

  const clientId = crypto.randomUUID()
  await db
    .prepare(
      `INSERT INTO clients
       (id, tenant_id, client_id, client_secret, name, redirect_uris, grant_types, scope, first_party, status, updated_at)
       VALUES (?, ?, ?, NULL, ?, ?, ?, 'openid profile email', 1, 'active', strftime('%s', 'now'))`,
    )
    .bind(clientId, tenantId, seed.client_id, seed.name, JSON.stringify(seed.redirect_uris), seed.grant_types || DEFAULT_GRANT_TYPES)
    .run()

  return clientId
}

/** Registers an app from an inline manifest: the same idempotent statements as scripts/register-app.mjs. */
const bootstrapFromManifest = async (event: H3Event, principalSub: string, input: unknown, bootstrapRunId: string) => {
  let manifest
  try {
    manifest = normalizeManifest(input)
  } catch (error) {
    if (error instanceof ManifestError) throw createError({ statusCode: 400, statusMessage: `Invalid manifest: ${error.message}` })
    throw error
  }

  await ensureGlobalIdentitySchema(event)
  await ensureClientManagementSchema(event)
  const db = getDb(event)

  const clientIds = manifest.clients.map((c) => c.client_id)
  const owned = await db
    .prepare(`SELECT client_id, tenant_id FROM clients WHERE client_id IN (${clientIds.map(() => '?').join(', ')})`)
    .bind(...clientIds)
    .all<{ client_id: string; tenant_id: string }>()
  const foreign = (owned.results || []).filter((row) => row.tenant_id !== manifest.tenant_id)
  if (foreign.length) {
    throw createError({
      statusCode: 409,
      statusMessage: `client_id already used by another tenant: ${foreign.map((row) => `${row.client_id} (${row.tenant_id})`).join(', ')}`,
    })
  }

  const statements = manifestStatements(manifest)
  await db.batch(statements.map((s) => db.prepare(s.sql).bind(...s.params)))

  // Like the built-in seeds: the calling platform admin becomes an admin of the app, when it has an admin role.
  let provisionedAdminUserId: string | null = null
  const adminRole = await db
    .prepare(`SELECT id FROM roles WHERE tenant_id = ? AND name = 'admin'`)
    .bind(manifest.tenant_id)
    .first<{ id: string }>()
  const caller = await findUserById(event, principalSub)
  if (adminRole?.id && caller?.global_account_id) {
    const provisioned = await provisionTenantUserForGlobalAccount(event, {
      tenantId: manifest.tenant_id,
      globalAccountId: caller.global_account_id,
      email: caller.email,
      locale: caller.locale || 'en',
    })
    provisionedAdminUserId = provisioned.user.id
    await db
      .prepare(`INSERT OR IGNORE INTO user_roles (id, user_id, role_id, client_id) VALUES (?, ?, ?, NULL)`)
      .bind(crypto.randomUUID(), provisioned.user.id, adminRole.id)
      .run()
  }

  await writeAuditLog(event, {
    tenantId: manifest.tenant_id,
    userId: principalSub,
    action: 'admin.apps.bootstrap',
    payload: {
      run_id: bootstrapRunId,
      manifest: true,
      tenant_id: manifest.tenant_id,
      clients: clientIds,
      roles: manifest.roles.map((r) => r.name),
      provisioned_admin_user_id: provisionedAdminUserId,
    },
  })

  return {
    app_key: manifest.tenant_id,
    tenant_id: manifest.tenant_id,
    client_ids: clientIds,
    default_roles: manifest.roles.map((r) => r.name),
    provisioned_admin_user_id: provisionedAdminUserId,
    bootstrap_run_id: bootstrapRunId,
  }
}

export default defineEventHandler(async (event) => {
  const principal = await requirePlatformAdmin(event)
  const bootstrapRunId = crypto.randomUUID()
  const body = (await readBody(event).catch(() => ({}))) as BootstrapBody
  if (body.manifest !== undefined) {
    return bootstrapFromManifest(event, principal.sub, body.manifest, bootstrapRunId)
  }
  const rawAppKeys = Array.isArray(body.app_keys) ? body.app_keys : body.app_key ? [body.app_key] : []
  const appKeys = Array.from(
    new Set(
      rawAppKeys
        .map((item) => (typeof item === 'string' ? item.trim().toLowerCase() : ''))
        .filter(Boolean),
    ),
  )
  if (appKeys.length === 0) {
    throw createError({ statusCode: 400, statusMessage: 'app_key or app_keys required' })
  }
  for (const key of appKeys) {
    if (!APP_SEEDS[key]) {
      throw createError({ statusCode: 400, statusMessage: `Unknown app key: ${key}` })
    }
  }

  await ensureGlobalIdentitySchema(event)
  await ensureClientManagementSchema(event)

  const db = getDb(event)
  const caller = await findUserById(event, principal.sub)
  const results: Array<{
    app_key: string
    tenant_id: string
    client_ids: string[]
    default_roles: string[]
    provisioned_admin_user_id: string | null
  }> = []

  for (const appKey of appKeys) {
    const appSeed = APP_SEEDS[appKey]
    await ensureTenantExists(event, appSeed.tenantId, appSeed.tenantName)

    const adminRoleId = await ensureRole(db, appSeed.tenantId, 'admin', 'Tenant admin role')
    const userRoleId = await ensureRole(db, appSeed.tenantId, 'user', 'Default user role')

    const permissionIds = await Promise.all([
      ensurePermission(db, appSeed.tenantId, 'manage', 'users'),
      ensurePermission(db, appSeed.tenantId, 'view', 'logs'),
      ensurePermission(db, appSeed.tenantId, 'view', 'analytics'),
    ])

    for (const permissionId of permissionIds) {
      await db.prepare(`INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)`).bind(adminRoleId, permissionId).run()
    }

    for (const clientSeed of appSeed.clients) {
      const internalClientId = await ensureClient(db, appSeed.tenantId, clientSeed)
      await db.prepare(`INSERT OR IGNORE INTO client_roles (client_id, role_id) VALUES (?, ?)`).bind(internalClientId, adminRoleId).run()
      await db.prepare(`INSERT OR IGNORE INTO client_roles (client_id, role_id) VALUES (?, ?)`).bind(internalClientId, userRoleId).run()
    }

    let provisionedAdminUserId: string | null = null
    if (caller?.global_account_id) {
      const provisioned = await provisionTenantUserForGlobalAccount(event, {
        tenantId: appSeed.tenantId,
        globalAccountId: caller.global_account_id,
        email: caller.email,
        locale: caller.locale || 'en',
      })
      provisionedAdminUserId = provisioned.user.id
      await db
        .prepare(`INSERT OR IGNORE INTO user_roles (id, user_id, role_id, client_id) VALUES (?, ?, ?, NULL)`)
        .bind(crypto.randomUUID(), provisioned.user.id, adminRoleId)
        .run()
    }

    await writeAuditLog(event, {
      tenantId: appSeed.tenantId,
      userId: principal.sub,
      action: 'admin.apps.bootstrap',
      payload: {
        run_id: bootstrapRunId,
        app_key: appKey,
        tenant_id: appSeed.tenantId,
        clients: appSeed.clients.map((c) => c.client_id),
        provisioned_admin_user_id: provisionedAdminUserId,
      },
    })

    results.push({
      app_key: appKey,
      tenant_id: appSeed.tenantId,
      client_ids: appSeed.clients.map((c) => c.client_id),
      default_roles: ['admin', 'user'],
      provisioned_admin_user_id: provisionedAdminUserId,
      bootstrap_run_id: bootstrapRunId,
    })
  }

  if (results.length === 1) {
    return results[0]
  }

  return {
    app_keys: appKeys,
    bootstrap_run_id: bootstrapRunId,
    results,
  }
})

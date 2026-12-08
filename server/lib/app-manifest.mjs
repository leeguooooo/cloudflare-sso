// App manifest -> idempotent SQL. Shared by scripts/register-app.mjs and POST /api/admin/apps/bootstrap.
// Plain ESM with no imports so the CLI runs it with bare node. Types: app-manifest.d.mts.
//
// Every statement only inserts rows that are missing, keyed on natural keys (tenant id, client_id,
// role name, action:resource), so rows created earlier by the bootstrap endpoint with random UUIDs
// are recognised. Nothing is ever updated or deleted; a field that differs from the manifest is
// reported by the CLI's preflight, not changed.

export const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
export const DEFAULT_GRANT_TYPES = 'authorization_code pkce refresh_token'
export const DEFAULT_SCOPE = 'openid profile email'
const KNOWN_GRANTS = new Set(['authorization_code', 'pkce', 'refresh_token', DEVICE_CODE_GRANT])

const ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/
const ROLE_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/
const PERM_PART_RE = /^[a-z0-9][a-z0-9._*-]{0,63}$/i
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export class ManifestError extends Error {}

const fail = (message) => {
  throw new ManifestError(message)
}

const str = (value, field) => {
  if (typeof value !== 'string' || !value.trim()) fail(field + ' must be a non-empty string')
  return value.trim()
}

/** Splits "action:resource" on the first colon. */
export const parsePermission = (value, field = 'permission') => {
  const text = str(value, field)
  const at = text.indexOf(':')
  const action = at > 0 ? text.slice(0, at) : ''
  const resource = at > 0 ? text.slice(at + 1) : ''
  if (!PERM_PART_RE.test(action) || !PERM_PART_RE.test(resource)) fail(field + ' must look like "action:resource", got "' + text + '"')
  return { action, resource }
}

export const normalizeEmail = (value, field = 'email') => {
  const email = str(value, field).toLowerCase()
  if (!EMAIL_RE.test(email)) fail(field + ' is not an email address: "' + email + '"')
  return email
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

const checkRedirectUri = (uri, field) => {
  let url
  try {
    url = new URL(uri)
  } catch {
    fail(field + ' is not an absolute URI: "' + uri + '"')
  }
  if (url.hash) fail(field + ' must not contain a fragment: "' + uri + '"')
  if (url.protocol === 'http:' && !LOOPBACK.has(url.hostname)) fail(field + ' uses plain http on a non-loopback host: "' + uri + '"')
  if (url.protocol === 'javascript:' || url.protocol === 'data:') fail(field + ' has a forbidden scheme: "' + uri + '"')
}

/** Validates and normalises a manifest. Throws ManifestError with a readable message. */
export const normalizeManifest = (input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('manifest must be a JSON object')
  const tenantId = str(input.tenant_id, 'tenant_id')
  if (!ID_RE.test(tenantId)) fail('tenant_id must match ' + ID_RE + ', got "' + tenantId + '"')
  const tenantName = str(input.tenant_name, 'tenant_name')

  if (!Array.isArray(input.clients) || input.clients.length === 0) fail('clients must be a non-empty array')
  const seenClients = new Set()
  const clients = input.clients.map((c, i) => {
    const at = 'clients[' + i + ']'
    if (!c || typeof c !== 'object') fail(at + ' must be an object')
    if (c.client_secret !== undefined) fail(at + ': confidential clients are not supported here (public clients only)')
    const clientId = str(c.client_id, at + '.client_id')
    if (!ID_RE.test(clientId)) fail(at + '.client_id must match ' + ID_RE)
    if (seenClients.has(clientId)) fail('duplicate client_id "' + clientId + '"')
    seenClients.add(clientId)
    const grantList = c.grant_types === undefined
      ? DEFAULT_GRANT_TYPES.split(' ')
      : Array.isArray(c.grant_types)
        ? c.grant_types
        : typeof c.grant_types === 'string'
          ? c.grant_types.split(/\s+/)
          : fail(at + '.grant_types must be a string or an array')
    const grants = Array.from(new Set(grantList.map((g) => String(g).trim()).filter(Boolean)))
    for (const g of grants) if (!KNOWN_GRANTS.has(g)) fail(at + '.grant_types: unsupported grant "' + g + '"')
    if (grants.length === 0) fail(at + '.grant_types is empty')
    const redirectUris = c.redirect_uris === undefined ? [] : c.redirect_uris
    if (!Array.isArray(redirectUris)) fail(at + '.redirect_uris must be an array')
    const uris = redirectUris.map((u, j) => str(u, at + '.redirect_uris[' + j + ']'))
    uris.forEach((u, j) => checkRedirectUri(u, at + '.redirect_uris[' + j + ']'))
    if (grants.includes('authorization_code') && uris.length === 0) fail(at + ': authorization_code needs at least one redirect_uri')
    if (grants.includes('authorization_code') && !grants.includes('pkce')) fail(at + ': public clients using authorization_code must also list pkce')
    if (!grants.includes('authorization_code') && uris.length > 0) fail(at + ': redirect_uris only make sense with authorization_code')
    const scope = c.scope === undefined ? DEFAULT_SCOPE : str(c.scope, at + '.scope')
    return { client_id: clientId, name: str(c.name, at + '.name'), redirect_uris: uris, grant_types: grants.join(' '), scope }
  })

  const rawRoles = input.roles === undefined ? [] : input.roles
  if (!Array.isArray(rawRoles)) fail('roles must be an array')
  const seenRoles = new Set()
  const roles = rawRoles.map((r, i) => {
    const at = 'roles[' + i + ']'
    if (!r || typeof r !== 'object') fail(at + ' must be an object')
    const name = str(r.name, at + '.name')
    if (!ROLE_RE.test(name)) fail(at + '.name must match ' + ROLE_RE)
    if (seenRoles.has(name)) fail('duplicate role "' + name + '"')
    seenRoles.add(name)
    const perms = r.permissions === undefined ? [] : r.permissions
    if (!Array.isArray(perms)) fail(at + '.permissions must be an array')
    const permissions = []
    for (const [j, p] of perms.entries()) {
      const parsed = parsePermission(p, at + '.permissions[' + j + ']')
      if (!permissions.some((x) => x.action === parsed.action && x.resource === parsed.resource)) permissions.push(parsed)
    }
    const description = r.description === undefined ? '' : typeof r.description === 'string' ? r.description.trim() : fail(at + '.description must be a string')
    return { name, description, permissions }
  })

  const rawAdmins = input.admins === undefined ? [] : input.admins
  if (!Array.isArray(rawAdmins)) fail('admins must be an array of emails')
  const admins = Array.from(new Set(rawAdmins.map((e, i) => normalizeEmail(e, 'admins[' + i + ']'))))
  if (admins.length && !seenRoles.has('admin')) fail('admins needs a role named "admin" in roles')

  const known = new Set(['tenant_id', 'tenant_name', 'clients', 'roles', 'admins', '$schema', 'description'])
  for (const key of Object.keys(input)) if (!known.has(key)) fail('unknown manifest field "' + key + '"')

  return { tenant_id: tenantId, tenant_name: tenantName, clients, roles, admins }
}

// Readable, deterministic ids for new rows. Existing rows are matched by natural key, never by id.
export const rowIds = {
  role: (tenantId, name) => 'role:' + tenantId + ':' + name,
  permission: (tenantId, action, resource) => 'perm:' + tenantId + ':' + action + ':' + resource,
  client: (clientId) => 'client:' + clientId,
}

const stmt = (comment, sql, params) => ({ comment, sql: sql.replace(/\s+/g, ' ').trim(), params })

/** Grants a tenant role to the tenant user of an existing global account. Inserts nothing when that user doesn't exist. */
export const grantStatement = (tenantId, email, roleName) =>
  stmt(
    'grant ' + roleName + ' to ' + email + ' (only if they already have a ' + tenantId + ' user)',
    "INSERT INTO user_roles (id, user_id, role_id, client_id) SELECT 'ur:' || u.id || ':' || r.id, u.id, r.id, NULL " +
      'FROM global_accounts ga JOIN users u ON u.global_account_id = ga.id AND u.tenant_id = ? ' +
      'JOIN roles r ON r.tenant_id = u.tenant_id AND r.name = ? ' +
      'WHERE ga.normalized_email = ? AND NOT EXISTS (SELECT 1 FROM user_roles x WHERE x.user_id = u.id AND x.role_id = r.id AND x.client_id IS NULL)',
    [tenantId, roleName, email],
  )

/**
 * The statements that register a normalised manifest, in order. Each is {comment, sql, params};
 * run them in one batch (D1) or render them with toSqlScript (wrangler d1 execute --file).
 */
export const manifestStatements = (m) => {
  const t = m.tenant_id
  const out = []
  out.push(stmt('tenant ' + t, 'INSERT INTO tenants (id, name) SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM tenants WHERE id = ?)', [t, m.tenant_name, t]))

  for (const role of m.roles) {
    out.push(
      stmt(
        'role ' + role.name,
        'INSERT INTO roles (id, tenant_id, name, description, built_in) SELECT ?, ?, ?, ?, 1 WHERE NOT EXISTS (SELECT 1 FROM roles WHERE tenant_id = ? AND name = ?)',
        [rowIds.role(t, role.name), t, role.name, role.description, t, role.name],
      ),
    )
  }

  const perms = []
  for (const role of m.roles) for (const p of role.permissions) if (!perms.some((x) => x.action === p.action && x.resource === p.resource)) perms.push(p)
  for (const p of perms) {
    out.push(
      stmt(
        'permission ' + p.action + ':' + p.resource,
        'INSERT INTO permissions (id, tenant_id, action, resource) SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE tenant_id = ? AND action = ? AND resource = ?)',
        [rowIds.permission(t, p.action, p.resource), t, p.action, p.resource, t, p.action, p.resource],
      ),
    )
  }

  for (const role of m.roles) {
    for (const p of role.permissions) {
      out.push(
        stmt(
          role.name + ' -> ' + p.action + ':' + p.resource,
          'INSERT OR IGNORE INTO role_permissions (role_id, permission_id) SELECT r.id, p.id FROM roles r JOIN permissions p ON p.tenant_id = r.tenant_id WHERE r.tenant_id = ? AND r.name = ? AND p.action = ? AND p.resource = ?',
          [t, role.name, p.action, p.resource],
        ),
      )
    }
  }

  for (const c of m.clients) {
    out.push(
      stmt(
        'client ' + c.client_id + ' (' + c.grant_types + ')',
        'INSERT INTO clients (id, tenant_id, client_id, client_secret, name, redirect_uris, grant_types, scope, first_party, status, updated_at) ' +
          "SELECT ?, ?, ?, NULL, ?, ?, ?, ?, 1, 'active', strftime('%s', 'now') WHERE NOT EXISTS (SELECT 1 FROM clients WHERE client_id = ?)",
        [rowIds.client(c.client_id), t, c.client_id, c.name, JSON.stringify(c.redirect_uris), c.grant_types, c.scope, c.client_id],
      ),
    )
  }

  // Like bootstrap: every role of the app is available on every client of the app (same tenant only).
  if (m.roles.length) {
    for (const c of m.clients) {
      const names = m.roles.map((r) => r.name)
      out.push(
        stmt(
          'roles available on ' + c.client_id,
          'INSERT OR IGNORE INTO client_roles (client_id, role_id) SELECT c.id, r.id FROM clients c JOIN roles r ON r.tenant_id = c.tenant_id WHERE c.client_id = ? AND c.tenant_id = ? AND r.name IN (' + names.map(() => '?').join(', ') + ')',
          [c.client_id, t, ...names],
        ),
      )
    }
  }

  for (const email of m.admins) out.push(grantStatement(t, email, 'admin'))
  return out
}

/** SQL literal for wrangler --file scripts. */
export const sqlLiteral = (value) => {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return "'" + String(value).replace(/'/g, "''") + "'"
}

/** Substitutes ? placeholders (outside quoted strings) with literals. */
export const renderStatement = ({ sql, params }) => {
  let out = ''
  let i = 0
  let quote = ''
  for (const ch of sql) {
    if (quote) {
      if (ch === quote) quote = ''
      out += ch
    } else if (ch === "'" || ch === '"') {
      quote = ch
      out += ch
    } else if (ch === '?') {
      if (i >= params.length) throw new Error('not enough params for: ' + sql)
      out += sqlLiteral(params[i++])
    } else {
      out += ch
    }
  }
  if (i !== params.length) throw new Error('too many params for: ' + sql)
  return out
}

export const toSqlScript = (statements, header = []) =>
  [...header.map((line) => '-- ' + line), ...statements.flatMap((s) => ['-- ' + s.comment, renderStatement(s) + ';'])].join('\n') + '\n'

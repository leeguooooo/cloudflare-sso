#!/usr/bin/env node
// Register an app (tenant, OIDC clients, roles, permissions) in the SSO D1 from a JSON manifest,
// without code changes or a redeploy. Dry run by default. See docs/APP_ONBOARDING.md.
//
//   node scripts/register-app.mjs apps/image.json                      # print SQL + summary
//   node scripts/register-app.mjs apps/image.json --remote             # + compare with the live DB (read-only)
//   node scripts/register-app.mjs apps/image.json --remote --apply     # write
//   node scripts/register-app.mjs apps/image.json --remote --grant a@b.com admin [--apply]
//
// Options: --local | --remote, --db <name> (default misonote), --persist-to <dir> (local only),
//          --out <file> (also write the SQL there). WRANGLER env overrides the wrangler command
//          (default "npx wrangler"), e.g. WRANGLER=wrangler.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ManifestError,
  grantStatement,
  manifestStatements,
  normalizeEmail,
  normalizeManifest,
  sqlLiteral,
  toSqlScript,
} from '../server/lib/app-manifest.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const usage = () => {
  console.error('usage: node scripts/register-app.mjs <manifest.json> [--apply] [--remote|--local] [--db misonote] [--persist-to dir] [--out file]')
  console.error('       node scripts/register-app.mjs <manifest.json> --grant <email> <role> [--apply] [--remote|--local]')
  process.exit(2)
}

const parseArgs = (argv) => {
  const opts = { db: 'misonote', apply: false, target: null, persistTo: null, out: null, grant: null, manifest: null }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--apply') opts.apply = true
    else if (a === '--remote' || a === '--local') {
      if (opts.target && opts.target !== a.slice(2)) usage()
      opts.target = a.slice(2)
    } else if (a === '--db') opts.db = argv[++i] || usage()
    else if (a === '--persist-to') opts.persistTo = argv[++i] || usage()
    else if (a === '--out') opts.out = argv[++i] || usage()
    else if (a === '--grant') opts.grant = { email: argv[++i] || usage(), role: argv[++i] || usage() }
    else if (a === '-h' || a === '--help') usage()
    else if (a.startsWith('-')) {
      console.error('unknown option ' + a)
      usage()
    } else if (!opts.manifest) opts.manifest = a
    else usage()
  }
  if (!opts.manifest) usage()
  if (opts.apply && !opts.target) {
    console.error('--apply needs --remote or --local (no default: --remote writes production)')
    process.exit(2)
  }
  if (opts.persistTo && opts.target !== 'local') {
    console.error('--persist-to only applies to --local')
    process.exit(2)
  }
  return opts
}

const wranglerCmd = () => (process.env.WRANGLER || 'npx wrangler').split(/\s+/).filter(Boolean)

const wrangler = (opts, args, { capture }) => {
  const [bin, ...pre] = wranglerCmd()
  const full = [...pre, 'd1', 'execute', opts.db, '--' + opts.target, ...(opts.persistTo ? ['--persist-to', opts.persistTo] : []), ...args]
  const res = spawnSync(bin, full, { cwd: repoRoot, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit' })
  if (res.error) throw res.error
  if (res.status !== 0) {
    if (capture) process.stderr.write(res.stdout + res.stderr)
    throw new Error('wrangler d1 execute failed (exit ' + res.status + ')')
  }
  return res.stdout
}

/** Read-only queries; returns one rows array per statement. */
const query = (opts, statements) => {
  const out = wrangler(opts, ['--json', '--command', statements.join('; ')], { capture: true })
  const start = out.indexOf('[')
  const parsed = JSON.parse(out.slice(start))
  return parsed.map((r) => r.results || [])
}

const list = (values) => values.map(sqlLiteral).join(', ')

const fmtGrant = (status, email, role, tenant) =>
  ({
    no_account: email + ': no leeguoo account with this email; nothing to grant',
    no_tenant_user: email + ': has an account but has not signed in to ' + tenant + ' yet (no tenant user). Ask them to sign in once, then run --grant again',
    role_missing: email + ': role "' + role + '" does not exist in ' + tenant + ' (register the app first)',
    already: email + ': already has ' + role,
    grant: email + ': will be granted ' + role,
  })[status]

const lookupGrant = (opts, tenant, email, role) => {
  const [acct, user, roleRow, granted] = query(opts, [
    'SELECT id FROM global_accounts WHERE normalized_email = ' + sqlLiteral(email),
    'SELECT u.id FROM users u JOIN global_accounts ga ON ga.id = u.global_account_id WHERE ga.normalized_email = ' + sqlLiteral(email) + ' AND u.tenant_id = ' + sqlLiteral(tenant),
    'SELECT id FROM roles WHERE tenant_id = ' + sqlLiteral(tenant) + ' AND name = ' + sqlLiteral(role),
    'SELECT ur.id FROM user_roles ur JOIN users u ON u.id = ur.user_id JOIN global_accounts ga ON ga.id = u.global_account_id JOIN roles r ON r.id = ur.role_id ' +
      'WHERE ga.normalized_email = ' + sqlLiteral(email) + ' AND u.tenant_id = ' + sqlLiteral(tenant) + ' AND r.name = ' + sqlLiteral(role) + ' AND ur.client_id IS NULL',
  ])
  if (!acct.length) return 'no_account'
  if (!user.length) return 'no_tenant_user'
  if (!roleRow.length) return 'role_missing'
  if (granted.length) return 'already'
  return 'grant'
}

/** Compares the manifest with the DB. Returns {lines, conflicts, changes}. */
const preflight = (opts, m) => {
  const t = m.tenant_id
  const roleNames = m.roles.map((r) => r.name)
  const [tenants, clients, roles, perms, links, clientRoles] = query(opts, [
    'SELECT id, name FROM tenants WHERE id = ' + sqlLiteral(t),
    'SELECT client_id, tenant_id, name, redirect_uris, grant_types, scope, status FROM clients WHERE client_id IN (' + list(m.clients.map((c) => c.client_id)) + ')',
    'SELECT name FROM roles WHERE tenant_id = ' + sqlLiteral(t),
    'SELECT action, resource FROM permissions WHERE tenant_id = ' + sqlLiteral(t),
    'SELECT r.name, p.action, p.resource FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id WHERE r.tenant_id = ' + sqlLiteral(t),
    'SELECT c.client_id, r.name FROM client_roles cr JOIN clients c ON c.id = cr.client_id JOIN roles r ON r.id = cr.role_id WHERE r.tenant_id = ' + sqlLiteral(t),
  ])
  const lines = []
  const conflicts = []
  let changes = 0
  const mark = (isNew, text) => {
    if (isNew) changes++
    lines.push((isNew ? '  + ' : '  = ') + text)
  }
  mark(!tenants.length, 'tenant ' + t + (tenants.length && tenants[0].name !== m.tenant_name ? ' (exists as "' + tenants[0].name + '", name not changed)' : ''))
  for (const r of m.roles) mark(!roles.some((x) => x.name === r.name), 'role ' + r.name)
  const seen = new Set()
  for (const r of m.roles) {
    for (const p of r.permissions) {
      const key = p.action + ':' + p.resource
      if (!seen.has(key)) {
        seen.add(key)
        mark(!perms.some((x) => x.action === p.action && x.resource === p.resource), 'permission ' + key)
      }
      mark(!links.some((x) => x.name === r.name && x.action === p.action && x.resource === p.resource), r.name + ' -> ' + key)
    }
  }
  for (const c of m.clients) {
    const row = clients.find((x) => x.client_id === c.client_id)
    if (row && row.tenant_id !== t) {
      conflicts.push('client ' + c.client_id + ' already belongs to tenant ' + row.tenant_id + ', not ' + t)
      continue
    }
    const diffs = []
    if (row) {
      if (row.name !== c.name) diffs.push('name "' + row.name + '"')
      if (row.grant_types !== c.grant_types) diffs.push('grant_types "' + row.grant_types + '"')
      if (row.scope !== c.scope) diffs.push('scope "' + row.scope + '"')
      let uris = []
      try {
        uris = JSON.parse(row.redirect_uris || '[]')
      } catch {}
      if (JSON.stringify([...uris].sort()) !== JSON.stringify([...c.redirect_uris].sort())) diffs.push('redirect_uris ' + row.redirect_uris)
      if ((row.status || 'active') !== 'active') diffs.push('status ' + row.status)
    }
    mark(!row, 'client ' + c.client_id + (diffs.length ? ' (exists with different ' + diffs.join(', ') + '; not changed, edit it in /admin/apps)' : ''))
    for (const name of roleNames) mark(!clientRoles.some((x) => x.client_id === c.client_id && x.name === name), 'role ' + name + ' available on ' + c.client_id)
  }
  for (const email of m.admins) {
    const status = roles.some((x) => x.name === 'admin') ? lookupGrant(opts, t, email, 'admin') : 'pending'
    if (status === 'grant') changes++
    lines.push((status === 'grant' ? '  + ' : '  ! ') + (status === 'pending' ? email + ': admin role is created by this run; grant is applied only if they already have a ' + t + ' user' : fmtGrant(status, email, 'admin', t)))
  }
  return { lines, conflicts, changes }
}

const runFile = (opts, sql) => {
  const dir = mkdtempSync(join(tmpdir(), 'register-app-'))
  const file = join(dir, 'app.sql')
  writeFileSync(file, sql)
  try {
    wrangler(opts, ['--file', file], { capture: false })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const main = () => {
  const opts = parseArgs(process.argv.slice(2))
  const manifestPath = resolve(opts.manifest)
  let m
  try {
    m = normalizeManifest(JSON.parse(readFileSync(manifestPath, 'utf8')))
  } catch (error) {
    console.error('invalid manifest ' + opts.manifest + ': ' + (error instanceof ManifestError || error instanceof SyntaxError ? error.message : error))
    process.exit(1)
  }

  const where = opts.target ? opts.db + ' (' + opts.target + ')' : 'no database (dry run; add --remote or --local to compare)'

  if (opts.grant) {
    let email
    try {
      email = normalizeEmail(opts.grant.email, '--grant email')
    } catch (error) {
      console.error(error.message)
      process.exit(2)
    }
    const role = opts.grant.role
    const s = grantStatement(m.tenant_id, email, role)
    const sql = toSqlScript([s], ['register-app --grant ' + email + ' ' + role + ' in ' + m.tenant_id])
    console.log(sql)
    if (!opts.target) {
      console.log('target: ' + where)
      return
    }
    const status = lookupGrant(opts, m.tenant_id, email, role)
    console.log(fmtGrant(status, email, role, m.tenant_id))
    if (status !== 'grant') {
      process.exitCode = status === 'already' ? 0 : 1
      return
    }
    if (!opts.apply) {
      console.log('dry run: add --apply to write')
      return
    }
    runFile(opts, sql)
    const after = lookupGrant(opts, m.tenant_id, email, role)
    console.log(after === 'already' ? 'granted. It shows up in their next access token (refresh or sign in again).' : 'unexpected state after apply: ' + after)
    if (after !== 'already') process.exitCode = 1
    return
  }

  const statements = manifestStatements(m)
  const sql = toSqlScript(statements, [
    'register-app: ' + opts.manifest + ' -> tenant ' + m.tenant_id,
    'Idempotent: inserts missing rows only, never updates or deletes.',
  ])
  if (opts.out) writeFileSync(resolve(opts.out), sql)
  console.log(sql)
  console.log('manifest: tenant ' + m.tenant_id + ' "' + m.tenant_name + '", ' + m.clients.length + ' client(s), ' + m.roles.length + ' role(s), ' + m.admins.length + ' admin email(s)')
  for (const c of m.clients) console.log('  client ' + c.client_id + ' [' + c.grant_types + '] ' + (c.redirect_uris.join(' ') || '(no redirect URIs)'))
  for (const r of m.roles) console.log('  role ' + r.name + ': ' + (r.permissions.map((p) => p.action + ':' + p.resource).join(', ') || '(no permissions)'))
  console.log('target: ' + where)
  if (!opts.target) return

  const before = preflight(opts, m)
  console.log('\ncompared with ' + where + ' (+ new, = exists, ! note):')
  console.log(before.lines.join('\n'))
  if (before.conflicts.length) {
    console.error('\nconflicts, refusing to continue:\n  ' + before.conflicts.join('\n  '))
    process.exit(1)
  }
  if (before.changes === 0) {
    console.log('\nnothing to do: everything in the manifest already exists.')
    return
  }
  if (!opts.apply) {
    console.log('\ndry run: ' + before.changes + ' row(s) would be added. Add --apply to write.')
    return
  }
  runFile(opts, sql)
  const after = preflight(opts, m)
  console.log('\nafter apply:')
  console.log(after.lines.join('\n'))
  if (after.changes !== 0) {
    console.error('\n' + after.changes + ' row(s) still missing after apply')
    process.exitCode = 1
  }
}

try {
  main()
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}

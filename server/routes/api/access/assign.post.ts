import { createError, defineEventHandler, readBody } from 'h3'
import { getDb } from '../../../utils/env'
import { requireTenantAdmin } from '../../../utils/guard'
import { writeAuditLog } from '../../../utils/audit'
import { emitAccessChanged } from '../../../utils/webhooks'

type AssignBody = {
  user_id?: string
  role_id?: string
  client_id?: string
  /** "assign" (default) or "revoke". */
  action?: string
}

export default defineEventHandler(async (event) => {
  const body = (await readBody(event)) as AssignBody
  const userId = body.user_id
  const roleId = body.role_id
  const clientId = body.client_id || null
  if (!userId || !roleId) throw createError({ statusCode: 400, statusMessage: 'user_id and role_id required' })
  const action = body.action || 'assign'
  if (action !== 'assign' && action !== 'revoke') throw createError({ statusCode: 400, statusMessage: 'action must be assign or revoke' })

  const db = getDb(event)
  const role = await db.prepare(`SELECT id, tenant_id FROM roles WHERE id = ?`).bind(roleId).first<{ id: string; tenant_id: string }>()
  if (!role) throw createError({ statusCode: 404, statusMessage: 'Role not found' })

  const user = await db
    .prepare(`SELECT id, tenant_id FROM users WHERE id = ?`)
    .bind(userId)
    .first<{ id: string; tenant_id: string }>()
  if (!user) throw createError({ statusCode: 404, statusMessage: 'User not found' })
  if (user.tenant_id !== role.tenant_id) throw createError({ statusCode: 400, statusMessage: 'Tenant mismatch' })

  if (clientId) {
    const client = await db
      .prepare(`SELECT id, tenant_id FROM clients WHERE id = ?`)
      .bind(clientId)
      .first<{ id: string; tenant_id: string }>()
    if (!client) throw createError({ statusCode: 404, statusMessage: 'Client not found' })
    if (client.tenant_id !== role.tenant_id) throw createError({ statusCode: 400, statusMessage: 'Tenant mismatch' })
  }

  const principal = await requireTenantAdmin(event, role.tenant_id)

  // Nothing is copied into sessions: the next refresh or /userinfo re-reads user_roles.
  const result =
    action === 'assign'
      ? await db
          .prepare(`INSERT OR IGNORE INTO user_roles (id, user_id, role_id, client_id) VALUES (?, ?, ?, ?)`)
          .bind(crypto.randomUUID(), userId, roleId, clientId)
          .run()
      : await db
          .prepare(`DELETE FROM user_roles WHERE user_id = ? AND role_id = ? AND COALESCE(client_id, '') = COALESCE(?, '')`)
          .bind(userId, roleId, clientId)
          .run()
  const changed = Number(result.meta?.changes || 0) > 0

  await writeAuditLog(event, {
    tenantId: role.tenant_id,
    userId: principal.sub,
    action: action === 'assign' ? 'access.user_role.assign' : 'access.user_role.revoke',
    payload: { user_id: userId, role_id: roleId, client_id: clientId, changed },
  })
  if (changed) await emitAccessChanged(event, { tenantId: role.tenant_id, userId, data: { role_id: roleId, change: action } })

  return { success: true, changed }
})

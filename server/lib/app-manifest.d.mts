export type AppManifestInput = {
  tenant_id: string
  tenant_name: string
  clients: Array<{
    client_id: string
    name: string
    redirect_uris?: string[]
    /** Space separated string or array; defaults to "authorization_code pkce refresh_token". */
    grant_types?: string | string[]
    scope?: string
  }>
  roles?: Array<{ name: string; description?: string; permissions?: string[] }>
  admins?: string[]
}

export type AppManifest = {
  tenant_id: string
  tenant_name: string
  clients: Array<{ client_id: string; name: string; redirect_uris: string[]; grant_types: string; scope: string }>
  roles: Array<{ name: string; description: string; permissions: Array<{ action: string; resource: string }> }>
  admins: string[]
}

export type ManifestStatement = { comment: string; sql: string; params: Array<string | number | null> }

export const DEVICE_CODE_GRANT: string
export const DEFAULT_GRANT_TYPES: string
export const DEFAULT_SCOPE: string
export class ManifestError extends Error {}
export function parsePermission(value: unknown, field?: string): { action: string; resource: string }
export function normalizeEmail(value: unknown, field?: string): string
export function normalizeManifest(input: unknown): AppManifest
export const rowIds: {
  role(tenantId: string, name: string): string
  permission(tenantId: string, action: string, resource: string): string
  client(clientId: string): string
}
export function grantStatement(tenantId: string, email: string, roleName: string): ManifestStatement
export function manifestStatements(manifest: AppManifest): ManifestStatement[]
export function sqlLiteral(value: unknown): string
export function renderStatement(statement: Pick<ManifestStatement, 'sql' | 'params'>): string
export function toSqlScript(statements: ManifestStatement[], header?: string[]): string

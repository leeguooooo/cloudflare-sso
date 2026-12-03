-- iphone-use (Phone Use Remote iOS app + the iphone-use daemon on a Mac): tenant, roles and OIDC clients.
-- Same rows as `POST /api/admin/apps/bootstrap { "app_key": "iphone-use" }` (minus provisioning the
-- caller as tenant admin). Idempotent: safe to run more than once, never overwrites existing rows.
-- Both clients live in one tenant so `sub` is the same person on the phone and on the Mac.
--
--   pnpm wrangler:config:prod
--   npx wrangler d1 execute DB --remote --file=./scripts/sql/iphone-use-clients.sql

INSERT OR IGNORE INTO tenants (id, name) VALUES ('tenant-iphone-use', 'iphone-use');

INSERT OR IGNORE INTO roles (id, tenant_id, name, description, built_in)
  VALUES ('role-iphone-use-admin', 'tenant-iphone-use', 'admin', 'Tenant admin role', 1),
         ('role-iphone-use-user', 'tenant-iphone-use', 'user', 'Default user role', 1);

INSERT OR IGNORE INTO permissions (id, tenant_id, action, resource)
  VALUES ('perm-iphone-use-manage-users', 'tenant-iphone-use', 'manage', 'users'),
         ('perm-iphone-use-view-logs', 'tenant-iphone-use', 'view', 'logs'),
         ('perm-iphone-use-view-analytics', 'tenant-iphone-use', 'view', 'analytics');

INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id
  FROM roles r JOIN permissions p ON p.tenant_id = r.tenant_id
  WHERE r.tenant_id = 'tenant-iphone-use' AND r.name = 'admin'
    AND (p.action, p.resource) IN (VALUES ('manage', 'users'), ('view', 'logs'), ('view', 'analytics'));

-- iPhone app: authorization code + PKCE through ASWebAuthenticationSession.
INSERT OR IGNORE INTO clients
  (id, tenant_id, client_id, client_secret, name, redirect_uris, grant_types, scope, first_party, status, updated_at)
  VALUES ('client-leeguoo-iphone-use-ios', 'tenant-iphone-use', 'leeguoo-iphone-use-ios', NULL, 'Phone Use Remote',
          '["iphoneuse://oauth/callback"]', 'authorization_code pkce refresh_token', 'openid profile email', 1, 'active', strftime('%s', 'now'));

-- Mac daemon: `iphone-use login` uses the device code grant (RFC 8628).
INSERT OR IGNORE INTO clients
  (id, tenant_id, client_id, client_secret, name, redirect_uris, grant_types, scope, first_party, status, updated_at)
  VALUES ('client-leeguoo-iphone-use-cli', 'tenant-iphone-use', 'leeguoo-iphone-use-cli', NULL, 'iphone-use (Mac)',
          '[]', 'refresh_token urn:ietf:params:oauth:grant-type:device_code', 'openid profile email', 1, 'active', strftime('%s', 'now'));

INSERT OR IGNORE INTO client_roles (client_id, role_id)
  SELECT c.id, r.id
  FROM clients c JOIN roles r ON r.tenant_id = c.tenant_id
  WHERE c.client_id IN ('leeguoo-iphone-use-ios', 'leeguoo-iphone-use-cli') AND r.name IN ('admin', 'user');

-- 031_rbac_base_roles_and_privilege_fix.sql
-- Repairs two RBAC defects that only affect databases created from scratch.
--
-- DEFECT 1 — a fresh install could not log in at all.
-- The roles/permissions block in seed.ts used to be guarded by
-- `IF (SELECT COUNT(*) FROM roles) = 0`. That assumed seed.ts was the only writer of
-- `roles`, which stopped being true when 028 began backfilling `role-vendor-admin`
-- (and 029 a permission row). Migrations run before the seed, so on a brand-new
-- database the count was no longer zero, the whole block was skipped, and
-- `role-super-admin`, `role-cashier`, `role-inventory-manager` and every permission
-- were never created. The seeded `admin` user still carries
-- `role_id = 'role-super-admin'`; `users.role_id` has no enforced foreign key (the
-- early migrations use inline column-level REFERENCES, which MySQL parses and
-- ignores — see the note in 027), so nothing complained until login, where
-- `findByUsernameInTenant` INNER JOINs `roles`, drops the row, and reports
-- "Invalid pharmacy code, username, or password" for a correct password.
-- seed.ts is now per-row idempotent, which fixes new installs; this migration
-- repairs databases already left in that state.
--
-- DEFECT 2 — SUPER_ADMIN held a vendor-only permission.
-- seed.ts expanded SUPER_ADMIN's '*' over the whole catalogue, including
-- `tenant.manage`. `provisionTenant()` assigns `role-super-admin` to every tenant
-- administrator, and `/v1/admin/*` gates on `authorizeExact('tenant.manage')`, which
-- tests literal membership rather than the '*' wildcard — so on a freshly seeded
-- database every pharmacy administrator could administer every other tenant, and
-- `POST /v1/auth/signup` is public and unverified. 028 spotted this and deliberately
-- declined to replicate the grant to existing installs, noting the seed-side
-- expansion needed its own fix. Section 4 below is that fix for databases that
-- already have the grant.
--
-- `tenant.manage` deliberately REMAINS in the permission catalogue: VENDOR_ADMIN
-- needs it, and the vendor portal gate reads it literally. Only SUPER_ADMIN's
-- expansion changes.
--
-- Every statement is idempotent (NOT EXISTS against the existing uniqueness
-- constraints: permissions.code UNIQUE, roles.id PRIMARY KEY + roles.name UNIQUE,
-- role_permissions PRIMARY KEY (role_id, permission_id)). It is therefore correct in
-- each of these independent states:
--
--   A. 028's vendor role exists, everything else missing (today's fresh install)
--      -> creates the base roles, permissions and grants
--   B. All roles/permissions exist, SUPER_ADMIN wrongly holds tenant.manage
--      -> only section 4 changes anything
--   C. Some permissions exist, some do not (a database seeded at any past version)
--      -> fills in only what is missing
--   D. This migration runs twice
--      -> no duplicates, no error
--
-- Timestamps use the ISO-8601 shape the application writes
-- (`new Date().toISOString()`), not MySQL's UTC_TIMESTAMP() format, so these rows are
-- indistinguishable from seed-written ones. Matches 028/029.

-- 1. Permissions ------------------------------------------------------------
-- The full catalogue as of this migration. Codes already inserted by 028 (tenant.manage,
-- sales.return, sales.void) or 029 (settings.integrations) no-op on their guard.

INSERT INTO permissions (id, code, description, created_at)
SELECT * FROM (
  SELECT UUID() AS id, 'sales.create' AS code, 'Create sales' AS description,
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z') AS created_at
) AS t WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'sales.create');

INSERT INTO permissions (id, code, description, created_at)
SELECT * FROM (
  SELECT UUID(), 'sales.view', 'View sales',
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
) AS t WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'sales.view');

INSERT INTO permissions (id, code, description, created_at)
SELECT * FROM (
  SELECT UUID(), 'sales.return', 'Process a sale return',
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
) AS t WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'sales.return');

INSERT INTO permissions (id, code, description, created_at)
SELECT * FROM (
  SELECT UUID(), 'sales.void', 'Void a sale',
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
) AS t WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'sales.void');

INSERT INTO permissions (id, code, description, created_at)
SELECT * FROM (
  SELECT UUID(), 'customers.create', 'Create customers',
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
) AS t WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'customers.create');

INSERT INTO permissions (id, code, description, created_at)
SELECT * FROM (
  SELECT UUID(), 'customers.view', 'View customers',
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
) AS t WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'customers.view');

INSERT INTO permissions (id, code, description, created_at)
SELECT * FROM (
  SELECT UUID(), 'products.create', 'Create products',
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
) AS t WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'products.create');

INSERT INTO permissions (id, code, description, created_at)
SELECT * FROM (
  SELECT UUID(), 'products.update', 'Update products',
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
) AS t WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'products.update');

INSERT INTO permissions (id, code, description, created_at)
SELECT * FROM (
  SELECT UUID(), 'products.view', 'View products',
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
) AS t WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'products.view');

INSERT INTO permissions (id, code, description, created_at)
SELECT * FROM (
  SELECT UUID(), 'inventory.adjust', 'Adjust inventory',
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
) AS t WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'inventory.adjust');

INSERT INTO permissions (id, code, description, created_at)
SELECT * FROM (
  SELECT UUID(), 'inventory.view', 'View inventory',
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
) AS t WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'inventory.view');

INSERT INTO permissions (id, code, description, created_at)
SELECT * FROM (
  SELECT UUID(), 'purchases.create', 'Create purchases',
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
) AS t WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'purchases.create');

INSERT INTO permissions (id, code, description, created_at)
SELECT * FROM (
  SELECT UUID(), 'reports.view', 'View reports',
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
) AS t WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'reports.view');

INSERT INTO permissions (id, code, description, created_at)
SELECT * FROM (
  SELECT UUID(), 'settings.view', 'View shop settings',
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
) AS t WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'settings.view');

INSERT INTO permissions (id, code, description, created_at)
SELECT * FROM (
  SELECT UUID(), 'settings.update', 'Update shop settings',
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
) AS t WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'settings.update');

INSERT INTO permissions (id, code, description, created_at)
SELECT * FROM (
  SELECT UUID(), 'settings.integrations',
         'View and edit integration configuration (WhatsApp)',
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
) AS t WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'settings.integrations');

INSERT INTO permissions (id, code, description, created_at)
SELECT * FROM (
  SELECT UUID(), 'backups.create', 'Create backups',
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
) AS t WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'backups.create');

INSERT INTO permissions (id, code, description, created_at)
SELECT * FROM (
  SELECT UUID(), 'backups.restore', 'Restore backups',
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
) AS t WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'backups.restore');

INSERT INTO permissions (id, code, description, created_at)
SELECT * FROM (
  SELECT UUID(), 'tenant.manage',
         'Create/manage tenants and licenses (vendor only)',
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
) AS t WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'tenant.manage');

-- 2. Base roles -------------------------------------------------------------
-- Guarded on id AND name: roles.name is UNIQUE, so a row carrying the same name under
-- a different id would make a blind insert fail rather than no-op. Matches 028's
-- treatment of role-vendor-admin, which is not repeated here.

INSERT INTO roles (id, name, description, created_at)
SELECT * FROM (
  SELECT 'role-super-admin' AS id, 'SUPER_ADMIN' AS name, 'SUPER_ADMIN role' AS description,
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z') AS created_at
) AS t
WHERE NOT EXISTS (SELECT 1 FROM roles WHERE id = 'role-super-admin')
  AND NOT EXISTS (SELECT 1 FROM roles WHERE name = 'SUPER_ADMIN');

INSERT INTO roles (id, name, description, created_at)
SELECT * FROM (
  SELECT 'role-cashier', 'CASHIER', 'CASHIER role',
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
) AS t
WHERE NOT EXISTS (SELECT 1 FROM roles WHERE id = 'role-cashier')
  AND NOT EXISTS (SELECT 1 FROM roles WHERE name = 'CASHIER');

INSERT INTO roles (id, name, description, created_at)
SELECT * FROM (
  SELECT 'role-inventory-manager', 'INVENTORY_MANAGER', 'INVENTORY_MANAGER role',
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
) AS t
WHERE NOT EXISTS (SELECT 1 FROM roles WHERE id = 'role-inventory-manager')
  AND NOT EXISTS (SELECT 1 FROM roles WHERE name = 'INVENTORY_MANAGER');

-- 3. Grants -----------------------------------------------------------------

-- SUPER_ADMIN gets every permission EXCEPT the vendor-only ones. This is the '*'
-- expansion from seed.ts, and the exclusion is the whole point — see DEFECT 2 above.
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.code <> 'tenant.manage'
WHERE r.name = 'SUPER_ADMIN'
  AND NOT EXISTS (
    SELECT 1 FROM role_permissions rp
    WHERE rp.role_id = r.id AND rp.permission_id = p.id
  );

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p
  ON p.code IN ('sales.create', 'sales.view', 'customers.create', 'customers.view')
WHERE r.name = 'CASHIER'
  AND NOT EXISTS (
    SELECT 1 FROM role_permissions rp
    WHERE rp.role_id = r.id AND rp.permission_id = p.id
  );

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p
  ON p.code IN ('products.create', 'products.update', 'products.view',
                'inventory.adjust', 'inventory.view', 'purchases.create')
WHERE r.name = 'INVENTORY_MANAGER'
  AND NOT EXISTS (
    SELECT 1 FROM role_permissions rp
    WHERE rp.role_id = r.id AND rp.permission_id = p.id
  );

-- 4. Revoke the escalation ---------------------------------------------------
-- The only non-additive statement in this file, and the security fix itself.
-- Written as an explicit join so the intent is unmissable: SUPER_ADMIN is the
-- PHARMACY administrator role (provisionTenant assigns it to every tenant admin), so
-- it must never hold a vendor-only permission. VENDOR_ADMIN keeps tenant.manage and
-- the vendor portal keeps working.

DELETE rp
FROM role_permissions rp
JOIN roles r ON r.id = rp.role_id
JOIN permissions p ON p.id = rp.permission_id
WHERE r.id = 'role-super-admin'
  AND p.code = 'tenant.manage';

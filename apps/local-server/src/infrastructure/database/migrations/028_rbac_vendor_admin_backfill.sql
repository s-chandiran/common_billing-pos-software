-- 028_rbac_vendor_admin_backfill.sql
-- Backfills RBAC rows that seed.ts can no longer create on an existing install.
--
-- Why a migration and not seed.ts: the roles/permissions block in seed.ts is
-- guarded by `IF (SELECT COUNT(*) FROM roles) = 0`, so it runs exactly once, on
-- an empty database. Every role or permission added to seed.ts *after* a
-- database was first seeded is therefore never written to that database. The
-- vendor-admin *user* insert has its own separate `IF NOT EXISTS` guard, so it
-- did run later — creating a user whose `role_id = 'role-vendor-admin'` points
-- at a role row that does not exist.
--
-- That dangling reference is accepted because `users.role_id` has no real
-- foreign key: the early migrations declare inline column-level `REFERENCES`,
-- which MySQL parses and silently ignores (see the note in 027). The damage is
-- invisible until login, where `findByUsernameInTenant` INNER JOINs roles, drops
-- the row, and reports "Invalid pharmacy code, username, or password" for a user
-- whose password is perfectly correct — locking the vendor out of the admin
-- portal entirely.
--
-- Every statement below is idempotent (guarded by NOT EXISTS against the
-- existing uniqueness constraints: permissions.code UNIQUE, roles.id PRIMARY KEY
-- + roles.name UNIQUE, role_permissions PRIMARY KEY (role_id, permission_id)),
-- so re-running this migration is a no-op and it is safe on a freshly seeded
-- database where seed.ts already wrote these rows.
--
-- Timestamps are written in the same ISO-8601 shape the application uses
-- (`new Date().toISOString()`), not MySQL's UTC_TIMESTAMP() format, so these
-- rows are indistinguishable from seed-written ones.

-- 1. Permissions ------------------------------------------------------------
-- Present in seed.ts's ALL_PERMISSIONS but missing from any database seeded
-- before they were added.

INSERT INTO permissions (id, code, description, created_at)
SELECT UUID(), 'tenant.manage', 'Create/manage tenants and licenses (vendor only)',
       DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'tenant.manage');

INSERT INTO permissions (id, code, description, created_at)
SELECT UUID(), 'sales.return', 'Process a sale return',
       DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'sales.return');

INSERT INTO permissions (id, code, description, created_at)
SELECT UUID(), 'sales.void', 'Void a sale',
       DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'sales.void');

-- 2. Vendor admin role ------------------------------------------------------
-- Guarded on id AND name: roles.name is UNIQUE, so a row named VENDOR_ADMIN
-- under a different id would make a blind insert fail rather than no-op.

INSERT INTO roles (id, name, description, created_at)
SELECT 'role-vendor-admin', 'VENDOR_ADMIN', 'VENDOR_ADMIN role',
       DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM roles WHERE id = 'role-vendor-admin')
  AND NOT EXISTS (SELECT 1 FROM roles WHERE name = 'VENDOR_ADMIN');

-- 3. Grants -----------------------------------------------------------------
-- VENDOR_ADMIN gets tenant.manage, matching seed.ts's ROLES entry.

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.code = 'tenant.manage'
WHERE r.name = 'VENDOR_ADMIN'
  AND NOT EXISTS (
    SELECT 1 FROM role_permissions rp
    WHERE rp.role_id = r.id AND rp.permission_id = p.id
  );

-- SUPER_ADMIN gets the two sale-lifecycle permissions. On a fresh database
-- seed.ts expands SUPER_ADMIN's '*' into ALL_PERMISSIONS, so it already holds
-- these; this brings an older database level with a fresh one.
--
-- DELIBERATELY NOT GRANTED HERE: tenant.manage. seed.ts's '*' expansion does
-- hand it to SUPER_ADMIN on a fresh database, and because createTenant() gives
-- every new tenant's admin user role-super-admin, that grant would let any
-- pharmacy's own admin pass authorizeExact('tenant.manage') and administer
-- every other tenant in the vendor portal. Replicating it here would spread a
-- privilege-escalation bug to existing installs. The seed-side expansion needs
-- its own fix; this migration must not widen the blast radius.

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.code IN ('sales.return', 'sales.void')
WHERE r.name = 'SUPER_ADMIN'
  AND NOT EXISTS (
    SELECT 1 FROM role_permissions rp
    WHERE rp.role_id = r.id AND rp.permission_id = p.id
  );

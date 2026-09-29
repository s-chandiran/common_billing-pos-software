-- 034_backup_permissions_vendor_only.sql
-- Moves `backups.create` / `backups.restore` out of the pharmacy administrator's reach.
--
-- WHY
-- BackupService.createBackup() shells out to `mysqldump <database>` — the WHOLE database.
-- One MySQL database holds every pharmacy on the platform, and `shop_id` is the only thing
-- separating them, so the artefact this produces contains every tenant's products, sales,
-- customers, patient names and password hashes. The `backups.<shop_id>.sql` filename made it
-- look shop-scoped; it never was, and `BackupService.listBackups()` scoping its ROWS by
-- shop_id does not scope the DUMP.
--
-- `provisionTenant()` assigns `role-super-admin` to every tenant administrator, and
-- `POST /v1/auth/signup` is public and unverified — so before this migration, anyone who
-- signed up for a trial could trigger unlimited whole-platform dumps (a disk-fill DoS at
-- minimum; a full cross-tenant disclosure if the file is ever exposed). Backing up the
-- platform is a vendor operation, not a pharmacy one.
--
-- WHAT CHANGES
-- Both codes stay in the catalogue — VENDOR_ADMIN needs them — and are granted to
-- `role-vendor-admin`. The grants to `role-super-admin` are deleted. The routes now gate
-- with authorizeExact('backups.create'), which (unlike authorize()) does not honour
-- SUPER_ADMIN's '*' wildcard, so revoking the row is what actually takes effect.
--
-- This is the same shape as 031 § 4: additive inserts guarded by NOT EXISTS, plus one
-- explicit DELETE that is the security fix itself. Idempotent — safe to re-run, and correct
-- whether or not the rows exist. Timestamps use the ISO-8601 shape the application writes,
-- matching 028/029/031.

-- 1. Make sure both permissions exist (a database seeded before they were catalogued) ----

INSERT INTO permissions (id, code, description, created_at)
SELECT * FROM (
  SELECT UUID() AS id, 'backups.create' AS code, 'Create backups (vendor only)' AS description,
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z') AS created_at
) AS t WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'backups.create');

INSERT INTO permissions (id, code, description, created_at)
SELECT * FROM (
  SELECT UUID(), 'backups.restore', 'Restore backups (vendor only)',
         DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
) AS t WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'backups.restore');

-- Refresh the descriptions on databases that catalogued these before they were vendor-only,
-- so the stored text matches seed.ts rather than quietly disagreeing with it.
UPDATE permissions SET description = 'Create backups (vendor only)' WHERE code = 'backups.create';
UPDATE permissions SET description = 'Restore backups (vendor only)' WHERE code = 'backups.restore';

-- 2. Grant them to VENDOR_ADMIN ----------------------------------------------
-- role-vendor-admin is created by 028; guarded so this file does not depend on the order.

INSERT INTO role_permissions (role_id, permission_id)
SELECT 'role-vendor-admin', p.id
FROM permissions p
WHERE p.code = 'backups.create'
  AND EXISTS (SELECT 1 FROM roles r WHERE r.id = 'role-vendor-admin')
  AND NOT EXISTS (
    SELECT 1 FROM role_permissions rp
    WHERE rp.role_id = 'role-vendor-admin' AND rp.permission_id = p.id
  );

INSERT INTO role_permissions (role_id, permission_id)
SELECT 'role-vendor-admin', p.id
FROM permissions p
WHERE p.code = 'backups.restore'
  AND EXISTS (SELECT 1 FROM roles r WHERE r.id = 'role-vendor-admin')
  AND NOT EXISTS (
    SELECT 1 FROM role_permissions rp
    WHERE rp.role_id = 'role-vendor-admin' AND rp.permission_id = p.id
  );

-- 3. Revoke them from SUPER_ADMIN --------------------------------------------
-- The non-additive statement, and the fix itself. SUPER_ADMIN is the PHARMACY
-- administrator role — held by every tenant admin, including self-signups.

DELETE rp
FROM role_permissions rp
JOIN roles r ON r.id = rp.role_id
JOIN permissions p ON p.id = rp.permission_id
WHERE r.id = 'role-super-admin'
  AND p.code IN ('backups.create', 'backups.restore');

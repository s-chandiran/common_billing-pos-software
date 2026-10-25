-- 051_cashier_return_void_permissions.sql
--
-- Grants CASHIER the sales.return/sales.void permissions added to its seed.ts
-- permission list in this change, so a shop's existing cashiers can process a
-- partial/full sale return or void from the new Sales screen UI without a
-- SUPER_ADMIN logging in to do it for them.
--
-- Why a migration and not just the seed.ts edit: seed.ts's roles/permissions
-- block only runs on an empty database (see 028/031) — any database already
-- seeded never re-reads seed.ts's permission lists. Both permissions already
-- exist in the `permissions` table (seeded originally, backfilled for older
-- databases by 028), so this migration only needs to add the two
-- role_permissions grants for role-cashier, following the exact idempotent
-- pattern 031 established: INSERT ... SELECT ... WHERE NOT EXISTS, safe to
-- re-run and safe on a freshly seeded database where seed.ts already wrote
-- these rows.

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p
  ON p.code IN ('sales.return', 'sales.void')
WHERE r.id = 'role-cashier'
  AND NOT EXISTS (
    SELECT 1 FROM role_permissions rp
    WHERE rp.role_id = r.id AND rp.permission_id = p.id
  );

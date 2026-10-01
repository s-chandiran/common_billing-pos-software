-- 038_user_seats.sql
-- Paid user-seat licensing, mirroring 032_pos_terminals.sql's POS terminal entitlement:
--
--   entitlement = license_plans.included_user_seats + tenants.extra_user_seats   (computed, never stored)
--   active users (across the tenant's shops) <= entitlement
--
-- User seats and POS terminal seats are independent entitlements — a customer can buy more
-- of one without touching the other. The subscription's included seat is simply consumed by
-- whichever user occupies it first (in practice the SUPER_ADMIN created at signup); there is
-- no per-role carve-out in the schema or the count.

ALTER TABLE license_plans
  ADD COLUMN included_user_seats INT NOT NULL DEFAULT 1;

ALTER TABLE tenants
  ADD COLUMN extra_user_seats INT NOT NULL DEFAULT 0;

-- users.manage: pharmacy-level (NOT vendor-only), granted to SUPER_ADMIN.
INSERT INTO permissions (id, code, description, created_at)
SELECT UUID(), 'users.manage', 'Create and manage additional logins for this shop, within the paid seat limit',
       DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'users.manage');

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.code = 'users.manage'
WHERE r.name = 'SUPER_ADMIN'
  AND NOT EXISTS (
    SELECT 1 FROM role_permissions rp
    WHERE rp.role_id = r.id AND rp.permission_id = p.id
  );

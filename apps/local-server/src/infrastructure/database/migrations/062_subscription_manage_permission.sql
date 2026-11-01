-- 062_subscription_manage_permission.sql
-- subscription.manage: request/cancel a licence renewal for the caller's own pharmacy
-- (docs/domain/subscription-renewal.md). Pharmacy-level, NOT vendor-only; granted to SUPER_ADMIN
-- exactly as users.manage was in 038. Idempotent per statement (NOT EXISTS), safe to re-run.

INSERT INTO permissions (id, code, description, created_at)
SELECT UUID(), 'subscription.manage', 'Request and track subscription renewals for this pharmacy',
       DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'subscription.manage');

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.code = 'subscription.manage'
WHERE r.name = 'SUPER_ADMIN'
  AND NOT EXISTS (
    SELECT 1 FROM role_permissions rp
    WHERE rp.role_id = r.id AND rp.permission_id = p.id
  );

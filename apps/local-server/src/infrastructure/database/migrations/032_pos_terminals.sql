-- 032_pos_terminals.sql
-- Per-pharmacy POS terminal licensing.
--
--   entitlement = license_plans.included_terminals + tenants.extra_terminals   (computed, never stored)
--   active terminals + unexpired PENDING pairings <= entitlement
--
-- A terminal is a registered browser/device installation. Its credential (the device key)
-- is random; only SHA-256(device_key) and a display prefix are stored. It is NOT hardware
-- DRM. Pairing codes are a separate, single-use, 15-minute value and never authenticate.
--
-- Lifecycle: PENDING (pairing only) -> ACTIVE -> REVOKED. ACTIVE always has a key hash.
--
-- Existing terminal rows are kept (sales/idempotency FKs point at them) but marked REVOKED:
-- they have no device key, so every existing device registers once and gets a fresh ACTIVE row.

ALTER TABLE terminals
  ADD COLUMN status             VARCHAR(16) NOT NULL DEFAULT 'REVOKED',
  ADD COLUMN device_key_hash    VARCHAR(64) NULL,
  ADD COLUMN key_prefix         VARCHAR(16) NULL,
  ADD COLUMN pairing_code       VARCHAR(16) NULL,
  ADD COLUMN pairing_expires_at VARCHAR(32) NULL,
  ADD COLUMN registered_at      VARCHAR(32) NULL,
  ADD COLUMN last_seen_at       VARCHAR(32) NULL,
  ADD UNIQUE KEY uq_terminals_device_key_hash (device_key_hash),
  ADD UNIQUE KEY uq_terminals_pairing_code (pairing_code);

UPDATE terminals SET status = 'REVOKED', is_active = 0;

ALTER TABLE license_plans
  ADD COLUMN included_terminals INT NOT NULL DEFAULT 1;

ALTER TABLE tenants
  ADD COLUMN extra_terminals INT NOT NULL DEFAULT 0;

-- terminals.manage: pharmacy-level (NOT vendor-only), granted to SUPER_ADMIN.
INSERT INTO permissions (id, code, description, created_at)
SELECT UUID(), 'terminals.manage', 'Register, pair and revoke POS terminals',
       DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'terminals.manage');

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.code = 'terminals.manage'
WHERE r.name = 'SUPER_ADMIN'
  AND NOT EXISTS (
    SELECT 1 FROM role_permissions rp
    WHERE rp.role_id = r.id AND rp.permission_id = p.id
  );

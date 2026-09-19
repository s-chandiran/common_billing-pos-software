-- 029_app_settings_and_integrations_permission.sql
-- Per-shop integration configuration (WhatsApp credentials and notification toggles)
-- plus the SUPER_ADMIN-only permission that guards it.
--
-- Why a separate table and not more columns on `shops`: `shops` is read on every
-- receipt render and by getShopSettings(), whose result is returned to any caller
-- holding `settings.view`. Integration secrets must never ride along in that payload.
--
-- TENANT INVARIANT: every row here belongs to exactly one shop. `shop_id` is part of
-- the unique key and of every query. Pharmacy A's access token must never be read,
-- decrypted or sent for Pharmacy B. Secret values are additionally bound by AES-GCM
-- AAD to their own (shop_id, setting_group, setting_key), so a ciphertext copied into
-- another shop's row fails to decrypt rather than silently succeeding.

CREATE TABLE IF NOT EXISTS app_settings (
  id                 VARCHAR(36) PRIMARY KEY NOT NULL,
  shop_id            VARCHAR(36) NOT NULL,
  setting_group      VARCHAR(40) NOT NULL COMMENT 'whatsapp | notifications',
  setting_key        VARCHAR(80) NOT NULL COMMENT 'full key, e.g. whatsapp.access_token',
  value_type         ENUM('string','int','bool','json') NOT NULL DEFAULT 'string',
  value_text         TEXT NULL COMMENT 'plaintext; NULL when is_secret = 1',
  value_encrypted    VARBINARY(2048) NULL COMMENT 'AES-256-GCM: keyId(1)||iv(12)||tag(16)||ciphertext',
  is_secret          TINYINT(1) NOT NULL DEFAULT 0,
  secret_hint        VARCHAR(16) NULL COMMENT 'last 4 chars for UI display only, never the value',
  updated_by_user_id VARCHAR(36) NULL,
  created_at         VARCHAR(32) NOT NULL,
  updated_at         VARCHAR(32) NOT NULL,
  UNIQUE KEY uq_app_settings (shop_id, setting_group, setting_key),
  INDEX idx_app_settings_group (shop_id, setting_group)
) ENGINE=InnoDB;

-- New permission, granted to SUPER_ADMIN only.
--
-- seed.ts's seedRbac() now writes the RBAC catalogue row by row (inserting only what is
-- missing) rather than under an `IF (SELECT COUNT(*) FROM roles) = 0` guard, so adding a
-- permission to ALL_PERMISSIONS does reach an already-seeded database on the next start.
-- This block is belt-and-braces for that: it makes the grant part of the schema history
-- instead of depending on seeding having run, and it follows 028's idempotent NOT EXISTS
-- pattern so running it twice, or on a freshly seeded database, is a no-op.
INSERT INTO permissions (id, code, description, created_at)
SELECT UUID(), 'settings.integrations', 'View and edit integration configuration (WhatsApp)',
       DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z')
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'settings.integrations');

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.code = 'settings.integrations'
WHERE r.name = 'SUPER_ADMIN'
  AND NOT EXISTS (
    SELECT 1 FROM role_permissions rp
    WHERE rp.role_id = r.id AND rp.permission_id = p.id
  );

-- DELIBERATELY NOT GRANTED to CASHIER, INVENTORY_MANAGER or VENDOR_ADMIN.
--
-- NOTE: the routes ALSO require roleName = 'SUPER_ADMIN' via requireRole(), so granting
-- this permission to some other role later does NOT open the integration-credentials
-- screen. The business rule is role-based, not permission-based; the permission exists
-- so the gate reads like every other gate in the codebase.

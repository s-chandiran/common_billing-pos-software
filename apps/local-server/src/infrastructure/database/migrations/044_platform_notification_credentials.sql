-- 044_platform_notification_credentials.sql
-- Runtime-configurable provider connection details (SMTP, Meta WhatsApp) for the platform
-- notifications sent before a pharmacy exists, set from the vendor-admin Notifications page.
--
-- Kept SEPARATE from platform_notification_settings (043) on purpose:
--   platform_notification_settings    = "what is allowed"  (state: on/off, sandbox/live, events)
--   platform_notification_credentials = "how we connect"   (host, username, tokens, ...)
--
-- A row holds EITHER a plain value (host, port, username, template name, ...) in value_plain OR a
-- secret (SMTP password, WhatsApp access token) in value_encrypted — never both. Secrets are
-- AES-256-GCM encrypted by infrastructure/security/secret-box.ts before they reach this table; the
-- master key (SETTINGS_ENCRYPTION_KEY) lives in the server environment and is NEVER stored here, so a
-- copy of this table alone does not reveal a credential. Each ciphertext is bound (AAD) to its own
-- provider + key, so a value copied into a different row fails to decrypt.
--
-- No shop_id / tenant_id: platform-wide, like platform_notification_settings. The set of legal
-- (provider, credential_key) pairs is enforced in application/platform-notification-credentials.service.ts.
-- Nothing is seeded: with no rows the platform falls back to the SMTP_* / WA_PLATFORM_* environment.

CREATE TABLE IF NOT EXISTS platform_notification_credentials (
  provider         VARCHAR(16)  NOT NULL,
  credential_key   VARCHAR(48)  NOT NULL,
  value_plain      VARCHAR(512) NULL,
  value_encrypted  BLOB         NULL,
  updated_by       VARCHAR(36),
  updated_at       VARCHAR(32)  NOT NULL,
  PRIMARY KEY (provider, credential_key)
) ENGINE=InnoDB;

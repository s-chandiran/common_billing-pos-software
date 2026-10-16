-- 043_platform_notification_settings.sql
-- Platform-wide switches for the notifications sent BEFORE a pharmacy exists (signup
-- verification codes, the welcome / Pharmacy Code message). Controlled from the vendor-admin
-- portal (Notifications page).
--
-- This table holds STATE, never credentials: SMTP and WhatsApp secrets stay in the server
-- environment (SMTP_*, WA_PLATFORM_*) and must never be written here.
--
-- Deliberately no shop_id / tenant_id: these settings belong to the platform, not to a
-- pharmacy. (`app_settings` is per-shop and holds encrypted per-shop secrets, so it is not
-- reused.) `updated_by` is the vendor admin's user id.
--
-- Everything defaults to disabled / sandbox. A missing row is read as that same default by the
-- service, so the seed below is a convenience for operators looking at the table, not a
-- requirement. The allowed keys and values are enforced in
-- application/platform-notification-settings.service.ts.

CREATE TABLE IF NOT EXISTS platform_notification_settings (
  setting_key   VARCHAR(64) PRIMARY KEY NOT NULL,
  setting_value VARCHAR(16) NOT NULL,
  updated_by    VARCHAR(36),
  updated_at    VARCHAR(32) NOT NULL
) ENGINE=InnoDB;

INSERT IGNORE INTO platform_notification_settings (setting_key, setting_value, updated_by, updated_at) VALUES
  ('email.enabled',                'false',   NULL, '2026-01-01T00:00:00.000Z'),
  ('email.mode',                   'sandbox', NULL, '2026-01-01T00:00:00.000Z'),
  ('whatsapp.enabled',             'false',   NULL, '2026-01-01T00:00:00.000Z'),
  ('whatsapp.mode',                'sandbox', NULL, '2026-01-01T00:00:00.000Z'),
  ('event.signup_otp.email',       'false',   NULL, '2026-01-01T00:00:00.000Z'),
  ('event.signup_otp.whatsapp',    'false',   NULL, '2026-01-01T00:00:00.000Z'),
  ('event.welcome.email',          'false',   NULL, '2026-01-01T00:00:00.000Z'),
  ('event.welcome.whatsapp',       'false',   NULL, '2026-01-01T00:00:00.000Z');

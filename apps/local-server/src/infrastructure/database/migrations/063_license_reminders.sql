-- 063_license_reminders.sql
-- One row per (licence, reminder kind) actually sent, so the daily job never emails the same
-- warning twice for the same licence. A renewal creates a new licence row, which naturally
-- starts a fresh set of reminders. Kinds: D7, D3, D1 (days before expiry) and EXPIRED.
-- Single statement, safe to re-run.

CREATE TABLE IF NOT EXISTS license_reminders (
  id          VARCHAR(36) PRIMARY KEY NOT NULL,
  tenant_id   VARCHAR(36) NOT NULL,
  license_id  VARCHAR(36) NOT NULL,
  kind        VARCHAR(8) NOT NULL,
  sent_to     VARCHAR(255) NOT NULL,
  created_at  VARCHAR(32) NOT NULL,
  CHECK (kind IN ('D7', 'D3', 'D1', 'EXPIRED')),
  UNIQUE KEY uq_license_reminders_license_kind (license_id, kind),
  INDEX idx_license_reminders_tenant (tenant_id)
) ENGINE=InnoDB;

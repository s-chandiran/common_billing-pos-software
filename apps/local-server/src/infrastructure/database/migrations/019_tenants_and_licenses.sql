-- 019_tenants_and_licenses.sql
-- Multi-tenancy foundation: tenants + licenses tables.
-- Deliberately does NOT touch shops/users yet — shops.tenant_id is added in
-- 020, since the SYSTEM/DEFAULT shop assignment only makes sense once that
-- column (and its FK target relationship) actually exists.

CREATE TABLE IF NOT EXISTS tenants (
  id                VARCHAR(36) PRIMARY KEY NOT NULL,
  tenant_code       VARCHAR(64) NOT NULL,
  display_name      VARCHAR(255) NOT NULL,
  contact_name      VARCHAR(255),
  contact_phone     VARCHAR(32),
  contact_email     VARCHAR(255),
  is_active         TINYINT(1) NOT NULL DEFAULT 1,
  is_system_tenant  TINYINT(1) NOT NULL DEFAULT 0,
  created_at        VARCHAR(32) NOT NULL,
  updated_at        VARCHAR(32) NOT NULL,
  UNIQUE KEY uq_tenants_tenant_code (tenant_code)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS licenses (
  id           VARCHAR(36) PRIMARY KEY NOT NULL,
  tenant_id    VARCHAR(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  license_key  VARCHAR(64) NOT NULL,
  issued_at    VARCHAR(32) NOT NULL,
  expires_at   VARCHAR(32) NOT NULL,
  status       VARCHAR(16) NOT NULL DEFAULT 'ACTIVE',
  notes        VARCHAR(255),
  created_at   VARCHAR(32) NOT NULL,
  updated_at   VARCHAR(32) NOT NULL,
  UNIQUE KEY uq_licenses_license_key (license_key)
) ENGINE=InnoDB;

CREATE INDEX idx_licenses_tenant_issued ON licenses(tenant_id, issued_at DESC);

-- Seed the SYSTEM tenant (for vendor-admin accounts, never license-checked)
-- and the DEFAULT tenant (the pharmacy already live in production), plus a
-- long-lived license for DEFAULT so the live deployment never sees
-- LICENSE_EXPIRED the moment enforcement ships (grace period is only 7 days).
INSERT IGNORE INTO tenants (id, tenant_code, display_name, is_active, is_system_tenant, created_at, updated_at)
VALUES
  ('tenant-system', 'SYSTEM', 'POS Vendor Administration', 1, 1, UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  ('tenant-0', 'DEFAULT', 'Default Pharmacy', 1, 0, UTC_TIMESTAMP(), UTC_TIMESTAMP());

INSERT IGNORE INTO licenses (id, tenant_id, license_key, issued_at, expires_at, status, notes, created_at, updated_at)
VALUES (
  'license-tenant-0-initial',
  'tenant-0',
  'DEFAULT-BOOTSTRAP-LICENSE',
  UTC_TIMESTAMP(),
  DATE_ADD(UTC_TIMESTAMP(), INTERVAL 2 YEAR),
  'ACTIVE',
  'Auto-issued for the pre-existing single-tenant deployment during multi-tenant rollout.',
  UTC_TIMESTAMP(),
  UTC_TIMESTAMP()
);

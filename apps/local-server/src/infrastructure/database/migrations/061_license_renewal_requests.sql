-- 061_license_renewal_requests.sql
-- A pharmacy's request to renew its subscription, paid by UPI outside the app and approved by the
-- vendor admin (docs/domain/subscription-renewal.md). Approving calls the same license-extension
-- code as the vendor's direct renew, so `licenses` stays the only record of entitlement.
--
-- Two rules are enforced by the database, not just by service code, because two concurrent
-- requests would otherwise both pass an application-level check:
--   open_key  -> at most ONE PENDING request per tenant
--   ref_key   -> a payment reference can back only one live (PENDING/APPROVED) request across ALL
--                tenants; a REJECTED or CANCELLED request releases its reference
-- Both are STORED generated columns (portable to MariaDB, which Hostinger runs); NULL never
-- collides in a UNIQUE index, which is what lets finished requests coexist.
-- Single statement, so it is safe to re-run (see the migration idempotency gotcha).

CREATE TABLE IF NOT EXISTS license_renewal_requests (
  id                VARCHAR(36) PRIMARY KEY NOT NULL,
  tenant_id         VARCHAR(36) NOT NULL,
  shop_id           VARCHAR(36) NOT NULL,
  plan_code         VARCHAR(20) NOT NULL,
  amount_paise      BIGINT NOT NULL,
  payment_reference VARCHAR(64) NOT NULL,
  proof_path        VARCHAR(255) NULL,
  status            VARCHAR(12) NOT NULL DEFAULT 'PENDING',
  requested_by      VARCHAR(36) NULL,
  decided_by        VARCHAR(36) NULL,
  decided_at        VARCHAR(32) NULL,
  reject_reason     VARCHAR(255) NULL,
  license_id        VARCHAR(36) NULL,
  created_at        VARCHAR(32) NOT NULL,
  updated_at        VARCHAR(32) NOT NULL,
  open_key VARCHAR(36) GENERATED ALWAYS AS (CASE WHEN status = 'PENDING' THEN tenant_id ELSE NULL END) STORED,
  ref_key  VARCHAR(64) GENERATED ALWAYS AS (CASE WHEN status IN ('PENDING', 'APPROVED') THEN payment_reference ELSE NULL END) STORED,
  CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  CHECK (amount_paise > 0),
  UNIQUE KEY uq_renewal_requests_open (open_key),
  UNIQUE KEY uq_renewal_requests_ref (ref_key),
  INDEX idx_renewal_requests_tenant (tenant_id, created_at),
  INDEX idx_renewal_requests_status (status, created_at)
) ENGINE=InnoDB;

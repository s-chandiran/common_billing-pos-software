-- 020_tenant_id_columns.sql
-- Add tenant_id to shops ONLY, one level above shop_id, mirroring the
-- nullable -> backfill -> NOT NULL shape of 009_multishop_columns.sql.
-- No other table gets tenant_id — everything else keeps only shop_id;
-- tenant identity is always derivable by joining through shops.tenant_id.

SET FOREIGN_KEY_CHECKS = 0;

ALTER TABLE shops ADD COLUMN tenant_id VARCHAR(36) NULL AFTER id;

-- Backfill every existing (pre-multi-tenant) shop onto the DEFAULT tenant.
UPDATE shops SET tenant_id = 'tenant-0' WHERE tenant_id IS NULL;

-- Create the SYSTEM tenant's shop + terminal now that shops.tenant_id exists.
-- Vendor-admin users are seeded (via seed.ts) against this shop, so their
-- login is never subject to a customer tenant's license state.
INSERT IGNORE INTO shops (id, tenant_id, name, business_type, tax_config_json, invoice_prefix, created_at, updated_at)
VALUES (
  'shop-system',
  'tenant-system',
  'POS Vendor Administration',
  'RETAIL',
  '{"defaultTaxPercent":0}',
  'SYS',
  UTC_TIMESTAMP(),
  UTC_TIMESTAMP()
);

INSERT IGNORE INTO terminals (id, shop_id, name, is_active, created_at)
VALUES ('terminal-system', 'shop-system', 'Vendor Admin Console', 1, UTC_TIMESTAMP());

ALTER TABLE shops MODIFY COLUMN tenant_id VARCHAR(36) NOT NULL;
ALTER TABLE shops
  ADD CONSTRAINT fk_shops_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT;

CREATE INDEX idx_shops_tenant_id ON shops(tenant_id);

SET FOREIGN_KEY_CHECKS = 1;

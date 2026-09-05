-- 021_customers_is_active.sql
-- Soft delete for customers, mirroring products.is_active (which the catalog
-- screen already deletes through). A hard DELETE is not an option here:
-- sales.customer_id is ON DELETE RESTRICT (008_customers_audit_logs.sql), so
-- deleting would fail for exactly the customers that matter most — the ones
-- who have actually been billed.
--
-- Existing rows are all active; the column is NOT NULL DEFAULT 1 so no
-- backfill step is needed.

ALTER TABLE customers ADD COLUMN is_active TINYINT(1) NOT NULL DEFAULT 1;

-- Directory listing is always scoped by shop and filtered to active rows.
CREATE INDEX idx_customers_shop_active ON customers(shop_id, is_active);

-- Phone is the natural lookup key at the counter and the duplicate-check key
-- on create, so it gets its own composite index rather than a UNIQUE:
-- duplicate phones are rejected in the service, but historical rows may
-- already violate that and a UNIQUE constraint would fail this migration.
CREATE INDEX idx_customers_shop_phone ON customers(shop_id, phone);

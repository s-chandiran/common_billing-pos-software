-- 067_sale_parent_link.sql
-- Add-on bills (docs/domain/sale-add-on-bill.md): a new sale for extra items, linked to the
-- original ("root") sale of the same shop and shop-local day. The parent row is never written;
-- children are found by (shop_id, parent_sale_id). No FK, matching the app-enforced,
-- shop-scoped link pattern used elsewhere — createSaleAtomic() verifies the parent.
-- Two DDL statements, each guarded so a partially applied file can be re-run safely.

SET @col_exists := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE() AND table_name = 'sales' AND column_name = 'parent_sale_id'
);
SET @sql := IF(@col_exists = 0,
  'ALTER TABLE sales ADD COLUMN parent_sale_id VARCHAR(36) NULL',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @idx_exists := (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'sales' AND index_name = 'idx_sales_shop_parent'
);
SET @sql := IF(@idx_exists = 0,
  'CREATE INDEX idx_sales_shop_parent ON sales (shop_id, parent_sale_id)',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

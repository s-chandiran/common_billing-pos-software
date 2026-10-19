-- 007_rename_payments_idempotency.sql
-- Align table names with 02_DATABASE_FOUNDATION contract
-- MySQL dialect (migrated from SQLite)
--
-- Each step below is guarded by an information_schema existence check before running as
-- dynamic SQL (PREPARE/EXECUTE/DEALLOCATE PREPARE). This makes the whole file safe to re-run
-- from any partial state.
--
-- Why this matters: this file originally ran its DROP INDEX before its CREATE INDEX, which
-- failed on Hostinger's MySQL ("needed in a foreign key constraint" — InnoDB refuses to drop
-- the last index covering a live FK). MySQL auto-commits each DDL statement individually (there
-- is no transaction wrapping this whole multi-statement file — see migrate.ts), so by the time
-- that error aborted the file, the two RENAME statements below had already committed
-- permanently, but migrate.ts never recorded this file as applied (the INSERT into
-- _schema_migrations only runs after the whole file succeeds). Every subsequent restart retried
-- the file from the top and failed immediately on `ALTER TABLE sale_payments RENAME TO
-- payments`, since sale_payments no longer existed. The guards below let the file detect and
-- skip whatever already happened, so it can finally complete and get recorded as applied,
-- regardless of which of the four steps a prior attempt stopped on.

-- Step 1: sale_payments -> payments
SET @tbl_exists := (
  SELECT COUNT(*) FROM information_schema.tables
  WHERE table_schema = DATABASE() AND table_name = 'sale_payments'
);
SET @sql := IF(@tbl_exists > 0, 'ALTER TABLE sale_payments RENAME TO payments', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Step 2: idempotency_requests -> idempotency_records
SET @tbl_exists := (
  SELECT COUNT(*) FROM information_schema.tables
  WHERE table_schema = DATABASE() AND table_name = 'idempotency_requests'
);
SET @sql := IF(@tbl_exists > 0, 'ALTER TABLE idempotency_requests RENAME TO idempotency_records', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Step 3: create the replacement index before dropping the old one. idx_sale_payments_sale_id
-- is the only index covering payments.sale_id's foreign key to sales(id), and InnoDB refuses to
-- drop the last index backing a live FK. Creating idx_payments_sale first keeps the FK
-- continuously covered.
SET @idx_exists := (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'payments' AND index_name = 'idx_payments_sale'
);
SET @sql := IF(@idx_exists = 0, 'CREATE INDEX idx_payments_sale ON payments(sale_id)', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Step 4: drop the old index, now that idx_payments_sale already covers the FK.
SET @idx_exists := (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'payments' AND index_name = 'idx_sale_payments_sale_id'
);
SET @sql := IF(@idx_exists > 0, 'DROP INDEX idx_sale_payments_sale_id ON payments', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

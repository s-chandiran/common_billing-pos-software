-- 007_rename_payments_idempotency.sql
-- Align table names with 02_DATABASE_FOUNDATION contract
-- MySQL dialect (migrated from SQLite)

ALTER TABLE sale_payments RENAME TO payments;

ALTER TABLE idempotency_requests RENAME TO idempotency_records;

-- Create the replacement index before dropping the old one: idx_sale_payments_sale_id
-- is the only index covering payments.sale_id's foreign key to sales(id), and InnoDB
-- refuses to drop the last index backing a live FK ("needed in a foreign key
-- constraint"). Creating idx_payments_sale first keeps the FK continuously covered.
CREATE INDEX idx_payments_sale ON payments(sale_id);
DROP INDEX idx_sale_payments_sale_id ON payments;

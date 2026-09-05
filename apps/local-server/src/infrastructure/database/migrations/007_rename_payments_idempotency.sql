-- 007_rename_payments_idempotency.sql
-- Align table names with 02_DATABASE_FOUNDATION contract
-- MySQL dialect (migrated from SQLite)

ALTER TABLE sale_payments RENAME TO payments;

ALTER TABLE idempotency_requests RENAME TO idempotency_records;

DROP INDEX idx_sale_payments_sale_id ON payments;
CREATE INDEX idx_payments_sale ON payments(sale_id);

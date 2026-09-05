-- 013_purchase_invoice_columns.sql
-- Columns copied from supplier purchase bills so GST sale invoices can print them.

ALTER TABLE products ADD COLUMN hsn_code VARCHAR(16) NULL;
ALTER TABLE products ADD COLUMN pack_size VARCHAR(64) NULL;

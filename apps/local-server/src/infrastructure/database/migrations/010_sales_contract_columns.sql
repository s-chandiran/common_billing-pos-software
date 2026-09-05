-- 010_sales_contract_columns.sql
-- sales.user_id, header tax/discount, sale_items.tax_paise, payments.created_at
-- MySQL dialect (migrated from SQLite)

ALTER TABLE sales RENAME COLUMN created_by TO user_id;

ALTER TABLE sales ADD COLUMN tax_paise BIGINT NOT NULL DEFAULT 0 CHECK (tax_paise >= 0);
ALTER TABLE sales ADD COLUMN discount_paise BIGINT NOT NULL DEFAULT 0 CHECK (discount_paise >= 0);

ALTER TABLE sale_items ADD COLUMN tax_paise BIGINT NOT NULL DEFAULT 0 CHECK (tax_paise >= 0);

ALTER TABLE payments ADD COLUMN created_at VARCHAR(32);

UPDATE payments
SET created_at = (
  SELECT s.created_at FROM sales s WHERE s.id = payments.sale_id
)
WHERE created_at IS NULL;

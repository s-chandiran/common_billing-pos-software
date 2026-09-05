-- 017_shop_logo.sql
-- Optional shop logo shown on the Settings screen and on printed invoices.

ALTER TABLE shops ADD COLUMN logo_path TEXT;

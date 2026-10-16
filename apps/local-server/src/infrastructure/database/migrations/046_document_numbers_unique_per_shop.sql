-- 046_document_numbers_unique_per_shop.sql
-- Invoice, return and void numbers are generated PER SHOP and PER DAY
-- (invoice_sequences / return_sequences are keyed by shop_id), so every pharmacy's first
-- bill of a day is INV-<date>-001. The unique keys from 005/018 covered the number alone,
-- i.e. were database-wide: once one pharmacy sold, every other pharmacy's first sale/return/
-- void of the same day failed with ER_DUP_ENTRY (HTTP 500).
--
-- Uniqueness is now (shop_id, number). The new key is added BEFORE the old one is dropped,
-- so the number is never left without a uniqueness guarantee. Existing data cannot violate
-- the new key: it is strictly weaker than the old one.

ALTER TABLE sales ADD UNIQUE KEY uq_sales_shop_invoice_number (shop_id, invoice_number);
ALTER TABLE sales DROP INDEX uq_sales_invoice_number;

ALTER TABLE sale_returns ADD UNIQUE KEY uq_sale_returns_shop_return_number (shop_id, return_number);
ALTER TABLE sale_returns DROP INDEX uq_sale_returns_return_number;

ALTER TABLE sale_voids ADD UNIQUE KEY uq_sale_voids_shop_void_number (shop_id, void_number);
ALTER TABLE sale_voids DROP INDEX uq_sale_voids_void_number;

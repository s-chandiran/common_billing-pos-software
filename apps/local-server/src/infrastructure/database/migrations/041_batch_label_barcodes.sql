-- 041_batch_label_barcodes.sql
-- A shelf sticker is per batch, not per product. product_barcodes stays the product's own
-- code (a scan of that still uses earliest-expiry). label_barcode is a second code, unique
-- across the database, that a scan resolves to this exact batch.
--
-- Nullable so existing batches keep working until the Barcode Labels screen assigns a code.
-- MySQL unique indexes allow many NULLs, so unassigned rows do not collide with each other.

ALTER TABLE product_batches
  ADD COLUMN label_barcode VARCHAR(32) NULL,
  ADD UNIQUE KEY uq_product_batches_label_barcode (label_barcode);

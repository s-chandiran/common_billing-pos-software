-- 022_purchase_item_product_snapshot.sql
-- Snapshot of the linked catalog row, taken when purchase_invoice_items.product_id is set.
-- These are point-in-time copies, NOT a live join: editing a product later must never
-- rewrite what a past purchase invoice says was bought.
--
-- Every column is prefixed `product_` because three of them collide by name with existing
-- invoice-side columns that mean something different:
--   purchase_invoice_items.hsn_code / selling_price_paise -> parsed from the PDF / typed by
--     the reviewer, whereas product_hsn_code / product_selling_price_paise are the catalog's.
--   purchase_invoice_items.pack_size INT -> units per pack, whereas products.pack_size
--     VARCHAR(64) is a human label ("10 TAB"), stored here as product_pack_label.
--
-- All nullable: product_id itself is nullable (UNMATCHED / SKIPPED rows have no snapshot).

ALTER TABLE purchase_invoice_items
  ADD COLUMN product_sku                 VARCHAR(255) NULL,
  ADD COLUMN product_category_id         VARCHAR(36)  NULL,
  ADD COLUMN product_selling_price_paise BIGINT       NULL,
  ADD COLUMN product_is_active           TINYINT(1)   NULL,
  ADD COLUMN product_is_pharmacy         TINYINT(1)   NULL,
  ADD COLUMN product_gst_rate_percent    REAL         NULL,
  ADD COLUMN product_hsn_code            VARCHAR(16)  NULL,
  ADD COLUMN product_pack_label          VARCHAR(64)  NULL;

-- Deliberately no FK on product_category_id: a category deleted later must not block the
-- delete or retroactively null out a historical snapshot.

-- Backfill rows that are already matched to a product.
UPDATE purchase_invoice_items i
JOIN products p ON p.id = i.product_id
SET
  i.product_sku                 = p.sku,
  i.product_category_id         = p.category_id,
  i.product_selling_price_paise = p.selling_price_paise,
  i.product_is_active           = p.is_active,
  i.product_is_pharmacy         = p.is_pharmacy,
  i.product_gst_rate_percent    = p.gst_rate_percent,
  i.product_hsn_code            = p.hsn_code,
  i.product_pack_label          = p.pack_size;

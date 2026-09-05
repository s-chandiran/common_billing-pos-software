-- 023_purchase_item_barcode_qrcode.sql
-- Completes the catalog snapshot on purchase_invoice_items started in 022, and adds the
-- barcode / QR code links.
--
-- 1. product_qrcodes: the QR-code sibling of product_barcodes. Neither the schema nor the app
--    had any notion of a QR code before this migration, so the table starts empty.
-- 2. purchase_invoice_items.product_catalog_name: the last snapshot gap against `products`.
--    It cannot be called `product_name` — that column already exists and means the *vendor's*
--    text as parsed off the PDF, which is exactly the value a reviewer compares the catalog
--    name against. (shop_id / created_at / updated_at are deliberately not snapshotted:
--    shop_id is already implied by purchase_invoices.shop_id, and the catalog audit
--    timestamps say nothing about the purchase.)
-- 3. barcode_id / qrcode_id: real foreign keys to the code rows, NOT `product_`-prefixed
--    value copies. Unlike every other column here they are live references — renaming a
--    barcode's value later does change what a past invoice line resolves to. ON DELETE
--    RESTRICT keeps the reference from dangling; that costs nothing in practice because
--    fk_pii_product already pins the product itself with RESTRICT, so a product used on a
--    purchase invoice can never be deleted and its codes can never cascade away.

CREATE TABLE IF NOT EXISTS product_qrcodes (
  id         VARCHAR(36)  PRIMARY KEY NOT NULL,
  product_id VARCHAR(36)  NOT NULL,
  qrcode     VARCHAR(512) NOT NULL,
  created_at VARCHAR(32)  NOT NULL,
  CONSTRAINT fk_product_qrcodes_product FOREIGN KEY (product_id)
    REFERENCES products(id) ON DELETE CASCADE ON UPDATE CASCADE,
  UNIQUE KEY uq_product_qrcodes_qrcode (qrcode),
  INDEX idx_product_qrcodes_product_id (product_id)
) ENGINE=InnoDB;

ALTER TABLE purchase_invoice_items
  ADD COLUMN product_catalog_name VARCHAR(255) NULL,
  ADD COLUMN barcode_id           VARCHAR(36)  NULL,
  ADD COLUMN qrcode_id            VARCHAR(36)  NULL,
  ADD CONSTRAINT fk_pii_barcode FOREIGN KEY (barcode_id)
    REFERENCES product_barcodes(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT fk_pii_qrcode FOREIGN KEY (qrcode_id)
    REFERENCES product_qrcodes(id) ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backfill rows that are already matched to a product. A product may carry several barcodes
-- (product_barcodes is 1:many), so pick the oldest deterministically — same rule as
-- applyProductSnapshot() in purchases.repository.ts. qrcode_id stays NULL: the table is new.
UPDATE purchase_invoice_items i
JOIN products p ON p.id = i.product_id
SET
  i.product_catalog_name = p.name,
  i.barcode_id = (
    SELECT b.id FROM product_barcodes b
    WHERE b.product_id = p.id
    ORDER BY b.created_at, b.id
    LIMIT 1
  );

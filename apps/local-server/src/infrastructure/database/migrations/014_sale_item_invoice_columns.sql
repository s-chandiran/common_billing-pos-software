-- 014_sale_item_invoice_columns.sql
-- Snapshot HSN and pack onto each sale line so GST invoices stay correct
-- even if the product is edited later.

ALTER TABLE sale_items ADD COLUMN hsn_code VARCHAR(16) NULL;
ALTER TABLE sale_items ADD COLUMN pack_size VARCHAR(64) NULL;

-- 039_purchase_manual_lines.sql
-- Lets a reviewer manually add a purchase-invoice line that did not come from the parsed PDF,
-- and records scheme/discount/free-qty information for any line (manual or parsed).
--
-- WHY
-- Purchase Import Review only ever wrote rows that originated from the uploaded PDF's parse.
-- There was no way to add a line by hand (e.g. a product the vendor's PDF omitted), and no
-- column anywhere recorded a purchase scheme, a line discount, or a free-quantity component.
--
-- WHAT CHANGES
-- is_manual marks a row added by the reviewer rather than parsed from the PDF (0 for every
-- existing/PDF-parsed row). free_qty, scheme, scheme_percent, discount_percent are informational
-- only — they are captured and displayed but never fed into purchase_cost_paise/selling_price_paise
-- arithmetic; the reviewer still sets Purchase Cost directly, exactly as before this migration.
-- barcode_value is a reviewer-typed barcode override for a NEW-match manual row (never used for
-- MATCHED, which keeps its existing product's barcode). It has to be a real column, not a
-- request-only field: the saved-draft flow saves items (PUT .../items) and confirms them
-- (POST .../confirm) as two separate requests, so anything typed at save time that Confirm still
-- needs to act on must survive between them. Consumed once at Confirm to seed product_barcodes;
-- left in place afterwards as a record of what was typed, same as every other reviewed field.
--
-- All columns are nullable (except is_manual, which defaults to 0) so existing rows are unaffected.

ALTER TABLE purchase_invoice_items
  ADD COLUMN free_qty        INT           NULL,
  ADD COLUMN scheme          VARCHAR(64)   NULL,
  ADD COLUMN scheme_percent  DECIMAL(5,2)  NULL,
  ADD COLUMN discount_percent DECIMAL(5,2) NULL,
  ADD COLUMN barcode_value   VARCHAR(32)   NULL,
  ADD COLUMN is_manual       TINYINT(1)    NOT NULL DEFAULT 0;

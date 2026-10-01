-- 040_purchase_invoice_bill_discount.sql
-- Adds a whole-invoice discount and an editable "printed total" to purchase invoices.
--
-- WHY
-- purchase_invoices already stores subtotal_paise (goods), cgst_paise/sgst_paise (GST) and
-- grand_total_paise (pre-discount total), but nothing lets a reviewer apply a whole-bill
-- discount or override the final amount actually printed on the vendor's bill (rounding to
-- the nearest rupee, a supplier-granted adjustment, etc.).
--
-- WHAT CHANGES
-- bill_discount_paise: a reviewer-entered whole-invoice discount, defaults to 0 (no discount).
-- net_amount_paise: the "Total printed on the bill" value. Defaults to
-- grand_total_paise - bill_discount_paise, rounded to the nearest rupee, but the reviewer may
-- override it directly. Round-off is never stored — it is always derived for display as
-- net_amount_paise - (grand_total_paise - bill_discount_paise).

ALTER TABLE purchase_invoices
  ADD COLUMN bill_discount_paise BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN net_amount_paise    BIGINT NOT NULL DEFAULT 0;

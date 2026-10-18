-- 049_purchase_igst_and_source_cells.sql
-- An interstate invoice prints IGST instead of CGST+SGST. Those amounts stay in
-- their own columns so they are not stored as if they were CGST. source_cells
-- keeps the printed text of the row (rupees as printed, not paise).

ALTER TABLE purchase_invoice_items
  ADD COLUMN igst_percent REAL NOT NULL DEFAULT 0,
  ADD COLUMN igst_paise BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN source_cells TEXT NULL;

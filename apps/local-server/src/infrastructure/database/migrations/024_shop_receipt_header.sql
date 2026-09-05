-- 024_shop_receipt_header.sql
-- Per-shop print header configuration for the A4 invoice PDF and the 80mm receipt.
--
-- Stored as one JSON document rather than a column per field: every value here is
-- presentation-only (extra contact lines, per-line show/hide toggles, alignment,
-- footer note). Nothing queries or joins on them, and the set grows whenever the
-- header design changes — a JSON blob keeps that from being a migration each time.
--
-- NULL means "never configured": readers fall back to the built-in defaults in
-- infrastructure/receipt/header-config.ts, so existing shops keep printing without
-- a backfill. Unknown/invalid JSON is treated the same way.

ALTER TABLE shops
  ADD COLUMN receipt_header_json TEXT NULL;

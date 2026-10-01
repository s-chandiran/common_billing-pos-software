-- 035_strip_tablet_pricing.sql
-- Adds optional strip-vs-loose-tablet pricing for pharmacy products.
--
-- WHY
-- A pharmacy buys a medicine by the strip (e.g. a strip of 10 tablets), but may sell it
-- either as a whole strip or as loose tablets, at a price that does not have to be an exact
-- per-tablet division of the strip price. Strip size (tablets per strip) varies by medicine.
-- Nothing in the schema today distinguishes these two prices: products.selling_price_paise
-- and product_batches.selling_price_paise are each a single value, and products.pack_size
-- is a display-only VARCHAR label (e.g. "10 TAB"), never a number usable in arithmetic.
--
-- WHAT CHANGES
-- Adds units_per_pack (numeric tablets-per-strip) and unit_selling_price_paise (the
-- per-tablet price) to both products and product_batches, and unit_selling_price_paise to
-- purchase_invoice_items (the "Tablet Price" field on the Review Import screen). All new
-- columns are nullable and default to NULL: a product/batch that never sets strip pricing
-- keeps behaving exactly as before (single price, no strip/tablet toggle anywhere).
--
-- selling_price_paise keeps its existing meaning (whole-strip/pack price) on both tables —
-- deliberately not renamed, to avoid a wide blast radius across code that already reads it.
--
-- Invariant (enforced in application code, not a DB constraint, matching this codebase's
-- style elsewhere): when units_per_pack is set it must be > 1, and both selling_price_paise
-- and unit_selling_price_paise must be >= 0. unit_selling_price_paise is NOT required to
-- equal selling_price_paise / units_per_pack — that division is only the initial default
-- shown on the Review Import screen; once a reviewer edits it, it is stored independently
-- and must never be silently recalculated again.

ALTER TABLE products
  ADD COLUMN units_per_pack           INT    NULL,
  ADD COLUMN unit_selling_price_paise BIGINT NULL;

ALTER TABLE product_batches
  ADD COLUMN units_per_pack           INT    NULL,
  ADD COLUMN unit_selling_price_paise BIGINT NULL;

ALTER TABLE purchase_invoice_items
  ADD COLUMN unit_selling_price_paise BIGINT NULL;

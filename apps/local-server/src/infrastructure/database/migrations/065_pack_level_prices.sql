-- 065_pack_level_prices.sql
-- Exact whole-pack (strip) MRP and purchase price on each batch — docs/domain/pricing-engine.md
-- decision D3, rule R6. product_batches.mrp_paise / purchase_price_paise stay as they are: rounded
-- per-tablet figures that existing readers (sale MRP cap, reports) still use. Those cannot give the
-- strip back exactly (₹53.65 ÷ 10 = 5.365 → 537 → ₹53.70), so the strip figures as invoiced are
-- stored here.
--
-- Both columns are nullable and are deliberately NOT backfilled: a value rebuilt from the rounded
-- per-tablet figure is an estimate, and readers fall back to perTablet × unitsPerPack with
-- exact = false for NULL rows (R6). purchases.repository.ts confirm() writes both from this
-- migration on; Edit product writes them in Slice 2.
--
-- One DDL statement, so the file applies or fails as a whole (see the migration gotcha in
-- .claude/CLAUDE.md).

ALTER TABLE product_batches
  ADD COLUMN mrp_pack_paise BIGINT NULL,
  ADD COLUMN purchase_price_pack_paise BIGINT NULL;

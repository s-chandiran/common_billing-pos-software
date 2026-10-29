-- 054_batch_original_amount.sql
-- Adds the exact purchase-line amount and base-unit quantity a batch was created from, so the
-- Dashboard "Inventory Value" report can value stock exactly instead of reconstructing a total
-- from a rounded per-base-unit purchase cost (product_batches.purchase_price_paise, aka
-- costPerBase) multiplied back by quantity — which drifts from the original invoice total
-- whenever the division wasn't exact, and the drift scales with quantity. Both columns are
-- nullable: existing batches keep NULL (the report falls back to its old approximate method for
-- those), and confirm() in purchases.repository.ts writes both for every batch it creates from
-- here on, since item.amountPaise/baseQuantity are already in scope there.

ALTER TABLE product_batches
  ADD COLUMN original_amount_paise BIGINT NULL,
  ADD COLUMN original_base_quantity INT NULL;

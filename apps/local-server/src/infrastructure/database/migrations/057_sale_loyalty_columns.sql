-- 057_sale_loyalty_columns.sql
-- What a bill redeemed and earned. loyalty_discount_paise is a pure payment-method substitute
-- (like store_credit_applied_paise, migration 053): GST is computed on the full sale as usual
-- and the redeemed value just covers part of the amount due.

ALTER TABLE sales
  ADD COLUMN loyalty_points_redeemed INT NOT NULL DEFAULT 0 CHECK (loyalty_points_redeemed >= 0),
  ADD COLUMN loyalty_discount_paise BIGINT NOT NULL DEFAULT 0 CHECK (loyalty_discount_paise >= 0),
  ADD COLUMN loyalty_points_earned INT NOT NULL DEFAULT 0 CHECK (loyalty_points_earned >= 0);

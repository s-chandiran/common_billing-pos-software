-- 055_loyalty_shop_settings.sql
-- Customer loyalty points (docs/domain/customer-loyalty.md): per-shop programme settings.
-- Modelled on NodeDR POS (loyaltyEnabled / pointsPerUnit / pointValue) but integer-only:
--   loyalty_points_per_100     points earned per Rs 100 of the sale total (after redemption)
--   loyalty_point_value_paise  value of ONE point when redeemed, in paise (100 = Rs 1)
-- Off by default, so existing pharmacies see no change until they enable it.
-- One statement per migration file: MySQL auto-commits each DDL, so a multi-statement file
-- that fails midway would be retried from the top forever (see CLAUDE.md migration gotcha).

ALTER TABLE shops
  ADD COLUMN loyalty_enabled TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN loyalty_points_per_100 INT NOT NULL DEFAULT 0 CHECK (loyalty_points_per_100 >= 0),
  ADD COLUMN loyalty_point_value_paise INT NOT NULL DEFAULT 0 CHECK (loyalty_point_value_paise >= 0);

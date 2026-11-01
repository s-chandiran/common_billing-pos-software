-- 059_loyalty_points_invalidated.sql
-- The intended loyalty-point invalidation a return/void carries, independent of how much of it
-- recordLoyaltyEntry() (loyalty-ledger.ts) could actually apply to the customer's balance.
--
-- The ledger clamps the balance at 0: if a customer already redeemed points a later void/return
-- tries to take back, points_change on the EARN_REVERSAL row is the clamped (smaller, sometimes
-- zero) amount, not the full amount this return/void invalidated. Summing the ledger therefore
-- undercounts invalidation whenever a clamp occurred. These two columns record the true,
-- un-clamped amount on the transactional row itself, so "points earned, net of returns/voids"
-- can be computed as SUM(sales.loyalty_points_earned) - SUM(sale_returns.loyalty_points_invalidated)
-- - SUM(sale_voids.loyalty_points_invalidated), independent of ledger clamping.

ALTER TABLE sale_returns
  ADD COLUMN loyalty_points_invalidated INT NOT NULL DEFAULT 0 CHECK (loyalty_points_invalidated >= 0);

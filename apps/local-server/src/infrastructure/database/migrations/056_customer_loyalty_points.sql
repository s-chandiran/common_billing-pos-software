-- 056_customer_loyalty_points.sql
-- Running loyalty-point balance per customer. Never negative; changed only inside the sale /
-- return / void transactions, each of which also writes a customer_loyalty_ledger row (058).

ALTER TABLE customers
  ADD COLUMN loyalty_points INT NOT NULL DEFAULT 0 CHECK (loyalty_points >= 0);

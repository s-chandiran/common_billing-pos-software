-- 053_customer_store_credit.sql
-- Customer store credit (docs/domain/customer-store-credit.md, RESOLVED).
--
-- A separate, non-negative running balance from customer dues (not built yet) — money the
-- shop owes the customer, not money the customer owes the shop. Earned by a STORE_CREDIT
-- refund_method return, spent at a later checkout as a pure payment-method substitute
-- (sales.store_credit_applied_paise): GST is computed on the full sale as normal, store
-- credit just covers part of the amount due, same as cash/UPI/card. Two separate append-only
-- ledger tables are the design (no combined "customer financial ledger") so a return can never
-- accidentally pay down a due instead of crediting the customer, or vice versa.

ALTER TABLE customers
  ADD COLUMN credit_balance_paise BIGINT NOT NULL DEFAULT 0 CHECK (credit_balance_paise >= 0);

CREATE TABLE IF NOT EXISTS customer_credit_ledger (
  id              VARCHAR(36) PRIMARY KEY NOT NULL,
  shop_id         VARCHAR(36) NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  customer_id     VARCHAR(36) NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  direction       VARCHAR(16) NOT NULL CHECK (direction IN ('EARNED', 'SPENT')),
  amount_paise    BIGINT NOT NULL CHECK (amount_paise > 0),
  sale_id         VARCHAR(36) REFERENCES sales(id) ON DELETE RESTRICT,
  sale_return_id  VARCHAR(36) REFERENCES sale_returns(id) ON DELETE RESTRICT,
  created_by      VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  created_at      VARCHAR(32) NOT NULL
) ENGINE=InnoDB;

CREATE INDEX idx_customer_credit_ledger_customer ON customer_credit_ledger(customer_id);
CREATE INDEX idx_customer_credit_ledger_shop ON customer_credit_ledger(shop_id);

-- Existing rows backfill to CASH: today's return flow never records a refund method at all
-- (the modal shows "settle this with the customer, no payment processed automatically"), so
-- CASH is the closest existing meaning for every row written before this column existed.
ALTER TABLE sale_returns
  ADD COLUMN refund_method VARCHAR(16) NOT NULL DEFAULT 'CASH'
    CHECK (refund_method IN ('CASH', 'CARD', 'UPI', 'STORE_CREDIT'));

-- Not a payments.method value on purpose — payments.method means "real money changed hands"
-- (CASH/CARD/UPI only); store credit applied at checkout is tracked the same way a discount is,
-- on its own sales column.
ALTER TABLE sales
  ADD COLUMN store_credit_applied_paise BIGINT NOT NULL DEFAULT 0 CHECK (store_credit_applied_paise >= 0);

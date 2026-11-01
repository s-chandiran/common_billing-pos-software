-- 058_customer_loyalty_ledger.sql
-- Append-only loyalty history. points_change is signed (+ earned/restored, - redeemed/reversed)
-- and balance_after is the customer's balance once this row was applied, so Customer History can
-- show a running balance without replaying the table.
--   EARN            +points on a completed sale
--   REDEEM          -points spent at checkout
--   EARN_REVERSAL   -points taken back when a return / void undoes the sale that earned them
--   REDEEM_RESTORE  +points given back when a void / full return undoes a redemption

CREATE TABLE IF NOT EXISTS customer_loyalty_ledger (
  id             VARCHAR(36) PRIMARY KEY NOT NULL,
  shop_id        VARCHAR(36) NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  customer_id    VARCHAR(36) NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  entry_type     VARCHAR(16) NOT NULL CHECK (entry_type IN ('EARN', 'REDEEM', 'EARN_REVERSAL', 'REDEEM_RESTORE')),
  points_change  INT NOT NULL CHECK (points_change <> 0),
  balance_after  INT NOT NULL CHECK (balance_after >= 0),
  sale_id        VARCHAR(36) REFERENCES sales(id) ON DELETE RESTRICT,
  sale_return_id VARCHAR(36) REFERENCES sale_returns(id) ON DELETE RESTRICT,
  sale_void_id   VARCHAR(36) REFERENCES sale_voids(id) ON DELETE RESTRICT,
  created_by     VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  created_at     VARCHAR(32) NOT NULL,
  INDEX idx_customer_loyalty_ledger_customer (customer_id, created_at),
  INDEX idx_customer_loyalty_ledger_shop (shop_id),
  INDEX idx_customer_loyalty_ledger_sale (sale_id)
) ENGINE=InnoDB;

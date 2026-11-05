-- 066_stock_write_offs.sql
-- Expiry / damage write-offs (docs/domain/batch-integrity.md section 10.1). One row per write-off;
-- the stock itself leaves through recordStockMovement() (movement_id points at it). The unique
-- (shop_id, client_request_id) key makes a double-submitted request deduct only once.
-- Single statement, idempotent.
CREATE TABLE IF NOT EXISTS stock_write_offs (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  shop_id VARCHAR(36) NOT NULL,
  product_id VARCHAR(36) NOT NULL,
  batch_id VARCHAR(36) NOT NULL,
  quantity INT NOT NULL,
  reason_code VARCHAR(24) NOT NULL,
  notes VARCHAR(500) NULL,
  movement_id VARCHAR(36) NOT NULL,
  client_request_id VARCHAR(64) NOT NULL,
  created_by VARCHAR(36) NULL,
  created_at VARCHAR(32) NOT NULL,
  UNIQUE KEY uq_stock_write_offs_request (shop_id, client_request_id),
  KEY idx_stock_write_offs_batch (shop_id, batch_id),
  KEY idx_stock_write_offs_created (shop_id, created_at)
) ENGINE=InnoDB;

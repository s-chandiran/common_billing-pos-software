-- 004_inventory.sql
-- Day 4: movement-led inventory (stock_movements = source of truth)
-- MySQL dialect (migrated from SQLite)

CREATE TABLE IF NOT EXISTS inventory_balances (
  product_id VARCHAR(36) PRIMARY KEY NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  quantity INT NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  updated_at VARCHAR(32) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS stock_movements (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  shop_id VARCHAR(36) NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  product_id VARCHAR(36) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  batch_id VARCHAR(36) REFERENCES product_batches(id) ON DELETE RESTRICT,
  movement_type VARCHAR(32) NOT NULL,
  quantity_before INT NOT NULL CHECK (quantity_before >= 0),
  quantity_change INT NOT NULL,
  quantity_after INT NOT NULL CHECK (quantity_after >= 0),
  reference_type VARCHAR(32),
  reference_id VARCHAR(36),
  notes TEXT,
  created_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  created_at VARCHAR(32) NOT NULL
) ENGINE=InnoDB;

CREATE INDEX idx_stock_movements_product_id ON stock_movements(product_id);
CREATE INDEX idx_stock_movements_shop_id ON stock_movements(shop_id);
CREATE INDEX idx_stock_movements_created_at ON stock_movements(created_at);
CREATE INDEX idx_stock_movements_batch_id ON stock_movements(batch_id);

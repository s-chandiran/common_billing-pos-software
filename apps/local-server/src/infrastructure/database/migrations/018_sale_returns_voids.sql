-- 018_sale_returns_voids.sql
-- Sale returns (partial or full, stock returns to original batch) and sale voids
-- (full pre/post-settlement reversal). See tasks/task-013.md for the design decisions:
-- returns restock the original batch, void and return are separate documents, returns
-- support partial line-item quantities, and both get their own document-number sequence
-- that never touches the sales invoice sequence.

CREATE TABLE IF NOT EXISTS return_sequences (
  shop_id VARCHAR(36) NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  document_type VARCHAR(16) NOT NULL CHECK (document_type IN ('RETURN', 'VOID')),
  sequence_date VARCHAR(16) NOT NULL,
  next_number INT NOT NULL DEFAULT 1 CHECK (next_number >= 1),
  PRIMARY KEY (shop_id, document_type, sequence_date)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS sale_returns (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  shop_id VARCHAR(36) NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  sale_id VARCHAR(36) NOT NULL REFERENCES sales(id) ON DELETE RESTRICT,
  return_number VARCHAR(64) NOT NULL,
  reason TEXT,
  total_refund_paise BIGINT NOT NULL CHECK (total_refund_paise >= 0),
  created_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  created_at VARCHAR(32) NOT NULL,
  UNIQUE KEY uq_sale_returns_return_number (return_number)
) ENGINE=InnoDB;

CREATE INDEX idx_sale_returns_sale_id ON sale_returns(sale_id);
CREATE INDEX idx_sale_returns_shop_id ON sale_returns(shop_id);

CREATE TABLE IF NOT EXISTS sale_return_items (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  sale_return_id VARCHAR(36) NOT NULL REFERENCES sale_returns(id) ON DELETE RESTRICT,
  sale_item_id VARCHAR(36) NOT NULL REFERENCES sale_items(id) ON DELETE RESTRICT,
  product_id VARCHAR(36) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  batch_id VARCHAR(36) REFERENCES product_batches(id) ON DELETE RESTRICT,
  quantity INT NOT NULL CHECK (quantity > 0),
  line_total_paise BIGINT NOT NULL CHECK (line_total_paise >= 0),
  cgst_paise BIGINT NOT NULL DEFAULT 0 CHECK (cgst_paise >= 0),
  sgst_paise BIGINT NOT NULL DEFAULT 0 CHECK (sgst_paise >= 0),
  mrp_paise BIGINT NOT NULL DEFAULT 0 CHECK (mrp_paise >= 0)
) ENGINE=InnoDB;

CREATE INDEX idx_sale_return_items_return_id ON sale_return_items(sale_return_id);
CREATE INDEX idx_sale_return_items_sale_item_id ON sale_return_items(sale_item_id);

CREATE TABLE IF NOT EXISTS sale_voids (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  shop_id VARCHAR(36) NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  sale_id VARCHAR(36) NOT NULL REFERENCES sales(id) ON DELETE RESTRICT,
  void_number VARCHAR(64) NOT NULL,
  reason TEXT,
  created_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  created_at VARCHAR(32) NOT NULL,
  UNIQUE KEY uq_sale_voids_sale_id (sale_id),
  UNIQUE KEY uq_sale_voids_void_number (void_number)
) ENGINE=InnoDB;

CREATE INDEX idx_sale_voids_shop_id ON sale_voids(shop_id);

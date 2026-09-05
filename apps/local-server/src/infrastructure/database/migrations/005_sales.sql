-- 005_sales.sql
-- Day 5: sales with idempotency, invoice sequences, movement references
-- MySQL dialect (migrated from SQLite)

CREATE TABLE IF NOT EXISTS invoice_sequences (
  shop_id VARCHAR(36) NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  sequence_date VARCHAR(16) NOT NULL,
  next_number INT NOT NULL DEFAULT 1 CHECK (next_number >= 1),
  PRIMARY KEY (shop_id, sequence_date)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS idempotency_requests (
  client_transaction_id VARCHAR(36) PRIMARY KEY NOT NULL,
  shop_id VARCHAR(36) NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  request_hash VARCHAR(64) NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('PROCESSING', 'COMPLETED', 'FAILED')),
  response_json TEXT,
  created_at VARCHAR(32) NOT NULL,
  completed_at VARCHAR(32)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS sales (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  shop_id VARCHAR(36) NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  terminal_id VARCHAR(36) REFERENCES terminals(id) ON DELETE SET NULL,
  client_transaction_id VARCHAR(36) NOT NULL,
  invoice_number VARCHAR(64) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED', 'CANCELLED', 'VOID')),
  subtotal_paise BIGINT NOT NULL CHECK (subtotal_paise >= 0),
  total_paise BIGINT NOT NULL CHECK (total_paise >= 0),
  notes TEXT,
  created_by VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
  created_at VARCHAR(32) NOT NULL,
  UNIQUE KEY uq_sales_client_transaction_id (client_transaction_id),
  UNIQUE KEY uq_sales_invoice_number (invoice_number)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS sale_items (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  sale_id VARCHAR(36) NOT NULL REFERENCES sales(id) ON DELETE RESTRICT,
  product_id VARCHAR(36) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  batch_id VARCHAR(36) REFERENCES product_batches(id) ON DELETE RESTRICT,
  quantity INT NOT NULL CHECK (quantity > 0),
  unit_price_paise BIGINT NOT NULL CHECK (unit_price_paise >= 0),
  discount_paise BIGINT NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
  line_total_paise BIGINT NOT NULL CHECK (line_total_paise >= 0)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS sale_payments (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  sale_id VARCHAR(36) NOT NULL REFERENCES sales(id) ON DELETE RESTRICT,
  method VARCHAR(16) NOT NULL CHECK (method IN ('CASH', 'CARD', 'UPI')),
  amount_paise BIGINT NOT NULL CHECK (amount_paise >= 0)
) ENGINE=InnoDB;

CREATE INDEX idx_sales_shop_id ON sales(shop_id);
CREATE INDEX idx_sales_created_at ON sales(created_at);
CREATE INDEX idx_sale_items_sale_id ON sale_items(sale_id);
CREATE INDEX idx_sale_payments_sale_id ON sale_payments(sale_id);

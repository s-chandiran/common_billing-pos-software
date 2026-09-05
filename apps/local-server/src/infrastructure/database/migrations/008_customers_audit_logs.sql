-- 008_customers_audit_logs.sql
-- Customers, audit trail, and idempotency contract columns
-- MySQL dialect (migrated from SQLite)

CREATE TABLE IF NOT EXISTS customers (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  shop_id VARCHAR(36) NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  name VARCHAR(255) NOT NULL,
  phone VARCHAR(32),
  email VARCHAR(255),
  created_at VARCHAR(32) NOT NULL,
  updated_at VARCHAR(32) NOT NULL
) ENGINE=InnoDB;

CREATE INDEX idx_customers_shop_id ON customers(shop_id);

CREATE TABLE IF NOT EXISTS audit_logs (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  shop_id VARCHAR(36) NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  user_id VARCHAR(36) REFERENCES users(id) ON DELETE RESTRICT,
  action VARCHAR(255) NOT NULL,
  entity_type VARCHAR(64) NOT NULL,
  entity_id VARCHAR(36),
  metadata_json TEXT,
  created_at VARCHAR(32) NOT NULL
) ENGINE=InnoDB;

CREATE INDEX idx_audit_logs_shop_created ON audit_logs(shop_id, created_at);
CREATE INDEX idx_audit_logs_entity ON audit_logs(entity_type, entity_id);

ALTER TABLE sales ADD COLUMN customer_id VARCHAR(36) REFERENCES customers(id) ON DELETE RESTRICT;

ALTER TABLE idempotency_records ADD COLUMN terminal_id VARCHAR(36) REFERENCES terminals(id) ON DELETE RESTRICT;
ALTER TABLE idempotency_records ADD COLUMN sale_id VARCHAR(36) REFERENCES sales(id) ON DELETE RESTRICT;

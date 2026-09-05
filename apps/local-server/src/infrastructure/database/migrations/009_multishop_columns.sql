-- 009_multishop_columns.sql
-- Add shop_id to inventory_balances and product_batches (single-shop backfill via products.shop_id)
-- MySQL dialect: MySQL supports ALTER TABLE ADD/MODIFY COLUMN directly (unlike SQLite),
-- so the SQLite create-copy-drop-rename table-rebuild trick is unnecessary here.
-- Note: DDL in MySQL/InnoDB is not transactional (each statement auto-commits),
-- so FOREIGN_KEY_CHECKS is only disabled to allow the interim NULL shop_id state.

SET FOREIGN_KEY_CHECKS = 0;

ALTER TABLE inventory_balances ADD COLUMN shop_id VARCHAR(36) NULL AFTER product_id;

UPDATE inventory_balances ib
JOIN products p ON p.id = ib.product_id
SET ib.shop_id = p.shop_id;

ALTER TABLE inventory_balances MODIFY COLUMN shop_id VARCHAR(36) NOT NULL;
ALTER TABLE inventory_balances DROP PRIMARY KEY, ADD PRIMARY KEY (shop_id, product_id);
ALTER TABLE inventory_balances
  ADD CONSTRAINT fk_inventory_balances_shop FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE RESTRICT;

CREATE INDEX idx_inventory_balances_shop_id ON inventory_balances(shop_id);

ALTER TABLE product_batches ADD COLUMN shop_id VARCHAR(36) NULL AFTER id;

UPDATE product_batches pb
JOIN products p ON p.id = pb.product_id
SET pb.shop_id = p.shop_id;

ALTER TABLE product_batches MODIFY COLUMN shop_id VARCHAR(36) NOT NULL;
ALTER TABLE product_batches
  ADD CONSTRAINT fk_product_batches_shop FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE RESTRICT;

ALTER TABLE product_batches DROP INDEX uq_product_batches_product_batch;
ALTER TABLE product_batches
  ADD UNIQUE KEY uq_product_batches_shop_product_batch (shop_id, product_id, batch_number);

CREATE INDEX idx_product_batches_product_expiry ON product_batches(shop_id, product_id, expiry_date);

SET FOREIGN_KEY_CHECKS = 1;

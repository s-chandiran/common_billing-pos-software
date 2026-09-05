-- 003_catalog_pharmacy.sql
-- Day 3: catalog + pharmacy extension
-- MySQL dialect (migrated from SQLite)

CREATE TABLE IF NOT EXISTS categories (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  shop_id VARCHAR(36) NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  name VARCHAR(255) NOT NULL,
  parent_id VARCHAR(36) REFERENCES categories(id) ON DELETE SET NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at VARCHAR(32) NOT NULL,
  updated_at VARCHAR(32) NOT NULL,
  UNIQUE KEY uq_categories_shop_name (shop_id, name)
) ENGINE=InnoDB;

CREATE INDEX idx_categories_shop_id ON categories(shop_id);

CREATE TABLE IF NOT EXISTS products (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  shop_id VARCHAR(36) NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  category_id VARCHAR(36) REFERENCES categories(id) ON DELETE SET NULL,
  name VARCHAR(255) NOT NULL,
  sku VARCHAR(255),
  selling_price_paise BIGINT NOT NULL CHECK (selling_price_paise >= 0),
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  is_pharmacy TINYINT(1) NOT NULL DEFAULT 0,
  created_at VARCHAR(32) NOT NULL,
  updated_at VARCHAR(32) NOT NULL,
  UNIQUE KEY uq_products_shop_sku (shop_id, sku)
) ENGINE=InnoDB;

CREATE INDEX idx_products_shop_id ON products(shop_id);
CREATE INDEX idx_products_category_id ON products(category_id);
CREATE INDEX idx_products_name ON products(name);

CREATE TABLE IF NOT EXISTS product_barcodes (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  product_id VARCHAR(36) NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  barcode VARCHAR(255) NOT NULL,
  created_at VARCHAR(32) NOT NULL,
  UNIQUE KEY uq_product_barcodes_barcode (barcode)
) ENGINE=InnoDB;

CREATE INDEX idx_product_barcodes_product_id ON product_barcodes(product_id);

CREATE TABLE IF NOT EXISTS medicine_details (
  product_id VARCHAR(36) PRIMARY KEY NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  generic_name VARCHAR(255),
  manufacturer VARCHAR(255),
  composition TEXT,
  prescription_required TINYINT(1) NOT NULL DEFAULT 0,
  created_at VARCHAR(32) NOT NULL,
  updated_at VARCHAR(32) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS product_batches (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  product_id VARCHAR(36) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  batch_number VARCHAR(255) NOT NULL,
  expiry_date VARCHAR(16) NOT NULL,
  purchase_price_paise BIGINT NOT NULL CHECK (purchase_price_paise >= 0),
  selling_price_paise BIGINT NOT NULL CHECK (selling_price_paise >= 0),
  quantity INT NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  created_at VARCHAR(32) NOT NULL,
  updated_at VARCHAR(32) NOT NULL,
  UNIQUE KEY uq_product_batches_product_batch (product_id, batch_number)
) ENGINE=InnoDB;

CREATE INDEX idx_product_batches_product_id ON product_batches(product_id);
CREATE INDEX idx_product_batches_expiry_date ON product_batches(expiry_date);

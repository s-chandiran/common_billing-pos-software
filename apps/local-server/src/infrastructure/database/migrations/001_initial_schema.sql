-- 001_initial_schema.sql
-- Day 1: foundation tables for tenancy (shops/terminals)
-- MySQL dialect (migrated from SQLite)

CREATE TABLE IF NOT EXISTS shops (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  name VARCHAR(255) NOT NULL,
  business_type VARCHAR(32) NOT NULL DEFAULT 'PHARMACY',
  tax_config_json TEXT NOT NULL,
  invoice_prefix VARCHAR(32) NOT NULL DEFAULT 'INV',
  created_at VARCHAR(32) NOT NULL,
  updated_at VARCHAR(32) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS terminals (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  shop_id VARCHAR(36) NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  name VARCHAR(255) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at VARCHAR(32) NOT NULL
) ENGINE=InnoDB;

CREATE INDEX idx_terminals_shop_id ON terminals(shop_id);

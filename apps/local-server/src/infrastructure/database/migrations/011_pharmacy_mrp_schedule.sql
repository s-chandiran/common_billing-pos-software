-- 011_pharmacy_mrp_schedule.sql
-- MRP ceiling on batches + drug schedule classification (H/H1/X) on medicine details
-- MySQL dialect (migrated from SQLite)

ALTER TABLE product_batches ADD COLUMN mrp_paise BIGINT NOT NULL DEFAULT 0 CHECK (mrp_paise >= 0);

ALTER TABLE medicine_details ADD COLUMN drug_schedule VARCHAR(8) NOT NULL DEFAULT 'NONE'
  CHECK (drug_schedule IN ('NONE', 'H', 'H1', 'X'));

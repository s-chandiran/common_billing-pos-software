-- 015_purchase_invoices.sql
-- Supplier purchase invoices imported from PDF (review → confirm).
-- IDs follow the existing UUID VARCHAR(36) convention (not INT AUTO_INCREMENT).

CREATE TABLE IF NOT EXISTS purchase_invoices (
  id                VARCHAR(36)  PRIMARY KEY NOT NULL,
  shop_id           VARCHAR(36)  NOT NULL,
  CONSTRAINT fk_purchase_invoices_shop FOREIGN KEY (shop_id)
    REFERENCES shops(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  bill_no           VARCHAR(64)  NOT NULL,
  bill_date         VARCHAR(16)  NOT NULL,
  supplier_name     VARCHAR(255) NOT NULL,
  supplier_gst      VARCHAR(32),
  buyer_gst         VARCHAR(32),
  file_name         VARCHAR(255) NOT NULL,
  file_path         VARCHAR(512) NOT NULL,
  status            VARCHAR(32)  NOT NULL DEFAULT 'REVIEW',
  total_items       INT          NOT NULL DEFAULT 0,
  subtotal_paise    BIGINT       NOT NULL DEFAULT 0,
  cgst_paise        BIGINT       NOT NULL DEFAULT 0,
  sgst_paise        BIGINT       NOT NULL DEFAULT 0,
  grand_total_paise BIGINT       NOT NULL DEFAULT 0,
  validation_warnings TEXT,
  created_at        VARCHAR(32)  NOT NULL,
  created_by        VARCHAR(36)  NOT NULL,
  CONSTRAINT fk_purchase_invoices_created_by FOREIGN KEY (created_by)
    REFERENCES users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  confirmed_at      VARCHAR(32),
  confirmed_by      VARCHAR(36),
  CONSTRAINT fk_purchase_invoices_confirmed_by FOREIGN KEY (confirmed_by)
    REFERENCES users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  failed_reason     TEXT,
  UNIQUE KEY uq_purchase_invoice_bill (shop_id, supplier_name, bill_no),
  CONSTRAINT chk_purchase_invoice_status CHECK (status IN ('REVIEW', 'CONFIRMED', 'FAILED'))
) ENGINE=InnoDB;

CREATE INDEX idx_purchase_invoices_shop_status ON purchase_invoices(shop_id, status);
CREATE INDEX idx_purchase_invoices_created_at ON purchase_invoices(shop_id, created_at);

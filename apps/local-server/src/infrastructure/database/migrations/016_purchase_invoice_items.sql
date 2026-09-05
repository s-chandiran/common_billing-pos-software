-- 016_purchase_invoice_items.sql
-- Line items for an imported purchase invoice. Units/cost are filled on the review screen.

CREATE TABLE IF NOT EXISTS purchase_invoice_items (
  id                        VARCHAR(36)  PRIMARY KEY NOT NULL,
  invoice_id                VARCHAR(36)  NOT NULL,
  CONSTRAINT fk_pii_invoice FOREIGN KEY (invoice_id)
    REFERENCES purchase_invoices(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  s_no                      INT          NOT NULL,
  hsn_code                  VARCHAR(16),
  product_name              VARCHAR(512) NOT NULL,
  batch_no                  VARCHAR(64)  NOT NULL,
  exp_date                  VARCHAR(16)  NOT NULL,
  mrp_paise                 BIGINT       NOT NULL,
  sale_rate_paise           BIGINT       NOT NULL,
  purchase_cost_paise       BIGINT,
  cost_per_base_unit_paise  BIGINT,
  selling_price_paise       BIGINT,
  quantity                  INT          NOT NULL,
  purchase_unit             VARCHAR(32),
  pack_size                 INT,
  base_unit                 VARCHAR(32),
  base_quantity             INT,
  amount_paise              BIGINT       NOT NULL,
  taxable_paise             BIGINT       NOT NULL,
  cgst_percent              REAL         NOT NULL DEFAULT 0,
  cgst_paise                BIGINT       NOT NULL DEFAULT 0,
  sgst_percent              REAL         NOT NULL DEFAULT 0,
  sgst_paise                BIGINT       NOT NULL DEFAULT 0,
  total_paise               BIGINT       NOT NULL,
  product_id                VARCHAR(36),
  CONSTRAINT fk_pii_product FOREIGN KEY (product_id)
    REFERENCES products(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  match_status              VARCHAR(32)  NOT NULL DEFAULT 'UNMATCHED',
  parse_status              VARCHAR(32)  NOT NULL DEFAULT 'OK',
  CONSTRAINT chk_pii_match_status CHECK (match_status IN ('MATCHED', 'UNMATCHED', 'NEW', 'SKIPPED')),
  CONSTRAINT chk_pii_parse_status CHECK (parse_status IN ('OK', 'REVIEW_REQUIRED')),
  INDEX idx_pii_invoice (invoice_id),
  INDEX idx_pii_product (product_id)
) ENGINE=InnoDB;

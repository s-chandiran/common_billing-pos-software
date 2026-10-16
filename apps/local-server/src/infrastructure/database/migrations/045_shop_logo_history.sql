-- 045_shop_logo_history.sql
-- One row per shop-logo upload. Before this, POST /v1/settings/logo overwrote
-- shops.logo_path and deleted the previous file, so a logo change left no record.
-- shops.logo_path stays the pointer the invoice/receipt renderers read; this table is the
-- history behind it. Exactly one row per shop has is_current = 1 (kept by updateShopLogo()).
-- Files are retained on disk in the shop-logos directory so a past logo can still be shown.

CREATE TABLE IF NOT EXISTS shop_logo_history (
  id             CHAR(36)     NOT NULL PRIMARY KEY,
  shop_id        VARCHAR(36)  NOT NULL,
  file_name      VARCHAR(255) NOT NULL,
  original_name  VARCHAR(255) NULL,
  uploaded_by    VARCHAR(36)  NULL,
  uploaded_at    VARCHAR(32)  NOT NULL,
  is_current     TINYINT(1)   NOT NULL DEFAULT 0,
  INDEX idx_shop_logo_history_shop_time (shop_id, uploaded_at)
) ENGINE=InnoDB;

-- Backfill: the logo each shop already has becomes its first (current) history row.
INSERT INTO shop_logo_history (id, shop_id, file_name, original_name, uploaded_by, uploaded_at, is_current)
SELECT UUID(), s.id, s.logo_path, NULL, NULL, UTC_TIMESTAMP(), 1
FROM shops s
WHERE s.logo_path IS NOT NULL
  AND s.logo_path <> ''
  AND NOT EXISTS (SELECT 1 FROM shop_logo_history h WHERE h.shop_id = s.id);

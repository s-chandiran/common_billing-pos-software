-- ============================================================================
-- Cleanup: delete unused / demo products for ONE pharmacy (shop)  -- phpMyAdmin
-- ============================================================================
-- WHAT IT DELETES (only for the shop in @shop_id):
--   Products that have NEVER been sold or returned (no sale_items / sale_return_items),
--   together with their batches, barcodes, QR codes, medicine details, stock
--   movements and stock balances.
-- WHAT IT NEVER TOUCHES:
--   Any product that appears on a bill or a sale return, other shops, sales,
--   customers, users, purchase invoices themselves.
-- NOTE: the app's inline REFERENCES are NOT enforced by MySQL/MariaDB, so this
--   script deletes the child rows by hand, in the right order.
--
-- HOW TO RUN (Hostinger -> hPanel -> Databases -> phpMyAdmin -> pick the DB -> SQL tab):
--   0. Take a backup first: phpMyAdmin -> Export -> Quick -> Go.
--   1. Find your shop id:   SELECT id, name FROM shops;      (run on its own)
--   2. Edit the four SET lines below, paste the whole file, click Go.
--      With @apply = 0 (default) it is a DRY RUN: it deletes inside a
--      transaction, shows the counts, then ROLLS BACK. Nothing changes.
--   3. Happy with the counts? Change to  SET @apply := 1;  and run again.
-- ============================================================================

SET @shop_id           := 'default';  -- <-- your shop id from step 1
SET @apply             := 0;          -- 0 = dry run (rollback), 1 = really delete
SET @name_like         := NULL;       -- NULL = every unused product; or e.g. 'DEMO%' / '%TEST%' to limit by name
SET @include_purchased := 1;          -- 1 = also delete unused products that came from a purchase invoice
                                      --     (the invoice lines stay, just un-linked from the product)
                                      -- 0 = keep any product that is linked to a purchase invoice line

-- ---- Optional preview of what would go (run alone, not with the rest) ------
-- SELECT p.id, p.name FROM products p
--  WHERE p.shop_id = 'default'
--    AND NOT EXISTS (SELECT 1 FROM sale_items si WHERE si.product_id = p.id)
--    AND NOT EXISTS (SELECT 1 FROM sale_return_items sri WHERE sri.product_id = p.id)
--  ORDER BY p.name;
-- ----------------------------------------------------------------------------

DROP TEMPORARY TABLE IF EXISTS tmp_del_products;
CREATE TEMPORARY TABLE tmp_del_products (id VARCHAR(36) NOT NULL PRIMARY KEY);

START TRANSACTION;

INSERT INTO tmp_del_products (id)
SELECT p.id
FROM products p
WHERE p.shop_id = @shop_id
  AND (@name_like IS NULL OR p.name LIKE @name_like)
  AND NOT EXISTS (SELECT 1 FROM sale_items si        WHERE si.product_id  = p.id)
  AND NOT EXISTS (SELECT 1 FROM sale_return_items sr WHERE sr.product_id  = p.id)
  AND (@include_purchased = 1
       OR NOT EXISTS (SELECT 1 FROM purchase_invoice_items pii WHERE pii.product_id = p.id));
SET @n_products := ROW_COUNT();

-- Purchase invoice lines keep their snapshot columns; only the live links are cleared
-- (product_id / barcode_id / qrcode_id are real foreign keys with ON DELETE RESTRICT).
UPDATE purchase_invoice_items
   SET product_id = NULL, barcode_id = NULL, qrcode_id = NULL
 WHERE product_id IN (SELECT id FROM tmp_del_products);
SET @n_invoice_lines_unlinked := ROW_COUNT();

DELETE FROM stock_movements    WHERE product_id IN (SELECT id FROM tmp_del_products);
SET @n_movements := ROW_COUNT();

DELETE FROM inventory_balances WHERE product_id IN (SELECT id FROM tmp_del_products);
SET @n_balances := ROW_COUNT();

DELETE FROM product_qrcodes    WHERE product_id IN (SELECT id FROM tmp_del_products);
SET @n_qrcodes := ROW_COUNT();

DELETE FROM product_barcodes   WHERE product_id IN (SELECT id FROM tmp_del_products);
SET @n_barcodes := ROW_COUNT();

DELETE FROM medicine_details   WHERE product_id IN (SELECT id FROM tmp_del_products);
SET @n_medicine_details := ROW_COUNT();

DELETE FROM product_batches    WHERE product_id IN (SELECT id FROM tmp_del_products);
SET @n_batches := ROW_COUNT();

DELETE FROM products
 WHERE shop_id = @shop_id AND id IN (SELECT id FROM tmp_del_products);
SET @n_products_deleted := ROW_COUNT();

-- Commit only when @apply = 1, otherwise undo everything above.
SET @finish := IF(@apply = 1, 'COMMIT', 'ROLLBACK');
PREPARE finish_stmt FROM @finish;
EXECUTE finish_stmt;
DEALLOCATE PREPARE finish_stmt;

DROP TEMPORARY TABLE IF EXISTS tmp_del_products;

SELECT IF(@apply = 1, 'APPLIED - rows were deleted', 'DRY RUN - rolled back, nothing changed') AS result, 'mode' AS item, NULL AS affected_rows
UNION ALL SELECT '', 'products matched',                     @n_products
UNION ALL SELECT '', 'products deleted',                     @n_products_deleted
UNION ALL SELECT '', 'batches deleted',                      @n_batches
UNION ALL SELECT '', 'barcodes deleted',                     @n_barcodes
UNION ALL SELECT '', 'QR codes deleted',                     @n_qrcodes
UNION ALL SELECT '', 'medicine_details deleted',             @n_medicine_details
UNION ALL SELECT '', 'stock movements deleted',              @n_movements
UNION ALL SELECT '', 'stock balances deleted',               @n_balances
UNION ALL SELECT '', 'purchase invoice lines un-linked',     @n_invoice_lines_unlinked;

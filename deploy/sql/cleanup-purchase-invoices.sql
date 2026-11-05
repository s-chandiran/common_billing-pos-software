-- ============================================================================
-- Cleanup: delete ALL purchase invoices + their item lines for chosen shops
-- (to prepare a clean demo)  -- run in phpMyAdmin -> SQL tab
-- ============================================================================
-- Deletes: purchase_invoice_items (child) then purchase_invoices (parent), only
--          for the shop ids listed in @shop_a / @shop_b.
-- Keeps:   products, batches, stock levels, stock movements, sales, customers.
--          (Stock that came in through these invoices stays on the shelf. To
--          remove unused products too, run cleanup-unused-products.sql AFTER this.)
-- Items have no shop_id; they are scoped through purchase_invoices.shop_id.
--
-- STEPS: 1) Export a backup first.  2) Run as is = DRY RUN (rolls back).
--        3) Check the counts, set @apply := 1 and run again.
-- ============================================================================

SET @shop_a := '9e7f903f-f692-4046-a1d9-8bf904602d23';  -- chandiran pharmacy
SET @shop_b := 'default';                               -- Default Pharmacy  (set to @shop_a's value to use one shop)
SET @apply  := 0;                                       -- 0 = dry run (rollback), 1 = really delete

START TRANSACTION;

DELETE pii
  FROM purchase_invoice_items pii
  JOIN purchase_invoices pi ON pi.id = pii.invoice_id
 WHERE pi.shop_id IN (@shop_a, @shop_b);
SET @n_items := ROW_COUNT();

DELETE FROM purchase_invoices
 WHERE shop_id IN (@shop_a, @shop_b);
SET @n_invoices := ROW_COUNT();

SET @finish := IF(@apply = 1, 'COMMIT', 'ROLLBACK');
PREPARE finish_stmt FROM @finish;
EXECUTE finish_stmt;
DEALLOCATE PREPARE finish_stmt;

SELECT IF(@apply = 1, 'APPLIED - rows were deleted', 'DRY RUN - rolled back, nothing changed') AS result,
       @n_invoices AS invoices_deleted,
       @n_items    AS item_lines_deleted;

/**
 * Reopen a CONFIRMED purchase invoice for re-confirmation.
 *
 * Why this exists: invoice CP/26-27/179 was confirmed by a build whose confirm
 * path did not call recordStockMovement, so 119 product_batches rows were left
 * at quantity 0 with no stock_movements and no inventory_balances. Confirm only
 * runs `WHERE status = 'REVIEW'`, so the stock can never be applied without
 * reopening the invoice.
 *
 * This script deletes nothing. It:
 *   1. sets the invoice back to REVIEW (clearing confirmed_at / confirmed_by)
 *   2. rewrites items from match_status NEW to MATCHED
 *
 * Step 2 is the important one: the first confirm already created the products
 * and wrote product_id back onto each item. Re-confirming them as NEW would
 * mint 119 duplicate products. As MATCHED, confirm finds the existing batch,
 * refreshes its prices, and applies the quantity through recordStockMovement.
 *
 * Usage (from apps/local-server):
 *   npx tsx scripts/reset-purchase-invoice.ts <bill-no|invoice-id>          # dry run
 *   npx tsx scripts/reset-purchase-invoice.ts <bill-no|invoice-id> --apply  # write
 *
 * Then re-confirm the invoice from Purchases → Import invoice.
 */
import { config } from 'dotenv';
import { createDatabaseConnection } from '../src/infrastructure/database/connection.js';

config();

const SHOP_ID = process.env.SHOP_ID ?? 'default';

type InvoiceRow = {
  id: string;
  bill_no: string;
  supplier_name: string;
  status: string;
  total_items: number;
  confirmed_at: string | null;
};

type ItemRow = {
  id: string;
  s_no: number;
  product_name: string;
  batch_no: string;
  quantity: number;
  pack_size: number | null;
  base_unit: string | null;
  purchase_unit: string | null;
  purchase_cost_paise: number | null;
  selling_price_paise: number | null;
  mrp_paise: number;
  product_id: string | null;
  match_status: string;
  parse_status: string;
};

async function main(): Promise<void> {
  const target = process.argv[2];
  const apply = process.argv.includes('--apply');

  if (!target) {
    console.error('Usage: npx tsx scripts/reset-purchase-invoice.ts <bill-no|invoice-id> [--apply]');
    process.exit(1);
  }

  const { db, close } = createDatabaseConnection({
    host: process.env.DB_HOST ?? '127.0.0.1',
    port: parseInt(process.env.DB_PORT ?? '3306', 10),
    user: process.env.DB_USER ?? 'root',
    password: process.env.DB_PASSWORD ?? '',
    database: process.env.DB_NAME ?? 'pos',
  });

  try {
    const invoice = await db.get<InvoiceRow>(
      `SELECT id, bill_no, supplier_name, status, total_items, confirmed_at
       FROM purchase_invoices
       WHERE shop_id = ? AND (id = ? OR bill_no = ?)`,
      SHOP_ID,
      target,
      target,
    );

    if (!invoice) {
      console.error(`No purchase invoice matching "${target}" in shop ${SHOP_ID}.`);
      process.exit(1);
    }

    console.log(
      `Invoice ${invoice.bill_no} (${invoice.supplier_name}) — status ${invoice.status}, ` +
        `${invoice.total_items} items, confirmed ${invoice.confirmed_at ?? 'never'}`,
    );

    if (invoice.status !== 'CONFIRMED') {
      console.error(`Only CONFIRMED invoices need reopening; this one is ${invoice.status}. Nothing to do.`);
      process.exit(1);
    }

    const items = await db.all<ItemRow>(
      `SELECT id, s_no, product_name, batch_no, quantity, pack_size, base_unit, purchase_unit,
              purchase_cost_paise, selling_price_paise, mrp_paise, product_id, match_status, parse_status
       FROM purchase_invoice_items WHERE invoice_id = ? ORDER BY s_no`,
      invoice.id,
    );

    // Guard against re-applying stock that is already in the ledger.
    const applied = await db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM stock_movements
       WHERE reference_type = 'PURCHASE_INVOICE' AND reference_id = ?`,
      invoice.id,
    );

    if ((applied?.n ?? 0) > 0) {
      console.error(
        `Refusing to reopen: ${applied?.n} stock movement(s) already reference this invoice. ` +
          `Its stock has been applied — reopening would double-count it.`,
      );
      process.exit(1);
    }

    // Items confirm will reject, so the operator sees them before reopening.
    const blocked = items.filter(
      (item) =>
        item.match_status !== 'SKIPPED' &&
        (item.parse_status === 'REVIEW_REQUIRED' ||
          item.quantity <= 0 ||
          item.pack_size == null ||
          item.pack_size <= 0 ||
          !item.base_unit ||
          !item.purchase_unit ||
          item.purchase_cost_paise == null ||
          item.selling_price_paise == null),
    );

    const toRematch = items.filter((item) => item.match_status === 'NEW' && item.product_id);
    const orphanNew = items.filter((item) => item.match_status === 'NEW' && !item.product_id);

    console.log(`  items                         : ${items.length}`);
    console.log(`  NEW → MATCHED (has product_id): ${toRematch.length}`);
    console.log(`  NEW without product_id        : ${orphanNew.length}  (left as NEW — confirm will create the product)`);
    console.log(`  already MATCHED               : ${items.filter((i) => i.match_status === 'MATCHED').length}`);
    console.log(`  SKIPPED                       : ${items.filter((i) => i.match_status === 'SKIPPED').length}`);
    console.log(`  units to be applied on confirm: ${items.reduce((sum, i) => sum + i.quantity * (i.pack_size ?? 1), 0)}`);

    if (blocked.length > 0) {
      console.log(`\n  ${blocked.length} item(s) confirm would reject:`);
      for (const item of blocked.slice(0, 10)) {
        console.log(`    #${item.s_no} ${item.product_name} [${item.batch_no}]`);
      }
      if (blocked.length > 10) console.log(`    ... and ${blocked.length - 10} more`);
      console.log('  Fix these in Purchases → Import invoice after reopening.');
    }

    if (!apply) {
      console.log('\nDry run. Re-run with --apply to write these changes.');
      return;
    }

    const rematched = await db.run(
      `UPDATE purchase_invoice_items
       SET match_status = 'MATCHED'
       WHERE invoice_id = ? AND match_status = 'NEW' AND product_id IS NOT NULL`,
      invoice.id,
    );

    const reopened = await db.run(
      `UPDATE purchase_invoices
       SET status = 'REVIEW', confirmed_at = NULL, confirmed_by = NULL
       WHERE id = ? AND shop_id = ? AND status = 'CONFIRMED'`,
      invoice.id,
      SHOP_ID,
    );

    if (reopened.changes !== 1) {
      console.error('Invoice status changed underneath us; nothing reopened.');
      process.exit(1);
    }

    console.log(`\nReopened ${invoice.bill_no}: ${rematched.changes} item(s) NEW → MATCHED, status → REVIEW.`);
    console.log('Now re-confirm it from Purchases → Import invoice to apply the stock.');
  } finally {
    await close();
  }
}

main().catch((err) => {
  console.error('Reset failed:', err);
  process.exit(1);
});

/**
 * Rebuild the stock ledger for batches that carry quantity but have no inventory_balances row.
 *
 * Why this exists: `product_batches.quantity` and `inventory_balances.quantity` are only kept in
 * step by recordStockMovement. A batch row written directly (ad-hoc SQL, an early test fixture, a
 * build that predates the single-writer rule) leaves quantity on the batch with nothing in
 * `stock_movements` and no balance row at all.
 *
 * That state is invisible until checkout: FEFO allocates from `product_batches`, so the item adds
 * to the cart and prices correctly, then the balance decrement in recordStockMovement matches 0
 * rows and the whole sale fails. The product looks in stock everywhere the UI shows stock.
 *
 * The repair cannot simply INSERT the missing balance row — that would reintroduce exactly the
 * drift this is fixing, with no movement row to explain where the quantity came from. Instead, per
 * batch and inside one transaction, it zeroes the batch and re-applies the same quantity through
 * recordStockMovement, which writes the batch, the balance and an OPENING_STOCK movement together.
 * Net change to what is on the shelf: zero. Net change to the ledger: it now explains itself.
 *
 * Only batches with NO balance row are touched. A product whose balance merely disagrees with its
 * batch sum is reported and skipped — that is a different bug (a lost movement, not a missing one)
 * and guessing which of the two numbers is right would be worse than leaving it for a human.
 *
 * Usage (from apps/local-server):
 *   npx tsx scripts/backfill-stock-ledger.ts           # dry run
 *   npx tsx scripts/backfill-stock-ledger.ts --apply   # write
 */
import crypto from 'node:crypto';
import { config } from 'dotenv';
import { createDatabaseConnection, runInTransaction } from '../src/infrastructure/database/connection.js';
import { recordStockMovement } from '../src/infrastructure/database/stock-movement.js';

config();

type OrphanRow = {
  batch_id: string;
  batch_number: string;
  quantity: number;
  shop_id: string;
  product_id: string;
  product_name: string;
};

type DriftRow = {
  shop_id: string;
  product_id: string;
  product_name: string;
  batch_total: number;
  balance: number;
};

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');

  const { db, pool, close } = createDatabaseConnection({
    host: process.env.DB_HOST ?? '127.0.0.1',
    port: parseInt(process.env.DB_PORT ?? '3306', 10),
    user: process.env.DB_USER ?? 'root',
    password: process.env.DB_PASSWORD ?? '',
    database: process.env.DB_NAME ?? 'pos',
  });

  try {
    const orphans = await db.all<OrphanRow>(
      `SELECT pb.id AS batch_id, pb.batch_number, pb.quantity, pb.shop_id,
              pb.product_id, p.name AS product_name
         FROM product_batches pb
         JOIN products p ON p.id = pb.product_id
    LEFT JOIN inventory_balances ib
           ON ib.product_id = pb.product_id AND ib.shop_id = pb.shop_id
        WHERE ib.product_id IS NULL AND pb.quantity > 0
     ORDER BY p.name, pb.batch_number`,
    );

    // Reported, never repaired — see the header comment.
    const drift = await db.all<DriftRow>(
      `SELECT pb.shop_id, pb.product_id, p.name AS product_name,
              SUM(pb.quantity) AS batch_total, ib.quantity AS balance
         FROM product_batches pb
         JOIN products p ON p.id = pb.product_id
         JOIN inventory_balances ib
           ON ib.product_id = pb.product_id AND ib.shop_id = pb.shop_id
     GROUP BY pb.shop_id, pb.product_id, p.name, ib.quantity
       HAVING SUM(pb.quantity) <> ib.quantity`,
    );

    if (orphans.length === 0) {
      console.log('No batches with quantity are missing an inventory_balances row.');
    } else {
      console.log(`${orphans.length} batch(es) carry stock with no balance row:\n`);
      for (const row of orphans) {
        console.log(
          `  ${row.product_name} [${row.batch_number}] shop=${row.shop_id} qty=${row.quantity}`,
        );
      }
      console.log(
        `\n  total units to re-apply through the ledger: ` +
          `${orphans.reduce((sum, r) => sum + r.quantity, 0)}`,
      );
    }

    if (drift.length > 0) {
      console.log(`\n${drift.length} product(s) have a balance that disagrees with their batches.`);
      console.log('These are NOT repaired by this script — investigate each one:\n');
      for (const row of drift) {
        console.log(
          `  ${row.product_name} shop=${row.shop_id} batches=${row.batch_total} balance=${row.balance}`,
        );
      }
    }

    if (orphans.length === 0) {
      return;
    }

    if (!apply) {
      console.log('\nDry run. Re-run with --apply to write the ledger entries.');
      return;
    }

    const appliedAt = new Date().toISOString();
    let repaired = 0;

    for (const row of orphans) {
      await runInTransaction(pool, async (tx) => {
        // Re-read under the row lock: another writer may have fixed this batch since the
        // scan above, and re-applying its quantity would then double the stock.
        const current = await tx.get<{ quantity: number }>(
          'SELECT quantity FROM product_batches WHERE id = ? FOR UPDATE',
          row.batch_id,
        );
        if (!current || current.quantity !== row.quantity) {
          console.log(`  skipped ${row.product_name} [${row.batch_number}] — changed since scan`);
          return;
        }

        const balance = await tx.get<{ quantity: number }>(
          'SELECT quantity FROM inventory_balances WHERE shop_id = ? AND product_id = ?',
          row.shop_id,
          row.product_id,
        );
        if (balance) {
          console.log(`  skipped ${row.product_name} [${row.batch_number}] — balance row now exists`);
          return;
        }

        // recordStockMovement adds the delta to the batch, so the batch has to start at 0
        // or the shelf quantity would double.
        await tx.run(
          'UPDATE product_batches SET quantity = 0, updated_at = ? WHERE id = ?',
          appliedAt,
          row.batch_id,
        );

        await recordStockMovement(tx, {
          movementId: crypto.randomUUID(),
          shopId: row.shop_id,
          productId: row.product_id,
          batchId: row.batch_id,
          movementType: 'OPENING_STOCK',
          quantityChange: row.quantity,
          referenceType: 'LEDGER_BACKFILL',
          referenceId: row.batch_id,
          notes: 'Backfilled by scripts/backfill-stock-ledger.ts — batch quantity predates the movement ledger',
          createdAt: appliedAt,
        });

        repaired += 1;
        console.log(`  repaired ${row.product_name} [${row.batch_number}] qty=${row.quantity}`);
      });
    }

    console.log(`\nDone. ${repaired} batch(es) repaired, ${orphans.length - repaired} skipped.`);
  } finally {
    await close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

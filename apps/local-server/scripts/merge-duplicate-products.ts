/**
 * Merge duplicate products created when a purchase-invoice name matched more than one existing
 * product (an ambiguous name), before the review screen had a way to resolve that — every such
 * import minted a brand-new product instead of adding stock to one that already existed.
 *
 * Scope is one shop at a time (`--shop <id>` is required — this is a multi-tenant database and
 * clusters must never be computed or merged across shops). Products are grouped by
 * normalizeProductName() (same normalization the import matcher uses), and any group with 2+
 * *active* products is a duplicate cluster.
 *
 * The survivor is the oldest product in the cluster (ORDER BY created_at ASC, id ASC — the id is a
 * deterministic tie-breaker, not just a preference, so re-running the scan always picks the same
 * survivor). Every loser is folded into it:
 *
 *   - product_barcodes / product_qrcodes: repointed to the survivor (both hold globally-unique
 *     values, so there is no collision risk repointing them).
 *   - product_batches: repointed to the survivor UNLESS the survivor already has a batch with the
 *     same batch_number (product_batches has UNIQUE(shop_id, product_id, batch_number), so two
 *     same-numbered batches can never sit under one product). In that case the loser batch's
 *     quantity is moved onto the survivor's matching batch via recordStockMovement instead.
 *   - inventory_balances: NEVER touched directly. recordStockMovement() already updates
 *     product_batches.quantity AND inventory_balances.quantity in the same call, so every transfer
 *     below is exactly one ADJUSTMENT_OUT (on the loser) + one ADJUSTMENT_IN (on the survivor), each
 *     carrying both productId and batchId — a separate inventory_balances adjustment would double
 *     the effect of the batch-level one.
 *   - medicine_details, sale_items, sale_return_items, stock_movements, purchase_invoice_items (and
 *     its product_* snapshot columns): left untouched. These are historical/ledger/snapshot records
 *     (see docs/DATABASE.md §20a on the snapshot columns) — sales and purchases made *before* a
 *     merge keep referencing the pre-merge product id. Only current stock and everything from here
 *     on is unified under the survivor.
 *   - The loser product itself is deactivated (is_active = 0), never hard-deleted — sale_items etc.
 *     reference it with ON DELETE RESTRICT, and the project's own convention is soft-delete for any
 *     record with sales/purchase/movement history.
 *
 * A loser batch with quantity 0 is left where it is (nothing to transfer). A negative batch
 * quantity — which should never happen, but earlier bugs in this codebase have produced ledger
 * corruption before — is never treated as transferable stock: the whole cluster is reported and
 * skipped for a human to look at, the same "report and skip disagreeing state" rule
 * backfill-stock-ledger.ts already follows.
 *
 * Because the scan only considers active products and every successful merge deactivates its
 * losers, running --apply twice is a no-op the second time: no stock moves, nothing is written.
 *
 * Usage (from apps/local-server):
 *   npx tsx scripts/merge-duplicate-products.ts --shop <shopId>            # dry run
 *   npx tsx scripts/merge-duplicate-products.ts --shop <shopId> --apply    # write
 */
import crypto from 'node:crypto';
import { config } from 'dotenv';
import { createDatabaseConnection, runInTransaction, type DbClient } from '../src/infrastructure/database/connection.js';
import { recordStockMovement } from '../src/infrastructure/database/stock-movement.js';
import { normalizeProductName } from '../src/application/purchases-matching.js';

config();

type ProductRow = {
  id: string;
  name: string;
  created_at: string;
  is_active: number;
};

type BatchRow = {
  id: string;
  product_id: string;
  batch_number: string;
  quantity: number;
};

interface Cluster {
  normalizedName: string;
  survivor: ProductRow;
  losers: ProductRow[];
}

function parseArgs(): { shop: string; apply: boolean } {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const shopIndex = args.indexOf('--shop');
  const shop = shopIndex >= 0 ? args[shopIndex + 1] : undefined;
  if (!shop) {
    console.error('Usage: merge-duplicate-products.ts --shop <shopId> [--apply]');
    console.error('--shop is required and there is no "all shops" fallback — clusters are never computed or merged across shops.');
    process.exit(1);
  }
  return { shop, apply };
}

function buildClusters(products: ProductRow[]): Cluster[] {
  const groups = new Map<string, ProductRow[]>();
  for (const product of products) {
    const key = normalizeProductName(product.name);
    const list = groups.get(key) ?? [];
    list.push(product);
    groups.set(key, list);
  }
  const clusters: Cluster[] = [];
  for (const [normalizedName, group] of groups) {
    if (group.length < 2) continue;
    const sorted = group.slice().sort((a, b) => {
      const byDate = a.created_at.localeCompare(b.created_at);
      if (byDate !== 0) return byDate;
      return a.id.localeCompare(b.id);
    });
    const [survivor, ...losers] = sorted;
    clusters.push({ normalizedName, survivor, losers });
  }
  return clusters;
}

async function main(): Promise<void> {
  const { shop, apply } = parseArgs();

  const { db, pool, close } = createDatabaseConnection({
    host: process.env.DB_HOST ?? '127.0.0.1',
    port: parseInt(process.env.DB_PORT ?? '3306', 10),
    user: process.env.DB_USER ?? 'root',
    password: process.env.DB_PASSWORD ?? '',
    database: process.env.DB_NAME ?? 'pos',
  });

  try {
    const products = await db.all<ProductRow>(
      `SELECT id, name, created_at, is_active FROM products WHERE shop_id = ? AND is_active = 1 ORDER BY created_at, id`,
      shop,
    );
    const clusters = buildClusters(products);

    if (clusters.length === 0) {
      console.log(`No duplicate active products found for shop ${shop}.`);
      return;
    }

    console.log(`${clusters.length} duplicate-name cluster(s) found for shop ${shop}:\n`);

    for (const cluster of clusters) {
      const balances = await db.all<{ product_id: string; quantity: number }>(
        `SELECT product_id, quantity FROM inventory_balances WHERE shop_id = ? AND product_id IN (?)`,
        shop,
        [cluster.survivor.id, ...cluster.losers.map((l) => l.id)],
      );
      const balanceByProduct = new Map(balances.map((b) => [b.product_id, b.quantity]));
      const batchCounts = await db.all<{ product_id: string; n: number }>(
        `SELECT product_id, COUNT(*) AS n FROM product_batches WHERE shop_id = ? AND product_id IN (?) GROUP BY product_id`,
        shop,
        [cluster.survivor.id, ...cluster.losers.map((l) => l.id)],
      );
      const batchCountByProduct = new Map(batchCounts.map((b) => [b.product_id, b.n]));
      const barcodeCounts = await db.all<{ product_id: string; n: number }>(
        `SELECT product_id, COUNT(*) AS n FROM product_barcodes WHERE product_id IN (?) GROUP BY product_id`,
        [cluster.survivor.id, ...cluster.losers.map((l) => l.id)],
      );
      const barcodeCountByProduct = new Map(barcodeCounts.map((b) => [b.product_id, b.n]));
      const qrCounts = await db.all<{ product_id: string; n: number }>(
        `SELECT product_id, COUNT(*) AS n FROM product_qrcodes WHERE product_id IN (?) GROUP BY product_id`,
        [cluster.survivor.id, ...cluster.losers.map((l) => l.id)],
      );
      const qrCountByProduct = new Map(qrCounts.map((q) => [q.product_id, q.n]));

      const combinedStock =
        (balanceByProduct.get(cluster.survivor.id) ?? 0) +
        cluster.losers.reduce((sum, loser) => sum + (balanceByProduct.get(loser.id) ?? 0), 0);
      const totalBatches =
        (batchCountByProduct.get(cluster.survivor.id) ?? 0) +
        cluster.losers.reduce((sum, loser) => sum + (batchCountByProduct.get(loser.id) ?? 0), 0);
      const totalBarcodes = cluster.losers.reduce((sum, loser) => sum + (barcodeCountByProduct.get(loser.id) ?? 0), 0);
      const totalQr = cluster.losers.reduce((sum, loser) => sum + (qrCountByProduct.get(loser.id) ?? 0), 0);

      console.log(`"${cluster.normalizedName}"`);
      console.log(
        `  survivor: ${cluster.survivor.id} (created ${cluster.survivor.created_at}) stock=${balanceByProduct.get(cluster.survivor.id) ?? 0}`,
      );
      for (const loser of cluster.losers) {
        console.log(
          `  loser:    ${loser.id} (created ${loser.created_at}) stock=${balanceByProduct.get(loser.id) ?? 0}`,
        );
      }
      console.log(`  combined stock after merge: ${combinedStock}`);
      console.log(`  would repoint ${totalBarcodes} barcode(s), ${totalQr} QR code(s)`);
      console.log(`  would merge across ${totalBatches} batch row(s) total`);
      console.log(`  would deactivate ${cluster.losers.length} product(s)\n`);
    }

    if (!apply) {
      console.log('Dry run. Re-run with --apply to write the merge.');
      return;
    }

    let mergedClusters = 0;
    let skippedClusters = 0;

    for (const cluster of clusters) {
      const productIds = [cluster.survivor.id, ...cluster.losers.map((l) => l.id)];
      const ok = await runInTransaction(pool, async (tx) => {
        // Lock every product in the cluster before re-verifying anything — a purchase import
        // could be confirming concurrently against one of these products.
        const locked = await tx.all<ProductRow>(
          `SELECT id, name, created_at, is_active FROM products WHERE shop_id = ? AND id IN (?) FOR UPDATE`,
          shop,
          productIds,
        );
        const lockedById = new Map(locked.map((p) => [p.id, p]));
        const survivorRow = lockedById.get(cluster.survivor.id);
        if (!survivorRow || survivorRow.is_active !== 1) {
          console.log(`  skip "${cluster.normalizedName}" — survivor changed since scan`);
          return false;
        }
        const activeLosers = cluster.losers.filter((loser) => {
          const row = lockedById.get(loser.id);
          return row && row.is_active === 1;
        });
        if (activeLosers.length === 0) {
          console.log(`  skip "${cluster.normalizedName}" — already merged`);
          return false;
        }

        // Negative batch quantity means ledger corruption predating this script — refuse to
        // guess, same rule backfill-stock-ledger.ts follows for disagreeing balances.
        const loserBatches = await tx.all<BatchRow>(
          `SELECT id, product_id, batch_number, quantity FROM product_batches WHERE shop_id = ? AND product_id IN (?) FOR UPDATE`,
          shop,
          activeLosers.map((l) => l.id),
        );
        if (loserBatches.some((b) => b.quantity < 0)) {
          console.log(`  skip "${cluster.normalizedName}" — a loser batch has a negative quantity, needs a human`);
          return false;
        }

        const survivorBatches = await tx.all<BatchRow>(
          `SELECT id, product_id, batch_number, quantity FROM product_batches WHERE shop_id = ? AND product_id = ? FOR UPDATE`,
          shop,
          survivorRow.id,
        );
        const survivorBatchByNumber = new Map(survivorBatches.map((b) => [b.batch_number, b]));

        const now = new Date().toISOString();

        // Barcodes / QR codes: globally-unique values, safe to repoint outright.
        for (const loser of activeLosers) {
          await tx.run(`UPDATE product_barcodes SET product_id = ? WHERE product_id = ?`, survivorRow.id, loser.id);
          await tx.run(`UPDATE product_qrcodes SET product_id = ? WHERE product_id = ?`, survivorRow.id, loser.id);
        }

        for (const batch of loserBatches) {
          if (batch.quantity === 0) continue; // nothing to transfer
          const collision = survivorBatchByNumber.get(batch.batch_number);
          // One OUT + one IN, each carrying productId + batchId — recordStockMovement updates
          // product_batches.quantity AND inventory_balances.quantity together, so this is the
          // whole consolidation for this batch, not half of it.
          await recordStockMovement(tx, {
            movementId: crypto.randomUUID(),
            shopId: shop,
            productId: batch.product_id,
            batchId: batch.id,
            movementType: 'ADJUSTMENT_OUT',
            quantityChange: -batch.quantity,
            referenceType: 'PRODUCT_MERGE',
            referenceId: survivorRow.id,
            notes: `Merged into product ${survivorRow.id} by scripts/merge-duplicate-products.ts`,
            createdAt: now,
          });

          if (collision) {
            await recordStockMovement(tx, {
              movementId: crypto.randomUUID(),
              shopId: shop,
              productId: survivorRow.id,
              batchId: collision.id,
              movementType: 'ADJUSTMENT_IN',
              quantityChange: batch.quantity,
              referenceType: 'PRODUCT_MERGE',
              referenceId: batch.product_id,
              notes: `Absorbed from product ${batch.product_id}, batch ${batch.batch_number}, by scripts/merge-duplicate-products.ts`,
              createdAt: now,
            });
          } else {
            await tx.run(
              `UPDATE product_batches SET product_id = ? WHERE id = ?`,
              survivorRow.id,
              batch.id,
            );
            await recordStockMovement(tx, {
              movementId: crypto.randomUUID(),
              shopId: shop,
              productId: survivorRow.id,
              batchId: batch.id,
              movementType: 'ADJUSTMENT_IN',
              quantityChange: batch.quantity,
              referenceType: 'PRODUCT_MERGE',
              referenceId: batch.product_id,
              notes: `Absorbed from product ${batch.product_id} by scripts/merge-duplicate-products.ts`,
              createdAt: now,
            });
            survivorBatchByNumber.set(batch.batch_number, { ...batch, product_id: survivorRow.id, quantity: 0 });
          }
        }

        for (const loser of activeLosers) {
          await tx.run(`UPDATE products SET is_active = 0, updated_at = ? WHERE id = ? AND shop_id = ?`, now, loser.id, shop);
        }

        console.log(`  merged "${cluster.normalizedName}" — ${activeLosers.length} product(s) deactivated`);
        return true;
      });

      if (ok) mergedClusters += 1;
      else skippedClusters += 1;
    }

    console.log(`\nDone. ${mergedClusters} cluster(s) merged, ${skippedClusters} skipped.`);
  } finally {
    await close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

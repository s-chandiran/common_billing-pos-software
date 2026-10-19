import type { RecordMovementInput } from '@retail-pos/domain-core';
import { DomainError } from '@retail-pos/domain-core';
import type { DbClient } from './connection.js';
import { writeAuditLog } from './audit-log.js';

/**
 * Atomically applies `delta` to the shop/product balance and returns the before/after values.
 *
 * The read-modify-write is always a single statement, so the lost-update race a separate
 * SELECT-then-UPDATE has under concurrent movements on one product stays closed. The two
 * directions need different statements, though:
 *
 * - **Outbound** (`delta < 0`) is a conditional `UPDATE ... WHERE quantity + delta >= 0`.
 *   InnoDB re-evaluates that WHERE against the current row *after* it wins the X lock, so a
 *   second concurrent sale sees the first one's committed balance and fails the guard instead
 *   of overselling. Crucially it never presents a negative row to the engine.
 * - **Inbound** (`delta > 0`) keeps `INSERT ... ON DUPLICATE KEY UPDATE`, which also creates the
 *   balance row the first time stock is received.
 *
 * Why not one upsert for both: MySQL evaluates `CHECK (quantity >= 0)` (migration 004) against
 * the *candidate* row before duplicate-key resolution, so an upsert carrying a raw negative
 * delta throws ER_CHECK_CONSTRAINT_VIOLATED even when the existing balance is ample — a 500,
 * not the INSUFFICIENT_STOCK this is supposed to raise. Keep the CHECK; keep the delta
 * non-negative in anything that can be inserted.
 *
 * The follow-up SELECT reads back our own uncommitted write (the row is X-locked until this
 * transaction commits/rolls back), so `after` is accurate under contention.
 */
/**
 * Builds the message for a stock failure. Only ever called on the throw path, so the extra
 * reads cost nothing in the common case — and they are what turn "Insufficient stock for this
 * operation" (true of every failure, useful for none) into a line a counter operator can act on.
 *
 * The distinction that matters is *missing balance row* vs *not enough on hand*. A pharmacy
 * product whose `product_batches` row carries quantity while `inventory_balances` has no row at
 * all is not a shortage — it is stock that never went through `recordStockMovement`, so FEFO
 * allocates it and the balance update then matches 0 rows. Reporting that as a plain shortage
 * sends the user to count shelves for stock the ledger simply never recorded.
 */
async function describeStockFailure(
  db: DbClient,
  shopId: string,
  productId: string,
  batchId: string | null | undefined,
  requested: number,
  scope: 'BALANCE' | 'BATCH',
): Promise<string> {
  const product = await db.get<{ name: string }>(
    'SELECT name FROM products WHERE shop_id = ? AND id = ?',
    shopId,
    productId,
  );
  const label = product ? `"${product.name}"` : `product ${productId}`;

  if (scope === 'BATCH' && batchId) {
    const batch = await db.get<{ batch_number: string; quantity: number }>(
      'SELECT batch_number, quantity FROM product_batches WHERE shop_id = ? AND product_id = ? AND id = ?',
      shopId,
      productId,
      batchId,
    );
    if (!batch) {
      return `Batch not found for ${label} — it may have been deleted while this sale was open. Re-scan the item and try again.`;
    }
    return `Insufficient stock in batch ${batch.batch_number} of ${label}: ${requested} requested, ${batch.quantity} available.`;
  }

  const balance = await db.get<{ quantity: number }>(
    'SELECT quantity FROM inventory_balances WHERE shop_id = ? AND product_id = ?',
    shopId,
    productId,
  );

  if (!balance) {
    const onBatches = await db.get<{ qty: number }>(
      'SELECT COALESCE(SUM(quantity), 0) AS qty FROM product_batches WHERE shop_id = ? AND product_id = ?',
      shopId,
      productId,
    );
    const batchQty = onBatches?.qty ?? 0;
    if (batchQty > 0) {
      return (
        `${label} has no stock ledger entry, so it cannot be sold yet — its batches show ${batchQty} ` +
        `unit(s) that were never received through a purchase or stock adjustment. ` +
        `Record the opening stock for this product, then retry.`
      );
    }
    return `No stock has ever been received for ${label}. Record its opening stock before selling.`;
  }

  return `Insufficient stock for ${label}: ${requested} requested, ${balance.quantity} available.`;
}

async function applyBalanceDelta(
  db: DbClient,
  shopId: string,
  productId: string,
  delta: number,
  updatedAt: string,
  batchId: string | null | undefined,
): Promise<{ before: number; after: number }> {
  if (delta < 0) {
    const updated = await db.run(
      `UPDATE inventory_balances
          SET quantity = quantity + ?, updated_at = ?
        WHERE shop_id = ? AND product_id = ? AND quantity + ? >= 0`,
      delta,
      updatedAt,
      shopId,
      productId,
      delta,
    );
    // 0 rows means either no balance row at all (nothing was ever received for this
    // product) or not enough on hand. They are different problems with different fixes,
    // so the message says which one happened.
    if (updated.changes !== 1) {
      throw new DomainError(
        'INSUFFICIENT_STOCK',
        await describeStockFailure(db, shopId, productId, batchId, -delta, 'BALANCE'),
      );
    }
  } else if (delta > 0) {
    // VALUES(col) (not the `AS alias` row-alias form added in MySQL 8.0.19) — MariaDB never
    // implemented the alias syntax, and a shared-hosting "MySQL" database (Hostinger included)
    // is frequently actually MariaDB under the hood. VALUES(col) works identically on both and
    // on every MySQL version; MySQL 8.0.20+ only deprecates it with a warning, it still runs.
    await db.run(
      `INSERT INTO inventory_balances (shop_id, product_id, quantity, updated_at)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE quantity = inventory_balances.quantity + VALUES(quantity),
         updated_at = VALUES(updated_at)`,
      shopId,
      productId,
      delta,
      updatedAt,
    );
  }

  const row = await db.get<{ quantity: number }>(
    'SELECT quantity FROM inventory_balances WHERE shop_id = ? AND product_id = ?',
    shopId,
    productId,
  );
  const after = row?.quantity ?? 0;
  return { before: after - delta, after };
}

/** Record stock movement within an existing transaction — call with a transaction-scoped DbClient. */
export async function recordStockMovement(db: DbClient, input: RecordMovementInput): Promise<void> {
  const { before, after } = await applyBalanceDelta(
    db,
    input.shopId,
    input.productId,
    input.quantityChange,
    input.createdAt,
    input.batchId,
  );

  if (after < 0) {
    throw new DomainError(
      'INSUFFICIENT_STOCK',
      await describeStockFailure(
        db,
        input.shopId,
        input.productId,
        input.batchId,
        -input.quantityChange,
        'BALANCE',
      ),
    );
  }

  if (input.batchId) {
    const updated = await db.run(
      `UPDATE product_batches SET quantity = quantity + ?, updated_at = ?
       WHERE id = ? AND shop_id = ? AND product_id = ? AND quantity + ? >= 0`,
      input.quantityChange,
      input.createdAt,
      input.batchId,
      input.shopId,
      input.productId,
      input.quantityChange,
    );
    if (updated.changes !== 1) {
      throw new DomainError(
        'INSUFFICIENT_STOCK',
        await describeStockFailure(
          db,
          input.shopId,
          input.productId,
          input.batchId,
          -input.quantityChange,
          'BATCH',
        ),
      );
    }
  }

  await db.run(
    `INSERT INTO stock_movements (
      id, shop_id, product_id, batch_id, movement_type,
      quantity_before, quantity_change, quantity_after,
      reference_type, reference_id, notes, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.movementId,
    input.shopId,
    input.productId,
    input.batchId ?? null,
    input.movementType,
    before,
    input.quantityChange,
    after,
    input.referenceType ?? null,
    input.referenceId ?? null,
    input.notes ?? null,
    input.createdBy ?? null,
    input.createdAt,
  );

  // Single choke point for stock writes (purchase confirm, sales, manual adjustment all
  // go through here), so this is the one place STOCK_ADJUSTED is recorded — do not also
  // write it from a caller, that would double the audit trail for one movement.
  await writeAuditLog(db, {
    shopId: input.shopId,
    userId: input.createdBy ?? null,
    action: 'STOCK_ADJUSTED',
    entityType: 'stock_movement',
    entityId: input.movementId,
    metadata: {
      movementType: input.movementType,
      productId: input.productId,
      quantityChange: input.quantityChange,
      referenceType: input.referenceType ?? null,
      referenceId: input.referenceId ?? null,
    },
  });
}

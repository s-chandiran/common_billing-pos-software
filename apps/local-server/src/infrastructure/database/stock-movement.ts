import type { RecordMovementInput } from '@retail-pos/domain-core';
import { DomainError } from '@retail-pos/domain-core';
import type { DbClient } from './connection.js';

async function getBalance(db: DbClient, shopId: string, productId: string): Promise<number> {
  const row = await db.get<{ quantity: number }>(
    'SELECT quantity FROM inventory_balances WHERE shop_id = ? AND product_id = ?',
    shopId,
    productId,
  );
  return row?.quantity ?? 0;
}

/** Record stock movement within an existing transaction — call with a transaction-scoped DbClient. */
export async function recordStockMovement(db: DbClient, input: RecordMovementInput): Promise<void> {
  const before = await getBalance(db, input.shopId, input.productId);
  const after = before + input.quantityChange;

  if (after < 0) {
    throw new DomainError('INSUFFICIENT_STOCK', 'Insufficient stock for this operation');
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
      throw new DomainError('INSUFFICIENT_STOCK', 'Insufficient batch stock for this operation');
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

  const existing = await db.get(
    'SELECT product_id FROM inventory_balances WHERE shop_id = ? AND product_id = ?',
    input.shopId,
    input.productId,
  );

  if (existing) {
    await db.run(
      'UPDATE inventory_balances SET quantity = ?, updated_at = ? WHERE shop_id = ? AND product_id = ?',
      after,
      input.createdAt,
      input.shopId,
      input.productId,
    );
  } else {
    await db.run(
      'INSERT INTO inventory_balances (shop_id, product_id, quantity, updated_at) VALUES (?, ?, ?, ?)',
      input.shopId,
      input.productId,
      after,
      input.createdAt,
    );
  }
}

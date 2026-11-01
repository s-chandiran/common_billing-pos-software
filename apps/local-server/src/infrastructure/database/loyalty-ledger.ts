import crypto from 'node:crypto';
import type { DbClient } from './connection.js';
import { writeAuditLog } from './audit-log.js';

export type LoyaltyEntryType = 'EARN' | 'REDEEM' | 'EARN_REVERSAL' | 'REDEEM_RESTORE';

export interface LoyaltyEntryInput {
  shopId: string;
  customerId: string;
  entryType: LoyaltyEntryType;
  /** Signed: positive adds to the balance, negative takes from it. */
  pointsChange: number;
  saleId?: string | null;
  saleReturnId?: string | null;
  saleVoidId?: string | null;
  createdBy: string | null;
  createdAt: string;
}

/**
 * The single writer of `customers.loyalty_points` — the loyalty twin of recordStockMovement().
 * Locks the customer row, applies the change, and appends the ledger row in the caller's
 * transaction, so the balance and its history can never disagree.
 *
 * The balance is clamped at zero: a customer who spent the points a later-voided bill earned
 * cannot go negative. The ledger records the change that was actually applied, and that figure is
 * returned (0 means nothing was written).
 */
export async function recordLoyaltyEntry(tx: DbClient, entry: LoyaltyEntryInput): Promise<number> {
  const customer = await tx.get<{ loyalty_points: number | string }>(
    'SELECT loyalty_points FROM customers WHERE shop_id = ? AND id = ? FOR UPDATE',
    entry.shopId,
    entry.customerId,
  );
  if (!customer) return 0;

  const before = Number(customer.loyalty_points);
  const after = Math.max(0, before + entry.pointsChange);
  const applied = after - before;
  if (applied === 0) return 0;

  await tx.run(
    'UPDATE customers SET loyalty_points = ? WHERE shop_id = ? AND id = ?',
    after,
    entry.shopId,
    entry.customerId,
  );
  await tx.run(
    `INSERT INTO customer_loyalty_ledger (
      id, shop_id, customer_id, entry_type, points_change, balance_after,
      sale_id, sale_return_id, sale_void_id, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    crypto.randomUUID(),
    entry.shopId,
    entry.customerId,
    entry.entryType,
    applied,
    after,
    entry.saleId ?? null,
    entry.saleReturnId ?? null,
    entry.saleVoidId ?? null,
    entry.createdBy,
    entry.createdAt,
  );
  await writeAuditLog(tx, {
    shopId: entry.shopId,
    userId: entry.createdBy,
    action: 'CUSTOMER_LOYALTY_CHANGED',
    entityType: 'customer',
    entityId: entry.customerId,
    metadata: { entryType: entry.entryType, pointsChange: applied, balanceAfter: after },
  });
  return applied;
}

import { randomUUID } from 'node:crypto';
import { DomainError } from '@retail-pos/domain-core';
import type mysql from 'mysql2/promise';
import { runInTransaction } from '../infrastructure/database/connection.js';
import { recordStockMovement } from '../infrastructure/database/stock-movement.js';
import { shopLocalClock } from '../infrastructure/database/repositories/reports.repository.js';

export type WriteOffReason = 'EXPIRED' | 'BROKEN' | 'LEAKED' | 'STORAGE_FAULT' | 'OTHER';

export interface WriteOffInput {
  shopId: string;
  batchId: string;
  quantity: number;
  reasonCode: WriteOffReason;
  notes?: string | null;
  clientRequestId: string;
  createdBy: string | null;
}

export interface WriteOffRecord {
  id: string;
  productId: string;
  productName: string;
  batchId: string;
  batchNumber: string;
  quantity: number;
  reasonCode: WriteOffReason;
  notes: string | null;
  movementId: string;
  clientRequestId: string;
  createdBy: string | null;
  createdAt: string;
}

type WriteOffRow = {
  id: string;
  product_id: string;
  product_name: string;
  batch_id: string;
  batch_number: string;
  quantity: number;
  reason_code: WriteOffReason;
  notes: string | null;
  movement_id: string;
  client_request_id: string;
  created_by: string | null;
  created_at: string;
};

const SELECT_WRITE_OFF = `
  SELECT w.id, w.product_id, p.name AS product_name, w.batch_id, b.batch_number, w.quantity,
         w.reason_code, w.notes, w.movement_id, w.client_request_id, w.created_by, w.created_at
    FROM stock_write_offs w
    JOIN products p ON p.id = w.product_id AND p.shop_id = w.shop_id
    JOIN product_batches b ON b.id = w.batch_id AND b.shop_id = w.shop_id`;

function mapRow(r: WriteOffRow): WriteOffRecord {
  return {
    id: r.id,
    productId: r.product_id,
    productName: r.product_name,
    batchId: r.batch_id,
    batchNumber: r.batch_number,
    quantity: Number(r.quantity),
    reasonCode: r.reason_code,
    notes: r.notes,
    movementId: r.movement_id,
    clientRequestId: r.client_request_id,
    createdBy: r.created_by,
    createdAt: r.created_at,
  };
}

/** True when the batch expiry date (YYYY-MM-DD) is before the shop-local day. */
export function isExpiredOn(expiryDate: string | null, today: string): boolean {
  return Boolean(expiryDate) && String(expiryDate).slice(0, 10) < today;
}

/** Pure rule check, exported for unit tests. Throws a DomainError when the request is not allowed. */
export function assertWriteOffAllowed(
  input: { quantity: number; reasonCode: WriteOffReason; notes?: string | null },
  batch: { quantity: number; expiryDate: string | null },
  today: string,
): void {
  if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
    throw new DomainError('VALIDATION_ERROR', 'Write-off quantity must be a positive whole number');
  }
  if (input.reasonCode === 'OTHER' && !input.notes?.trim()) {
    throw new DomainError('VALIDATION_ERROR', 'A note is required for reason OTHER');
  }
  if (input.reasonCode === 'EXPIRED' && !isExpiredOn(batch.expiryDate, today)) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `This batch has not expired (expiry ${batch.expiryDate ?? 'unknown'}). Use a damage reason, or wait until it expires.`,
    );
  }
  if (input.quantity > batch.quantity) {
    throw new DomainError(
      'INSUFFICIENT_STOCK',
      `Cannot write off ${input.quantity}: only ${batch.quantity} left in this batch.`,
    );
  }
}

export class StockWriteOffService {
  constructor(private readonly pool: mysql.Pool) {}

  /**
   * One transaction: lock the batch -> idempotency check -> validate -> recordStockMovement()
   * -> write-off row. A repeated clientRequestId returns the first record and deducts nothing.
   */
  async writeOff(input: WriteOffInput): Promise<{ record: WriteOffRecord; replayed: boolean }> {
    return runInTransaction(this.pool, async (tx) => {
      const batch = await tx.get<{
        id: string;
        product_id: string;
        quantity: number;
        expiry_date: string | null;
      }>(
        `SELECT id, product_id, quantity, expiry_date FROM product_batches
          WHERE shop_id = ? AND id = ? FOR UPDATE`,
        input.shopId,
        input.batchId,
      );
      if (!batch) throw new DomainError('NOT_FOUND', 'Batch not found');

      // Checked after the batch lock so two identical requests serialize: the second sees the first.
      const existing = await tx.get<WriteOffRow>(
        `${SELECT_WRITE_OFF} WHERE w.shop_id = ? AND w.client_request_id = ?`,
        input.shopId,
        input.clientRequestId,
      );
      if (existing) {
        if (existing.batch_id !== input.batchId) {
          throw new DomainError('CONFLICT', 'This request id was already used for a different batch');
        }
        return { record: mapRow(existing), replayed: true };
      }

      assertWriteOffAllowed(
        input,
        { quantity: Number(batch.quantity), expiryDate: batch.expiry_date },
        shopLocalClock().date,
      );

      const now = new Date().toISOString();
      const id = randomUUID();
      const movementId = randomUUID();
      const notes = input.notes?.trim() || null;

      await recordStockMovement(tx, {
        shopId: input.shopId,
        productId: batch.product_id,
        batchId: batch.id,
        movementType: input.reasonCode === 'EXPIRED' ? 'EXPIRED' : 'DAMAGE',
        quantityChange: -input.quantity,
        referenceType: 'STOCK_WRITE_OFF',
        referenceId: id,
        notes: `Write-off ${input.reasonCode}${notes ? `: ${notes}` : ''}`,
        createdBy: input.createdBy,
        movementId,
        createdAt: now,
      });

      await tx.run(
        `INSERT INTO stock_write_offs
           (id, shop_id, product_id, batch_id, quantity, reason_code, notes, movement_id,
            client_request_id, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        input.shopId,
        batch.product_id,
        batch.id,
        input.quantity,
        input.reasonCode,
        notes,
        movementId,
        input.clientRequestId,
        input.createdBy,
        now,
      );

      const row = await tx.get<WriteOffRow>(`${SELECT_WRITE_OFF} WHERE w.shop_id = ? AND w.id = ?`, input.shopId, id);
      return { record: mapRow(row!), replayed: false };
    });
  }

  async list(
    shopId: string,
    opts: { batchId?: string | undefined; productId?: string | undefined; page: number; pageSize: number },
  ): Promise<{ items: WriteOffRecord[]; total: number }> {
    const where = ['w.shop_id = ?'];
    const params: unknown[] = [shopId];
    if (opts.batchId) {
      where.push('w.batch_id = ?');
      params.push(opts.batchId);
    }
    if (opts.productId) {
      where.push('w.product_id = ?');
      params.push(opts.productId);
    }
    const [countRows] = await this.pool.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS n FROM stock_write_offs w WHERE ${where.join(' AND ')}`,
      params,
    );
    const [rows] = await this.pool.query<mysql.RowDataPacket[]>(
      `${SELECT_WRITE_OFF} WHERE ${where.join(' AND ')} ORDER BY w.created_at DESC LIMIT ? OFFSET ?`,
      [...params, opts.pageSize, (opts.page - 1) * opts.pageSize],
    );
    return {
      items: (rows as unknown as WriteOffRow[]).map(mapRow),
      total: Number(countRows[0]?.n ?? 0),
    };
  }
}

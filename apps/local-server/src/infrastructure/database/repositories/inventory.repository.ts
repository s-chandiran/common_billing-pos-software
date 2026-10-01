import type { InventoryRepository, RecordMovementInput, StockMovement } from '@retail-pos/domain-core';
import { runInTransaction, type DbClient } from '../connection.js';
import { recordStockMovement } from '../stock-movement.js';
import type mysql from 'mysql2/promise';

type MovementRow = {
  id: string;
  shop_id: string;
  product_id: string;
  batch_id: string | null;
  movement_type: string;
  quantity_before: number;
  quantity_change: number;
  quantity_after: number;
  reference_type: string | null;
  reference_id: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
};

export class SqliteInventoryRepository implements InventoryRepository {
  constructor(
    private readonly db: DbClient,
    private readonly pool: mysql.Pool,
  ) {}

  async productExists(shopId: string, productId: string): Promise<boolean> {
    const row = await this.db.get<{ id: string }>(
      'SELECT id FROM products WHERE shop_id = ? AND id = ?',
      shopId,
      productId,
    );
    return Boolean(row);
  }

  async batchExists(shopId: string, productId: string, batchId: string): Promise<boolean> {
    const row = await this.db.get<{ id: string }>(
      'SELECT id FROM product_batches WHERE shop_id = ? AND product_id = ? AND id = ?',
      shopId,
      productId,
      batchId,
    );
    return Boolean(row);
  }

  async getBalance(shopId: string, productId: string): Promise<number> {
    const row = await this.db.get<{ quantity: number }>(
      `SELECT ib.quantity
       FROM inventory_balances ib
       JOIN products p ON p.id = ib.product_id AND p.shop_id = ib.shop_id
       WHERE ib.shop_id = ? AND ib.product_id = ?`,
      shopId,
      productId,
    );
    return row?.quantity ?? 0;
  }

  async recordMovement(input: RecordMovementInput): Promise<StockMovement> {
    return runInTransaction(this.pool, async (tx) => {
      await recordStockMovement(tx, input);

      const row = await tx.get<MovementRow>(
        'SELECT * FROM stock_movements WHERE id = ?',
        input.movementId,
      );

      return mapMovement(row!);
    });
  }

  async listBalances(shopId: string) {
    const rows = await this.db.all<{
      product_id: string;
      quantity: number;
      updated_at: string;
      product_name: string;
    }>(
      `SELECT ib.product_id, ib.quantity, ib.updated_at, p.name as product_name
       FROM inventory_balances ib
       JOIN products p ON p.id = ib.product_id AND p.shop_id = ib.shop_id
       WHERE ib.shop_id = ?
       ORDER BY p.name`,
      shopId,
    );

    return rows.map((r) => ({
      productId: r.product_id,
      productName: r.product_name,
      quantity: r.quantity,
      updatedAt: r.updated_at,
    }));
  }

  async listMovements(shopId: string, productId: string, limit = 100): Promise<StockMovement[]> {
    const rows = await this.db.all<MovementRow>(
      `SELECT * FROM stock_movements
       WHERE shop_id = ? AND product_id = ?
       ORDER BY created_at DESC LIMIT ?`,
      shopId,
      productId,
      limit,
    );
    return rows.map(mapMovement);
  }

  async sumMovements(shopId: string, productId: string): Promise<number> {
    const row = await this.db.get<{ total: number }>(
      `SELECT COALESCE(SUM(quantity_change), 0) as total FROM stock_movements
       WHERE shop_id = ? AND product_id = ?`,
      shopId,
      productId,
    );
    // mysql2 returns SUM() as a DECIMAL string; reconcileProduct compares it with `===`.
    return Number(row!.total);
  }

  async hasOpeningStock(shopId: string, productId: string): Promise<boolean> {
    const row = await this.db.get<{ found: number }>(
      `SELECT 1 as found FROM stock_movements
       WHERE shop_id = ? AND product_id = ? AND movement_type = 'OPENING_STOCK' LIMIT 1`,
      shopId,
      productId,
    );
    return Boolean(row);
  }
}

function mapMovement(row: MovementRow): StockMovement {
  return {
    id: row.id,
    shopId: row.shop_id,
    productId: row.product_id,
    batchId: row.batch_id,
    movementType: row.movement_type as StockMovement['movementType'],
    quantityBefore: row.quantity_before,
    quantityChange: row.quantity_change,
    quantityAfter: row.quantity_after,
    referenceType: row.reference_type,
    referenceId: row.reference_id,
    notes: row.notes,
    createdBy: row.created_by,
    createdAt: row.created_at,
  };
}

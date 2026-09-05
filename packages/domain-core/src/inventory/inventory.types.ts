import type { MovementType } from '@retail-pos/shared-types';

export interface InventoryBalance {
  productId: string;
  productName: string;
  quantity: number;
  updatedAt: string;
}

export interface StockMovement {
  id: string;
  shopId: string;
  productId: string;
  batchId: string | null;
  movementType: MovementType;
  quantityBefore: number;
  quantityChange: number;
  quantityAfter: number;
  referenceType: string | null;
  referenceId: string | null;
  notes: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface RecordMovementInput {
  shopId: string;
  productId: string;
  batchId?: string | null;
  movementType: MovementType;
  quantityChange: number;
  referenceType?: string | null;
  referenceId?: string | null;
  notes?: string | null;
  createdBy?: string | null;
  movementId: string;
  createdAt: string;
}

/** Every read is shop-scoped: a product id from another shop must resolve to
 *  "not found" / empty, never to that shop's rows. */
export interface InventoryRepository {
  productExists(shopId: string, productId: string): Promise<boolean>;
  batchExists(shopId: string, productId: string, batchId: string): Promise<boolean>;
  getBalance(shopId: string, productId: string): Promise<number>;
  recordMovement(input: RecordMovementInput): Promise<StockMovement>;
  listBalances(shopId: string): Promise<InventoryBalance[]>;
  listMovements(shopId: string, productId: string, limit?: number): Promise<StockMovement[]>;
  sumMovements(shopId: string, productId: string): Promise<number>;
  hasOpeningStock(shopId: string, productId: string): Promise<boolean>;
}

export interface OpeningStockInput {
  shopId: string;
  productId: string;
  quantity: number;
  batchId?: string | null;
  notes?: string | null;
  createdBy?: string | null;
}

export interface AdjustmentInput {
  shopId: string;
  productId: string;
  direction: 'IN' | 'OUT';
  quantity: number;
  batchId?: string | null;
  notes?: string | null;
  createdBy?: string | null;
}

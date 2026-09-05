import { DomainError } from '../errors/domain-error.js';
import type {
  AdjustmentInput,
  InventoryRepository,
  OpeningStockInput,
  StockMovement,
} from './inventory.types.js';

export interface InventoryServiceDeps {
  inventoryRepo: InventoryRepository;
  now?: () => Date;
  generateId?: () => string;
}

export class InventoryService {
  private readonly now: () => Date;
  private readonly generateId: () => string;

  constructor(private readonly deps: InventoryServiceDeps) {
    this.now = deps.now ?? (() => new Date());
    this.generateId = deps.generateId ?? (() => crypto.randomUUID());
  }

  async addOpeningStock(input: OpeningStockInput): Promise<StockMovement> {
    await this.assertProduct(input.shopId, input.productId);
    this.assertPositiveQuantity(input.quantity, 'Opening stock quantity');

    if (input.batchId) {
      const batchOk = await this.deps.inventoryRepo.batchExists(
        input.shopId,
        input.productId,
        input.batchId,
      );
      if (!batchOk) throw new DomainError('NOT_FOUND', 'Batch not found for product');
    }

    const hasOpening = await this.deps.inventoryRepo.hasOpeningStock(input.shopId, input.productId);
    if (hasOpening) {
      throw new DomainError('CONFLICT', 'Opening stock already recorded for this product');
    }

    return this.deps.inventoryRepo.recordMovement({
      shopId: input.shopId,
      productId: input.productId,
      batchId: input.batchId ?? null,
      movementType: 'OPENING_STOCK',
      quantityChange: input.quantity,
      notes: input.notes ?? null,
      createdBy: input.createdBy ?? null,
      movementId: this.generateId(),
      createdAt: this.now().toISOString(),
    });
  }

  async adjustStock(input: AdjustmentInput): Promise<StockMovement> {
    await this.assertProduct(input.shopId, input.productId);
    this.assertPositiveQuantity(input.quantity, 'Adjustment quantity');

    if (input.batchId) {
      const batchOk = await this.deps.inventoryRepo.batchExists(
        input.shopId,
        input.productId,
        input.batchId,
      );
      if (!batchOk) throw new DomainError('NOT_FOUND', 'Batch not found for product');
    }

    const quantityChange = input.direction === 'IN' ? input.quantity : -input.quantity;
    const movementType = input.direction === 'IN' ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT';

    return this.deps.inventoryRepo.recordMovement({
      shopId: input.shopId,
      productId: input.productId,
      batchId: input.batchId ?? null,
      movementType,
      quantityChange,
      notes: input.notes ?? null,
      createdBy: input.createdBy ?? null,
      movementId: this.generateId(),
      createdAt: this.now().toISOString(),
    });
  }

  listStock(shopId: string) {
    return this.deps.inventoryRepo.listBalances(shopId);
  }

  async listMovements(shopId: string, productId: string, limit?: number) {
    await this.assertProduct(shopId, productId);
    return this.deps.inventoryRepo.listMovements(shopId, productId, limit);
  }

  /** Reconcile projection vs ledger — for tests and admin scripts. */
  async reconcileProduct(
    shopId: string,
    productId: string,
  ): Promise<{ balance: number; ledgerSum: number; matches: boolean }> {
    await this.assertProduct(shopId, productId);
    const balance = await this.deps.inventoryRepo.getBalance(shopId, productId);
    const ledgerSum = await this.deps.inventoryRepo.sumMovements(shopId, productId);
    return { balance, ledgerSum, matches: balance === ledgerSum };
  }

  private async assertProduct(shopId: string, productId: string): Promise<void> {
    const exists = await this.deps.inventoryRepo.productExists(shopId, productId);
    if (!exists) throw new DomainError('NOT_FOUND', 'Product not found');
  }

  private assertPositiveQuantity(quantity: number, label: string): void {
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new DomainError('VALIDATION_ERROR', `${label} must be a positive integer`);
    }
  }
}

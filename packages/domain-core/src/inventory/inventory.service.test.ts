import { describe, expect, it, vi } from 'vitest';
import { InventoryService } from './inventory.service.js';
import type { InventoryRepository, StockMovement } from './inventory.types.js';

function createRepo(overrides: Partial<InventoryRepository> = {}): InventoryRepository {
  return {
    productExists: vi.fn().mockResolvedValue(true),
    batchExists: vi.fn().mockResolvedValue(true),
    getBalance: vi.fn().mockResolvedValue(0),
    recordMovement: vi.fn().mockResolvedValue({
      id: 'm1',
      shopId: 'default',
      productId: 'p1',
      batchId: null,
      movementType: 'OPENING_STOCK',
      quantityBefore: 0,
      quantityChange: 10,
      quantityAfter: 10,
      referenceType: null,
      referenceId: null,
      notes: null,
      createdBy: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    } satisfies StockMovement),
    listBalances: vi.fn().mockResolvedValue([]),
    listMovements: vi.fn().mockResolvedValue([]),
    sumMovements: vi.fn().mockResolvedValue(0),
    hasOpeningStock: vi.fn().mockResolvedValue(false),
    ...overrides,
  };
}

describe('InventoryService', () => {
  it('records opening stock once', async () => {
    const repo = createRepo();
    const service = new InventoryService({ inventoryRepo: repo });

    await service.addOpeningStock({ shopId: 'default', productId: 'p1', quantity: 50 });

    expect(repo.recordMovement).toHaveBeenCalledWith(
      expect.objectContaining({ movementType: 'OPENING_STOCK', quantityChange: 50 }),
    );
  });

  it('rejects second opening stock', async () => {
    const repo = createRepo({
      hasOpeningStock: vi.fn().mockResolvedValue(true),
    });
    const service = new InventoryService({ inventoryRepo: repo });

    await expect(
      service.addOpeningStock({ shopId: 'default', productId: 'p1', quantity: 5 }),
    ).rejects.toThrow('Opening stock already recorded');
  });

  it('adjustment OUT uses negative quantity change', async () => {
    const repo = createRepo();
    const service = new InventoryService({ inventoryRepo: repo });

    await service.adjustStock({
      shopId: 'default',
      productId: 'p1',
      direction: 'OUT',
      quantity: 3,
    });

    expect(repo.recordMovement).toHaveBeenCalledWith(
      expect.objectContaining({ movementType: 'ADJUSTMENT_OUT', quantityChange: -3 }),
    );
  });
});

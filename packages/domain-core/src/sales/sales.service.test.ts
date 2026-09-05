import { describe, expect, it, vi } from 'vitest';
import { SalesService } from './sales.service.js';
import type { SalesRepository, SaleResult } from './sales.types.js';

const saleResult: SaleResult = {
  id: 's1',
  invoiceNumber: 'INV-20260830-001',
  clientTransactionId: '11111111-1111-1111-1111-111111111111',
  status: 'COMPLETED',
  subtotalPaise: 1000,
  totalPaise: 1000,
  items: [],
  payments: [{ method: 'CASH', amountPaise: 1000 }],
  createdAt: '2026-08-30T10:00:00.000Z',
};

function createRepo(overrides: Partial<SalesRepository> = {}): SalesRepository {
  return {
    findIdempotency: vi.fn().mockResolvedValue(null),
    createSaleAtomic: vi.fn().mockResolvedValue(saleResult),
    ...overrides,
  };
}

describe('SalesService', () => {
  it('returns cached result for idempotent retry', async () => {
    const repo = createRepo({
      findIdempotency: vi.fn().mockResolvedValue({
        clientTransactionId: '11111111-1111-1111-1111-111111111111',
        shopId: 'default',
        requestHash: 'same-hash',
        status: 'COMPLETED',
        responseJson: JSON.stringify(saleResult),
      }),
    });
    const service = new SalesService({ salesRepo: repo, allocateFefo: () => [] });

    const result = await service.createSale({
      shopId: 'default',
      terminalId: null,
      clientTransactionId: '11111111-1111-1111-1111-111111111111',
      requestHash: 'same-hash',
      createdBy: null,
      items: [{ productId: 'p1', quantity: 1 }],
      payments: [{ method: 'CASH', amountPaise: 1000 }],
    });

    expect(result.id).toBe('s1');
    expect(repo.createSaleAtomic).not.toHaveBeenCalled();
  });

  it('rejects hash mismatch on duplicate clientTransactionId', async () => {
    const repo = createRepo({
      findIdempotency: vi.fn().mockResolvedValue({
        clientTransactionId: '11111111-1111-1111-1111-111111111111',
        shopId: 'default',
        requestHash: 'old-hash',
        status: 'COMPLETED',
        responseJson: JSON.stringify(saleResult),
      }),
    });
    const service = new SalesService({ salesRepo: repo, allocateFefo: () => [] });

    await expect(
      service.createSale({
        shopId: 'default',
        terminalId: null,
        clientTransactionId: '11111111-1111-1111-1111-111111111111',
        requestHash: 'new-hash',
        createdBy: null,
        items: [{ productId: 'p1', quantity: 1 }],
        payments: [{ method: 'CASH', amountPaise: 1000 }],
      }),
    ).rejects.toThrow('clientTransactionId already used');
  });
});

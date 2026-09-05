import { describe, expect, it } from 'vitest';
import { allocateFefo, isExpired } from './fefo.js';

describe('FEFO allocation', () => {
  const batches = [
    {
      id: 'b1',
      productId: 'p1',
      batchNumber: 'A',
      expiryDate: '2026-12-01',
      quantity: 50,
      sellingPricePaise: 1000,
    },
    {
      id: 'b2',
      productId: 'p1',
      batchNumber: 'B',
      expiryDate: '2027-06-01',
      quantity: 100,
      sellingPricePaise: 1000,
    },
  ];

  it('allocates from nearest expiry first', () => {
    const result = allocateFefo(batches, 60, '2026-08-30');
    expect(result).toEqual([
      { batchId: 'b1', quantity: 50, expiryDate: '2026-12-01' },
      { batchId: 'b2', quantity: 10, expiryDate: '2027-06-01' },
    ]);
  });

  it('excludes expired batches', () => {
    const result = allocateFefo(batches, 10, '2027-01-01');
    expect(result).toEqual([{ batchId: 'b2', quantity: 10, expiryDate: '2027-06-01' }]);
  });

  it('returns empty when insufficient stock', () => {
    expect(allocateFefo(batches, 200, '2026-08-30')).toEqual([]);
  });
});

describe('expiry check', () => {
  it('detects expired medicine', () => {
    expect(isExpired('2026-08-29', '2026-08-30')).toBe(true);
    expect(isExpired('2026-08-30', '2026-08-30')).toBe(false);
  });
});

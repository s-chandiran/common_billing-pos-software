import { describe, expect, it } from 'vitest';
import { assertOneExpiryPerBatch } from './application/purchases.service.js';

// docs/domain/batch-integrity.md §2.1 — one invoice may not give one product's batch two expiries.
// The check against stock already on the shelf runs inside the Confirm transaction (DB-backed).
describe('assertOneExpiryPerBatch', () => {
  const line = (over: Record<string, unknown>) => ({
    sNo: 1,
    productId: 'p1' as string | null,
    productName: 'Paracetamol',
    batchNo: 'B001',
    expDate: '2027-12-31',
    ...over,
  });

  it('allows the same batch twice with the same expiry', () => {
    expect(() => assertOneExpiryPerBatch([line({}), line({ sNo: 2 })])).not.toThrow();
  });

  it('rejects the same product + batch with two expiries', () => {
    expect(() => assertOneExpiryPerBatch([line({}), line({ sNo: 2, expDate: '2028-06-30' })])).toThrow(
      /Items 1 and 2.*two expiry dates/,
    );
  });

  it('allows the same batch number on different products, and different batches', () => {
    expect(() =>
      assertOneExpiryPerBatch([line({}), line({ sNo: 2, productId: 'p2', expDate: '2028-06-30' })]),
    ).not.toThrow();
    expect(() => assertOneExpiryPerBatch([line({}), line({ sNo: 2, batchNo: 'B002', expDate: '2028-06-30' })])).not.toThrow();
  });

  it('keys new (unmatched-to-catalog) rows by name', () => {
    expect(() =>
      assertOneExpiryPerBatch([
        line({ productId: null }),
        line({ sNo: 2, productId: null, productName: ' paracetamol ', expDate: '2028-06-30' }),
      ]),
    ).toThrow();
  });
});

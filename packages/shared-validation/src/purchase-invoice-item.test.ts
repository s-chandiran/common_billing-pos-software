import { describe, expect, it } from 'vitest';
import { updatePurchaseInvoiceItemSchema } from './index.js';

describe('updatePurchaseInvoiceItemSchema', () => {
  const base = {
    id: '11111111-1111-1111-1111-111111111111',
    matchStatus: 'NEW' as const,
    productName: 'Paracetamol',
    batchNo: 'B1',
    expDate: '2028-01-01',
    saleRatePaise: 500,
    cgstPercent: 6,
    sgstPercent: 6,
    quantity: 1,
  };

  // Ex-GST sale price above MRP is accepted; GST is capped at MRP at sale time, not here.
  it('accepts a strip price above MRP (capped at MRP at sale time, not rejected)', () => {
    const result = updatePurchaseInvoiceItemSchema.safeParse({
      ...base,
      mrpPaise: 1000,
      sellingPricePaise: 1001,
    });
    expect(result.success).toBe(true);
  });

  it('accepts a strip price at or below MRP', () => {
    const result = updatePurchaseInvoiceItemSchema.safeParse({
      ...base,
      mrpPaise: 1000,
      sellingPricePaise: 1000,
    });
    expect(result.success).toBe(true);
  });

  it('allows sellingPricePaise to be omitted', () => {
    const result = updatePurchaseInvoiceItemSchema.safeParse({
      ...base,
      mrpPaise: 1000,
    });
    expect(result.success).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import { parseExpiryToken, parsePurchaseInvoiceText } from './purchase-invoice.js';

describe('parseExpiryToken', () => {
  it('normalizes MM/YY to month-end ISO', () => {
    expect(parseExpiryToken('05/28')).toBe('2028-05-31');
  });

  it('accepts ISO dates', () => {
    expect(parseExpiryToken('2027-12-30')).toBe('2027-12-30');
  });
});

describe('parsePurchaseInvoiceText', () => {
  it('reads every purchase-list column from a headered table', () => {
    const text = `
Invoice No CP-26-27-179
S.No Particulars HSN Pack Batch Exp Qty MRP Rate GST Amount
1 Amlodipine 5 mg Tabs 300490 10x10 169AM13 05/28 30 53.65 5.90 12 177.00
2 Cetirizine 10 mg Tabs 300490 10x10 M26639001 12/27 50 17.66 2.77 12 138.50
Grand Total 315.50
`;
    const lines = parsePurchaseInvoiceText(text);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual({
      name: 'Amlodipine 5 mg Tabs',
      hsn: '300490',
      pack: '10x10',
      batchNumber: '169AM13',
      expiryDate: '2028-05-31',
      quantity: 30,
      mrp: 53.65,
      saleRate: 5.9,
      gstRatePercent: 12,
    });
    expect(lines[1]?.batchNumber).toBe('M26639001');
    expect(lines[1]?.expiryDate).toBe('2027-12-31');
  });

  it('treats the column before MRP as free quantity when both are whole numbers', () => {
    const lines = parsePurchaseInvoiceText(
      'S.No Particulars HSN Pack Batch Exp Qty Free MRP Rate GST Amount\n1 Dolo 650 300490 15x10 DL650A 08/27 20 2 35.00 12.50 12 250.00',
    );
    expect(lines[0]).toMatchObject({
      name: 'Dolo 650',
      quantity: 20,
      freeQuantity: 2,
      mrp: 35,
      saleRate: 12.5,
      gstRatePercent: 12,
    });
  });

  it('parses a compact line without HSN or GST', () => {
    const lines = parsePurchaseInvoiceText(
      'Paracetamol 500mg PCM-001 2028-06-30 100 25 18.5',
    );
    expect(lines).toEqual([
      {
        name: 'Paracetamol 500mg',
        batchNumber: 'PCM-001',
        expiryDate: '2028-06-30',
        quantity: 100,
        mrp: 25,
        saleRate: 18.5,
      },
    ]);
  });
});

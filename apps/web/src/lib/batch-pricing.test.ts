import { describe, expect, it } from 'vitest';
import { batchInvoiceLine, batchProfitLine } from './batch-pricing.js';

/** The real imported batch the user reported: 20 strips of 10 tablets, ₹13.09 per strip,
 *  invoice line ₹261.80, GST 5%. The stored per-tablet price is the rounded ₹1.31. */
const IMPORTED = {
  purchasePricePaise: 131,
  quantity: 200,
  originalAmountPaise: 26180,
  originalBaseQuantity: 200,
};

describe('batchInvoiceLine', () => {
  it('uses the exact stored purchase amount, not the rounded per-tablet price × quantity', () => {
    const line = batchInvoiceLine(IMPORTED, 5);
    expect(line.amountPaise).toBe(26180); // not 131 × 200 = 26200
    expect(line.taxablePaise).toBe(26180);
    // One GST figure (₹13.09) split into CGST + SGST, matching the invoice and Purchase Review.
    expect(line.cgstPaise + line.sgstPaise).toBe(1309);
    expect(line.totalPaise).toBe(27489); // ₹274.89, not ₹275.10
  });

  it('exposes one combined GST rate and amount equal to CGST + SGST', () => {
    const line = batchInvoiceLine(IMPORTED, 5);
    expect(line.gstPercent).toBe(5);
    expect(line.gstPaise).toBe(1309);
    expect(line.gstPaise).toBe(line.cgstPaise + line.sgstPaise);
    // 12% on ₹25.75 (no exact line): single GST figure ₹3.09
    expect(batchInvoiceLine({ purchasePricePaise: 2575, quantity: 1 }, 12).gstPaise).toBe(309);
  });

  it('falls back to the rounded estimate once stock has moved off the original line', () => {
    const line = batchInvoiceLine({ ...IMPORTED, quantity: 150 }, 5);
    expect(line.amountPaise).toBe(131 * 150);
  });

  it('falls back when there is no exact amount (older batch)', () => {
    const line = batchInvoiceLine({ purchasePricePaise: 131, quantity: 200 }, 5);
    expect(line.amountPaise).toBe(26200);
  });
});

describe('batchProfitLine', () => {
  it('prices whole strips exactly so Sales total and Profit reconcile', () => {
    // Strip ₹13.09, 10 per strip, 200 tablets = 20 strips -> ₹261.80, not 131 × 200 = ₹262.00.
    const p = batchProfitLine(
      { sellingPricePaise: 1309, unitsPerPack: 10, quantity: 200, mrpPaise: 8240 },
      26180,
      5,
    );
    expect(p.salesExGstPaise).toBe(26180);
    expect(p.profitPaise).toBe(0); // sold at cost, ex-GST
  });

  it('matches the first screenshot batch: ₹20.00 strip × 20 strips, ₹224.00 cost', () => {
    const p = batchProfitLine(
      { sellingPricePaise: 2000, unitsPerPack: 10, quantity: 200, mrpPaise: 5300 },
      22400,
      5,
    );
    expect(p.salesExGstPaise).toBe(40000);
    expect(p.profitPaise).toBe(17600); // ₹176.00
  });

  it('charges loose tablets at the rounded per-tablet price on top of whole strips', () => {
    const p = batchProfitLine(
      { sellingPricePaise: 1309, unitsPerPack: 10, quantity: 205, mrpPaise: 8240 },
      0,
      5,
    );
    expect(p.salesExGstPaise).toBe(1309 * 20 + 131 * 5);
  });

  it('treats a product without strip pricing as one unit per pack', () => {
    const p = batchProfitLine({ sellingPricePaise: 500, unitsPerPack: null, quantity: 7, mrpPaise: 0 }, 1000, 0);
    expect(p.salesExGstPaise).toBe(3500);
    expect(p.profitPaise).toBe(2500);
  });
});

import { catalogGstAmountPaise } from './batch-pricing.js';

describe('catalogGstAmountPaise', () => {
  it('pharmacy price is GST-exclusive: GST on top', () => {
    expect(catalogGstAmountPaise({ isPharmacy: true, pricePaise: 2575, gstRatePercent: 12 })).toBe(309);
    expect(catalogGstAmountPaise({ isPharmacy: true, pricePaise: 2000, gstRatePercent: 5 })).toBe(100);
  });

  it('retail price is GST-inclusive: the GST contained in the price', () => {
    expect(catalogGstAmountPaise({ isPharmacy: false, pricePaise: 12050, gstRatePercent: 5 })).toBe(574);
  });

  it('is null without a price or a rate, and zero at 0%', () => {
    expect(catalogGstAmountPaise({ isPharmacy: true, pricePaise: null, gstRatePercent: 5 })).toBeNull();
    expect(catalogGstAmountPaise({ isPharmacy: true, pricePaise: 1000, gstRatePercent: null })).toBeNull();
    expect(catalogGstAmountPaise({ isPharmacy: true, pricePaise: 1000, gstRatePercent: 0 })).toBe(0);
  });
});

import { batchPackMrp, batchPackPurchase } from './batch-pricing.js';

describe('pack-level figures (migration 065, pricing-engine.md R6)', () => {
  it('uses the exact stored strip MRP', () => {
    expect(batchPackMrp({ mrpPaise: 537, mrpPackPaise: 5365, unitsPerPack: 10 })).toEqual({ paise: 5365, exact: true });
  });

  it('rebuilds an older batch from the rounded per-tablet MRP and flags it as an estimate', () => {
    expect(batchPackMrp({ mrpPaise: 537, mrpPackPaise: null, unitsPerPack: 10 })).toEqual({ paise: 5370, exact: false });
  });

  it('treats a product without strips as exact (nothing was rounded)', () => {
    expect(batchPackMrp({ mrpPaise: 4500, mrpPackPaise: null, unitsPerPack: null })).toEqual({ paise: 4500, exact: true });
  });

  it('uses the exact strip purchase rate', () => {
    expect(batchPackPurchase({ purchasePricePaise: 131, purchasePricePackPaise: 1309, unitsPerPack: 10 })).toEqual({
      paise: 1309,
      exact: true,
    });
  });

  it('prices remaining stock from the exact strip purchase rate once the original line no longer applies', () => {
    const line = batchInvoiceLine(
      { purchasePricePaise: 131, quantity: 150, purchasePricePackPaise: 1309, unitsPerPack: 10, ...{ originalAmountPaise: 26180, originalBaseQuantity: 200 } },
      5,
    );
    expect(line.amountPaise).toBe(1309 * 15); // ₹196.35, not 131 × 150 = ₹196.50
    expect(line.exact).toBe(true);
  });
});

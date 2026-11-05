import { describe, expect, it } from 'vitest';
import {
  editSaleRate,
  gstOnTaxable,
  gstRateBp,
  lineExGstPaise,
  lineMrpCapPaise,
  lineProfit,
  priceInvoice,
  priceLine,
  purchaseLine,
  roundHalfUpDiv,
  splitGstAmount,
  unitFromPack,
} from './pricing.js';

// Golden examples G1–G10 from docs/domain/pricing-engine.md §6. Change the doc first, then these.

describe('R1 rounding primitives', () => {
  it('rounds half up in exact integers', () => {
    expect(roundHalfUpDiv(3095, 10)).toBe(310);
    expect(roundHalfUpDiv(3094, 10)).toBe(309);
    expect(roundHalfUpDiv(0, 7)).toBe(0);
  });

  it('turns rates into basis points once', () => {
    expect(gstRateBp(5)).toBe(500);
    expect(gstRateBp(2.5)).toBe(250);
    expect(gstRateBp(12)).toBe(1200);
    expect(() => gstRateBp(-1)).toThrow();
    expect(() => gstRateBp(Number.NaN)).toThrow();
  });

  it('gives the odd paisa to CGST so the halves always sum to GST', () => {
    expect(splitGstAmount(619, 'CGST_SGST')).toEqual({ cgstPaise: 310, sgstPaise: 309, igstPaise: 0 });
    expect(splitGstAmount(1309, 'IGST')).toEqual({ cgstPaise: 0, sgstPaise: 0, igstPaise: 1309 });
    for (let gst = 0; gst < 200; gst += 1) {
      const parts = splitGstAmount(gst, 'CGST_SGST');
      expect(parts.cgstPaise + parts.sgstPaise).toBe(gst);
    }
  });

  it('rejects fractional or negative paise', () => {
    expect(() => gstOnTaxable(10.5, 500)).toThrow();
    expect(() => gstOnTaxable(-1, 500)).toThrow();
    expect(() => unitFromPack(100, 0)).toThrow();
  });
});

describe('golden examples', () => {
  it('G1: ₹12.38/strip × 10 strips at 5% is ₹129.99 (GST once per line)', () => {
    const exGst = lineExGstPaise({ packExGstPaise: 1238, unitsPerPack: 10, baseQty: 100 });
    expect(exGst).toBe(12380);
    const line = priceLine({ basePaise: exGst, gstRatePercent: 5 });
    expect(line).toMatchObject({ taxablePaise: 12380, gstPaise: 619, cgstPaise: 310, sgstPaise: 309, totalPaise: 12999 });
  });

  it('G2: a ₹53.65 strip MRP stays exact at pack level', () => {
    expect(lineMrpCapPaise({ packMrpPaise: 5365, unitsPerPack: 10, baseQty: 10 })).toBe(5365);
    expect(unitFromPack(5365, 10)).toBe(537); // derived per-tablet figure, display only
  });

  it('G3: purchase ₹261.80 at 2.5% + 2.5% has GST ₹13.09, split 6.55 + 6.54', () => {
    expect(purchaseLine({ ratePaise: 1309, quantity: 20, cgstPercent: 2.5, sgstPercent: 2.5 })).toEqual({
      amountPaise: 26180,
      taxablePaise: 26180,
      gstPaise: 1309,
      cgstPaise: 655,
      sgstPaise: 654,
      igstPaise: 0,
      totalPaise: 27489,
    });
  });

  it('G4: a flat ₹20 discount comes off before GST — ₹201.60, not ₹204.00', () => {
    const line = priceLine({
      basePaise: lineExGstPaise({ packExGstPaise: 10000, unitsPerPack: 10, baseQty: 20 }),
      discountPaise: 2000,
      gstRatePercent: 12,
      mrpCapPaise: lineMrpCapPaise({ packMrpPaise: 13000, unitsPerPack: 10, baseQty: 20 }),
    });
    expect(line).toMatchObject({ taxablePaise: 18000, gstPaise: 2160, cgstPaise: 1080, sgstPaise: 1080, totalPaise: 20160 });
    expect(line.cappedAtMrp).toBe(false);
  });

  it('G5: MRP cap first, then the discount, then GST — ₹98.80', () => {
    const line = priceLine({ basePaise: 10000, discountPaise: 1000, gstRatePercent: 12, mrpCapPaise: 11000 });
    expect(line).toMatchObject({
      listTaxablePaise: 9821,
      taxablePaise: 8821,
      gstPaise: 1059,
      cgstPaise: 530,
      sgstPaise: 529,
      totalPaise: 9880,
      cappedAtMrp: true,
    });
  });

  it('G6: at the cap with no discount the line charges exactly MRP', () => {
    const line = priceLine({ basePaise: 10000, gstRatePercent: 12, mrpCapPaise: 11000 });
    expect(line).toMatchObject({ taxablePaise: 9821, gstPaise: 1179, cgstPaise: 590, sgstPaise: 589, totalPaise: 11000 });
  });

  it('G7: 2 strips + 3 loose tablets of ₹12.38 at 5% is ₹29.90', () => {
    const exGst = lineExGstPaise({ packExGstPaise: 1238, unitsPerPack: 10, baseQty: 23 });
    expect(exGst).toBe(2848);
    expect(priceLine({ basePaise: exGst, gstRatePercent: 5 })).toMatchObject({ gstPaise: 142, cgstPaise: 71, sgstPaise: 71, totalPaise: 2990 });
  });

  it('G8: interstate purchase ₹261.80 at IGST 5% is ₹274.89', () => {
    expect(purchaseLine({ ratePaise: 26180, quantity: 1, cgstPercent: 0, sgstPercent: 0, igstPercent: 5 })).toMatchObject({
      gstPaise: 1309,
      igstPaise: 1309,
      cgstPaise: 0,
      sgstPaise: 0,
      totalPaise: 27489,
    });
  });

  it('G9: a price below MRP is charged as it is, never raised to MRP', () => {
    const line = priceLine({ basePaise: 1400, gstRatePercent: 5, mrpCapPaise: 1500 });
    expect(line.totalPaise).toBe(1470);
    expect(line.cappedAtMrp).toBe(false);
  });
});

describe('editSaleRate', () => {
  it('keeps a typed strip price exact and derives the tablet', () => {
    expect(editSaleRate({ unit: 'STRIP', valuePaise: 1238, unitsPerPack: 10 })).toEqual({ packExGstPaise: 1238, unitExGstPaise: 124 });
  });

  it('builds the strip from a typed tablet price exactly', () => {
    expect(editSaleRate({ unit: 'TABLET', valuePaise: 231, unitsPerPack: 10 })).toEqual({ packExGstPaise: 2310, unitExGstPaise: 231 });
  });

  it('treats a product without strips as one unit', () => {
    expect(editSaleRate({ unit: 'STRIP', valuePaise: 999, unitsPerPack: null })).toEqual({ packExGstPaise: 999, unitExGstPaise: 999 });
  });
});

describe('priceLine', () => {
  it('never lets a discount make the taxable value negative', () => {
    expect(() => priceLine({ basePaise: 1000, discountPaise: 1001, gstRatePercent: 5 })).toThrow();
  });

  it('retail (GST-inclusive) takes the discount off the inclusive price and backs GST out', () => {
    const line = priceLine({ basePaise: 12050, discountPaise: 50, gstRatePercent: 5, taxMode: 'GST_INCLUSIVE' });
    expect(line.totalPaise).toBe(12000);
    expect(line.taxablePaise + line.gstPaise).toBe(12000);
    expect(line.cgstPaise + line.sgstPaise).toBe(line.gstPaise);
  });

  it('applies no cap without an MRP', () => {
    expect(priceLine({ basePaise: 10000, gstRatePercent: 12, mrpCapPaise: null }).totalPaise).toBe(11200);
  });
});

describe('priceInvoice', () => {
  it('prorates the bill discount so the shares sum exactly, and totals are the sum of lines', () => {
    const result = priceInvoice(
      [
        { basePaise: 10000, gstRatePercent: 5 },
        { basePaise: 3333, gstRatePercent: 12 },
        { basePaise: 6667, gstRatePercent: 5 },
      ],
      1001,
    );
    expect(result.totals.discountPaise).toBe(1001);
    expect(result.totals.totalPaise).toBe(result.lines.reduce((s, l) => s + l.totalPaise, 0));
    expect(result.totals.cgstPaise + result.totals.sgstPaise).toBe(result.totals.gstPaise);
  });

  it('rejects a bill discount larger than the bill', () => {
    expect(() => priceInvoice([{ basePaise: 100, gstRatePercent: 5 }], 101)).toThrow();
  });
});

describe('lineProfit', () => {
  it('compares ex-GST sales with the ex-GST purchase amount', () => {
    expect(lineProfit({ salesTaxablePaise: 12380, purchaseAmountPaise: 10000 })).toEqual({
      profitPaise: 2380,
      marginPercent: (2380 / 12380) * 100,
    });
    expect(lineProfit({ salesTaxablePaise: 0, purchaseAmountPaise: 0 }).marginPercent).toBeNull();
  });
});

describe('determinism', () => {
  it('returns identical output for identical input', () => {
    const input = { basePaise: 12380, discountPaise: 380, gstRatePercent: 5, mrpCapPaise: 13000 };
    expect(priceLine(input)).toEqual(priceLine({ ...input }));
  });
});

import { saleRateAboveMrp } from './pricing.js';

describe('saleRateAboveMrp (R4a)', () => {
  it('rejects a strip sale rate above the strip MRP, allows equal or below, ignores a missing MRP', () => {
    expect(saleRateAboveMrp(6300, 6280)).toBe(true);
    expect(saleRateAboveMrp(6280, 6280)).toBe(false);
    expect(saleRateAboveMrp(1238, 6280)).toBe(false);
    expect(saleRateAboveMrp(6300, 0)).toBe(false);
    expect(saleRateAboveMrp(6300, null)).toBe(false);
  });
});

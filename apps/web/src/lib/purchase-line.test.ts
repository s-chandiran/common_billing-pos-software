import { describe, expect, it } from 'vitest';
import {
  deriveStripPricing,
  gstFactor,
  lineProfitPaise,
  lineSalesExGstPaise,
  lineSalesPaise,
  recalcLineAmounts,
  rowFieldIssues,
} from './purchase-line.js';

const stripRow = {
  purchaseUnit: 'STRIP',
  baseUnit: 'TABLET',
  packSize: 10,
  quantity: 30,
  saleRatePaise: 590,
  unitSellingPricePaise: 59,
  // The whole-strip price lineSalesPaise()/lineProfitPaise() actually use (see purchase-line.ts) —
  // kept equal to unitSellingPricePaise x packSize here so this fixture has no rounding loss.
  sellingPricePaise: 590,
  purchaseCostPaise: 590,
  cgstPercent: 2.5,
  sgstPercent: 2.5,
  amountPaise: 17700, // 30 x 590, ex-GST — see recalcLineAmounts tests below
  totalPaise: 18585, // amountPaise + GST — still used by the recalcLineAmounts tests
};

describe('recalcLineAmounts', () => {
  it('30 strips x 5.90 + 2.5%+2.5% GST: amount 177.00; each tax line rounds half-up on its own (442.5 -> 443), so 185.86 vs the invoice\'s 185.85', () => {
    expect(recalcLineAmounts(stripRow)).toEqual({
      amountPaise: 17700,
      taxablePaise: 17700,
      cgstPaise: 443,
      sgstPaise: 443,
      totalPaise: 18586,
    });
  });

  it('follows a quantity edit (30 -> 40): 236.00 + 5.90 + 5.90 = 247.80, from inputs not old totals', () => {
    const next = recalcLineAmounts({ ...stripRow, quantity: 40 });
    expect(next?.amountPaise).toBe(23600);
    expect(next?.totalPaise).toBe(23600 + 590 + 590);
  });

  it('GST % change moves tax and total only, not the amount', () => {
    const before = recalcLineAmounts(stripRow)!;
    const after = recalcLineAmounts({ ...stripRow, cgstPercent: 6, sgstPercent: 6 })!;
    expect(after.amountPaise).toBe(before.amountPaise);
    expect(after.totalPaise).toBeGreaterThan(before.totalPaise);
    const taxChanged = { ...stripRow, cgstPercent: 6, sgstPercent: 6 };
    expect(lineSalesPaise(taxChanged)).toBe(lineSalesPaise(stripRow));
  });

  it('does not depend on the pack size (cost is per strip)', () => {
    const twelveTablets = { ...stripRow, packSize: 12 };
    expect(recalcLineAmounts(twelveTablets)).toEqual(recalcLineAmounts(stripRow));
  });

  it('adds GST once on a flat cost for non-strip rows', () => {
    const row = { quantity: 2, purchaseCostPaise: 10000, cgstPercent: 9, sgstPercent: 9 };
    expect(recalcLineAmounts(row)?.totalPaise).toBe(20000 + 1800 + 1800);
  });

  it('returns null until a purchase cost is entered', () => {
    expect(recalcLineAmounts({ ...stripRow, purchaseCostPaise: null })).toBeNull();
  });
});

describe('rowFieldIssues', () => {
  const today = new Date(2026, 9, 15);
  const okRow = {
    batchNo: '169AM13',
    expDate: '2028-05-30',
    purchaseUnit: 'STRIP',
    baseUnit: 'TABLET',
    packSize: 10,
    // Deliberately different from saleRatePaise below (590/strip = 59/tablet) so this fixture
    // stays a "no issues" row once the cost == sale-rate mix-up check exists — see the dedicated
    // tests for that check further down.
    purchaseCostPaise: 450,
    saleRatePaise: 590,
    mrpPaise: 700,
  };

  it('a clean row has no issues', () => {
    expect(rowFieldIssues(okRow, 'STRIP', today)).toEqual({});
  });

  it('empty or UNKNOWN batch is a blocking error', () => {
    expect(rowFieldIssues({ ...okRow, batchNo: '  ' }, 'STRIP', today).batchNo?.level).toBe('error');
    expect(rowFieldIssues({ ...okRow, batchNo: 'unknown' }, 'STRIP', today).batchNo?.level).toBe('error');
  });

  it('missing expiry blocks, a past expiry only warns', () => {
    expect(rowFieldIssues({ ...okRow, expDate: '' }, 'STRIP', today).expDate).toEqual({
      level: 'error',
      message: 'Enter expiry date',
    });
    expect(rowFieldIssues({ ...okRow, expDate: '2026-10-14' }, 'STRIP', today).expDate?.level).toBe('warn');
    expect(rowFieldIssues({ ...okRow, expDate: '2026-10-15' }, 'STRIP', today).expDate).toBeUndefined();
  });

  it('missing tablets per strip blocks only on a strip row', () => {
    expect(rowFieldIssues({ ...okRow, packSize: null }, 'STRIP', today).packSize?.level).toBe('error');
    expect(
      rowFieldIssues({ ...okRow, purchaseUnit: 'BOTTLE', baseUnit: 'ML', packSize: null }, 'STRIP', today).packSize,
    ).toBeUndefined();
  });

  it('purchase cost: null blocks, zero only warns', () => {
    expect(rowFieldIssues({ ...okRow, purchaseCostPaise: null }, 'STRIP', today).purchaseCost?.level).toBe('error');
    expect(rowFieldIssues({ ...okRow, purchaseCostPaise: 0 }, 'STRIP', today).purchaseCost?.level).toBe('warn');
  });

  it('sale rate above MRP warns, comparing the whole-strip price in either unit', () => {
    expect(rowFieldIssues({ ...okRow, saleRatePaise: 800 }, 'STRIP', today).saleRate?.level).toBe('warn');
    // 0.59 per tablet x 10 = 5.90 strip, under the 7.00 MRP
    expect(rowFieldIssues({ ...okRow, saleRatePaise: 59 }, 'TABLET', today).saleRate).toBeUndefined();
    // 0.80 per tablet x 10 = 8.00 strip, over the 7.00 MRP
    expect(rowFieldIssues({ ...okRow, saleRatePaise: 80 }, 'TABLET', today).saleRate?.level).toBe('warn');
  });

  it('no MRP on the row means no MRP warning', () => {
    expect(rowFieldIssues({ ...okRow, mrpPaise: 0, saleRatePaise: 99999 }, 'STRIP', today).saleRate).toBeUndefined();
  });

  it('purchase cost equal to the sale rate warns, after normalizing both to per-tablet', () => {
    // 590/strip purchase cost = 59/tablet; a sale rate of 590 quoted per strip also resolves to
    // 59/tablet, so the two match once normalized — likely the reviewer typed the sale rate into
    // the cost field, or vice versa.
    expect(rowFieldIssues({ ...okRow, purchaseCostPaise: 590, saleRatePaise: 590 }, 'STRIP', today).purchaseCost).toEqual({
      level: 'warn',
      message: "Matches the sale rate — check this wasn't a mix-up",
    });
  });

  it('does not warn when the same raw numbers are quoted in different units', () => {
    // Same 590/590 pair as above, but the sale rate is quoted per TABLET this time (590/tablet),
    // not per strip (59/tablet) — a direct, unit-naive comparison would wrongly match; the
    // per-tablet-normalized comparison must not.
    expect(
      rowFieldIssues({ ...okRow, purchaseCostPaise: 590, saleRatePaise: 590 }, 'TABLET', today).purchaseCost,
    ).toBeUndefined();
  });

  it('warns on a non-strip row when the purchase cost equals the sale rate directly', () => {
    const nonStrip = {
      ...okRow,
      purchaseUnit: 'BOTTLE',
      baseUnit: 'ML',
      packSize: null,
      purchaseCostPaise: 300,
      saleRatePaise: 300,
    };
    expect(rowFieldIssues(nonStrip, 'STRIP', today).purchaseCost?.level).toBe('warn');
  });

  it('a zero purchase cost keeps its own warning instead of the mix-up warning', () => {
    expect(rowFieldIssues({ ...okRow, purchaseCostPaise: 0, saleRatePaise: 0 }, 'STRIP', today).purchaseCost).toEqual({
      level: 'warn',
      message: 'Purchase rate is 0',
    });
  });
});

describe('strip / tablet sales total', () => {
  it('whole-strip price x quantity', () => {
    expect(lineSalesPaise(stripRow)).toBe(17700);
    expect(lineSalesPaise({ ...stripRow, quantity: 40 })).toBe(23600);
  });

  it('follows tablets per strip (10 -> 12) through the derived whole-strip price', () => {
    const derived = deriveStripPricing({ saleRatePaise: 590, packSize: 12, mrpPaise: 10000 }, 'STRIP');
    expect(derived.unitSellingPricePaise).toBe(49);
    const row = { ...stripRow, packSize: 12, sellingPricePaise: derived.sellingPricePaise };
    expect(lineSalesPaise(row)).toBe(49 * 30 * 12);
  });

  it('non-strip rows use sale rate x quantity', () => {
    expect(lineSalesPaise({ ...stripRow, purchaseUnit: 'BOTTLE', baseUnit: 'ML' })).toBe(590 * 30);
  });

  it('caps the whole-strip price at MRP', () => {
    const derived = deriveStripPricing({ saleRatePaise: 5000, packSize: 10, mrpPaise: 3000 }, 'TABLET');
    expect(derived.sellingPricePaise).toBe(3000);
  });

  it('profit nets GST off the sale side before comparing to the ex-GST purchase amount', () => {
    // Sale Rate / sellingPricePaise are GST-inclusive shelf prices (MRP must legally include
    // every tax); Purchase Cost / amountPaise are ex-GST. Equal raw numbers on both sides (as in
    // stripRow: 590/strip cost and 590/strip rate) are therefore NOT a break-even — the rate still
    // has GST embedded in it, so its real ex-GST value (590 / 1.05 ≈ 561.90, rounded to 562) is
    // actually below the 590 ex-GST cost: a genuine small loss, not ₹0.
    expect(lineSalesExGstPaise(stripRow)).toBe(Math.round((stripRow.sellingPricePaise * 30) / gstFactor(stripRow)));
    expect(lineProfitPaise(stripRow)).toBe(
      Math.round((stripRow.sellingPricePaise * 30) / gstFactor(stripRow)) - stripRow.amountPaise,
    );
    expect(lineProfitPaise(stripRow)).toBeLessThan(0);
  });

  it('a true break-even row is Sale Rate = Purchase Cost x gstFactor, not Sale Rate == Purchase Cost', () => {
    // Clean numbers chosen so 200 x 1.05 = 210 exactly (no rounding) — ₹2.00/tablet cost (inc.
    // packSize 10, so ₹20.00/strip) sold at a GST-inclusive ₹21.00/strip is genuinely break-even.
    const breakEven = {
      purchaseUnit: 'STRIP',
      baseUnit: 'TABLET',
      packSize: 10,
      quantity: 10,
      saleRatePaise: 2100,
      sellingPricePaise: 2100,
      purchaseCostPaise: 2000,
      cgstPercent: 2.5,
      sgstPercent: 2.5,
      amountPaise: 20000, // 10 x 2000, ex-GST
    };
    expect(lineProfitPaise(breakEven)).toBe(0);
  });

  it('a genuine markup over cost (even after netting out GST) shows a positive profit', () => {
    // 1000/tablet x 10 tablets/strip = 10000/strip, GST-inclusive, well above the 590/strip cost
    // even once GST is netted out of the sale side.
    const marked = { ...stripRow, saleRatePaise: 10000, sellingPricePaise: 10000 };
    expect(lineProfitPaise(marked)).toBe(Math.round((10000 * 30) / gstFactor(marked)) - marked.amountPaise);
    expect(lineProfitPaise(marked)).toBeGreaterThan(0);
  });

  it('reproduces the real invoice row: identical typed Purchase Cost and Sale Rate is a loss once GST is netted out', () => {
    // From a real purchase invoice: 10 strips, Purchase Cost and Sale Rate both ₹12.38/strip,
    // 2.5%+2.5% GST. Purchase total (incl. GST) = 129.99; the ex-GST Sale Rate equivalent is
    // 12.38 / 1.05 ≈ 11.79, below the 12.38 ex-GST cost — a real, if small, loss.
    const invoiceRow = {
      purchaseUnit: 'STRIP',
      baseUnit: 'TABLET',
      packSize: 10,
      quantity: 10,
      saleRatePaise: 1238,
      sellingPricePaise: 1238,
      purchaseCostPaise: 1238,
      cgstPercent: 2.5,
      sgstPercent: 2.5,
      amountPaise: 12380,
    };
    expect(lineProfitPaise(invoiceRow)).toBeLessThan(0);
    expect(lineProfitPaise(invoiceRow)).toBe(Math.round((1238 * 10) / gstFactor(invoiceRow)) - 12380);
  });

  it('a per-strip Sale Rate that does not divide evenly by Tablets/strip no longer loses rounding to a per-tablet round-trip', () => {
    // 39.33/strip x 3 strips = 117.99 — the direct, exact total. The previous implementation
    // derived a per-tablet price first (round(3933/10) = 393), then multiplied back
    // (393 x 3 x 10 = 11790), losing 9 paise to rounding versus the correct 11799.
    const row = { ...stripRow, quantity: 3, saleRatePaise: 3933, sellingPricePaise: 3933 };
    expect(lineSalesPaise(row)).toBe(3 * 3933);
    expect(lineSalesPaise(row)).not.toBe(393 * 3 * 10);
  });
});

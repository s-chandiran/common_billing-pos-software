import { describe, expect, it } from 'vitest';
import {
  deriveStripPricing,
  lineProfitPaise,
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
  purchaseCostPaise: 590,
  cgstPercent: 2.5,
  sgstPercent: 2.5,
  totalPaise: 18585,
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
    purchaseCostPaise: 590,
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
});

describe('strip / tablet sales total', () => {
  it('tablet price x strips x tablets per strip', () => {
    expect(lineSalesPaise(stripRow)).toBe(17700);
    expect(lineSalesPaise({ ...stripRow, quantity: 40 })).toBe(23600);
  });

  it('follows tablets per strip (10 -> 12) through the derived tablet price', () => {
    const derived = deriveStripPricing({ saleRatePaise: 590, packSize: 12, mrpPaise: 10000 }, 'STRIP');
    expect(derived.unitSellingPricePaise).toBe(49);
    const row = { ...stripRow, packSize: 12, unitSellingPricePaise: derived.unitSellingPricePaise };
    expect(lineSalesPaise(row)).toBe(49 * 30 * 12);
  });

  it('non-strip rows use sale rate x quantity', () => {
    expect(lineSalesPaise({ ...stripRow, purchaseUnit: 'BOTTLE', baseUnit: 'ML' })).toBe(590 * 30);
  });

  it('caps the whole-strip price at MRP', () => {
    const derived = deriveStripPricing({ saleRatePaise: 5000, packSize: 10, mrpPaise: 3000 }, 'TABLET');
    expect(derived.sellingPricePaise).toBe(3000);
  });

  it('profit is sales minus purchase total', () => {
    expect(lineProfitPaise(stripRow)).toBe(17700 - 18585);
  });
});

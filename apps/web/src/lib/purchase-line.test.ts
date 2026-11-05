import { describe, expect, it } from 'vitest';
import {
  deriveStripPricing,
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
  // Above every charged figure in this file, so the MRP cap stays off unless a test lowers it.
  mrpPaise: 100000,
  cgstPercent: 2.5,
  sgstPercent: 2.5,
  amountPaise: 17700, // 30 x 590, ex-GST — see recalcLineAmounts tests below
  totalPaise: 18585, // amountPaise + GST — still used by the recalcLineAmounts tests
};

describe('recalcLineAmounts', () => {
  it('30 strips x 5.90 + 2.5%+2.5% GST: GST 8.85 once, split 4.43 + 4.42 — 185.85, the invoice figure', () => {
    expect(recalcLineAmounts(stripRow)).toEqual({
      amountPaise: 17700,
      taxablePaise: 17700,
      cgstPaise: 443,
      sgstPaise: 442,
      igstPaise: 0,
      totalPaise: 18585,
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
    // Sale preview adds this same GST on top of the ex-GST rate, so a rate change moves it too.
    const taxChanged = { ...stripRow, cgstPercent: 6, sgstPercent: 6 };
    expect(lineSalesPaise(taxChanged)).toBeGreaterThan(lineSalesPaise(stripRow)!);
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
    cgstPercent: 2.5,
    sgstPercent: 2.5,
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

  it('sale rate above MRP is an error (R4a), comparing the whole-strip price in either unit', () => {
    expect(rowFieldIssues({ ...okRow, saleRatePaise: 800 }, 'STRIP', today).saleRate?.level).toBe('error');
    // 0.59 per tablet x 10 = 5.90 strip, under the 7.00 MRP
    expect(rowFieldIssues({ ...okRow, saleRatePaise: 59 }, 'TABLET', today).saleRate).toBeUndefined();
    // 0.80 per tablet x 10 = 8.00 strip, over the 7.00 MRP
    expect(rowFieldIssues({ ...okRow, saleRatePaise: 80 }, 'TABLET', today).saleRate?.level).toBe('error');
  });

  it('only warns when the rate is under MRP but GST takes it over (charged at MRP, R4)', () => {
    // 6.90 strip is under the 7.00 MRP; with GST it exceeds it, so the till caps at 7.00.
    expect(rowFieldIssues({ ...okRow, saleRatePaise: 690 }, 'STRIP', today).saleRate?.level).toBe('warn');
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
  it('GST is computed once on the exact line total, not rounded per strip then multiplied', () => {
    // 590 x 30 = 17700 ex-GST, + 5% = 18585 exactly (17700 x 0.05 = 885 exactly — no rounding
    // needed at all here). The old per-strip formula (round(590 x 1.05) = 620/strip x 30 =
    // 18600) overcharged by 15 paise for exactly this reason.
    expect(lineSalesPaise(stripRow)).toBe(18585);
    expect(lineSalesPaise({ ...stripRow, quantity: 40 })).toBe(24780);
    expect(lineSalesExGstPaise(stripRow)).toBe(17700);
  });

  it('follows tablets per strip (10 -> 12) through the derived whole-strip price', () => {
    const derived = deriveStripPricing({ saleRatePaise: 590, packSize: 12 }, 'STRIP');
    expect(derived.unitSellingPricePaise).toBe(49);
    const row = { ...stripRow, packSize: 12, sellingPricePaise: derived.sellingPricePaise };
    // A per-strip rate IS the strip price: it stays exactly 590 (the derived per-tablet 49 is
    // display-only), never 49 x 12 = 588. 30 strips = 17700 ex-GST, + 5% once = 18585.
    expect(derived.sellingPricePaise).toBe(590);
    expect(lineSalesExGstPaise(row)).toBe(590 * 30);
    expect(lineSalesPaise(row)).toBe(18585);
  });

  it('matches the real invoice: ₹12.38/strip x 10 strips at 5% GST is exactly ₹129.99', () => {
    // Regression: the strip price used to round-trip through a per-tablet figure
    // (round(1238/10)=124, x10 = 1240), so the screen showed 130.20 instead of the invoice's 129.99.
    const derived = deriveStripPricing({ saleRatePaise: 1238, packSize: 10 }, 'STRIP');
    expect(derived.sellingPricePaise).toBe(1238);
    const row = {
      ...stripRow,
      quantity: 10,
      saleRatePaise: 1238,
      sellingPricePaise: derived.sellingPricePaise,
      mrpPaise: 6280,
    };
    expect(lineSalesPaise(row)).toBe(12999);
  });

  it('non-strip rows add GST once to the sale rate x quantity total', () => {
    expect(lineSalesPaise({ ...stripRow, purchaseUnit: 'BOTTLE', baseUnit: 'ML' })).toBe(18585);
    expect(lineSalesExGstPaise({ ...stripRow, purchaseUnit: 'BOTTLE', baseUnit: 'ML' })).toBe(590 * 30);
  });

  it('stores the ex-GST strip price uncapped; the MRP cap applies only to the charged total', () => {
    const derived = deriveStripPricing({ saleRatePaise: 5000, packSize: 10 }, 'TABLET');
    expect(derived.sellingPricePaise).toBe(50000);
    expect(
      lineSalesPaise({
        purchaseUnit: 'STRIP',
        baseUnit: 'TABLET',
        packSize: 10,
        quantity: 2,
        saleRatePaise: 5000,
        sellingPricePaise: derived.sellingPricePaise,
        mrpPaise: 3000,
        cgstPercent: 2.5,
        sgstPercent: 2.5,
      }),
    ).toBe(3000 * 2);
  });

  it('profit compares ex-GST sale to ex-GST purchase, so equal rates are break-even', () => {
    expect(lineSalesExGstPaise(stripRow)).toBe(stripRow.sellingPricePaise * stripRow.quantity);
    expect(lineProfitPaise(stripRow)).toBe(0);
  });

  it('a higher ex-GST sale rate than purchase cost is profit, before GST is added', () => {
    const markedUp = {
      purchaseUnit: 'STRIP',
      baseUnit: 'TABLET',
      packSize: 10,
      quantity: 10,
      saleRatePaise: 2100,
      sellingPricePaise: 2100,
      purchaseCostPaise: 2000,
      mrpPaise: 100000,
      cgstPercent: 2.5,
      sgstPercent: 2.5,
      amountPaise: 20000,
    };
    expect(lineProfitPaise(markedUp)).toBe(1000);
  });

  it('a genuine markup over cost shows a positive profit', () => {
    const marked = { ...stripRow, saleRatePaise: 10000, sellingPricePaise: 10000 };
    expect(lineProfitPaise(marked)).toBe(10000 * 30 - marked.amountPaise);
    expect(lineProfitPaise(marked)).toBeGreaterThan(0);
  });

  it('identical ex-GST Purchase Cost and Sale Rate is break-even, not a loss', () => {
    const invoiceRow = {
      purchaseUnit: 'STRIP',
      baseUnit: 'TABLET',
      packSize: 10,
      quantity: 10,
      saleRatePaise: 1238,
      sellingPricePaise: 1238,
      purchaseCostPaise: 1238,
      mrpPaise: 100000,
      cgstPercent: 2.5,
      sgstPercent: 2.5,
      amountPaise: 12380,
    };
    expect(lineProfitPaise(invoiceRow)).toBe(0);
  });

  it('a per-strip Sale Rate that does not divide evenly by Tablets/strip keeps the ex-GST total', () => {
    // 39.33/strip x 3 strips = 117.99 ex-GST. Deriving a per-tablet price first
    // (round(3933/10) = 393) and multiplying back (393 x 3 x 10 = 11790) loses 9 paise.
    const row = { ...stripRow, quantity: 3, saleRatePaise: 3933, sellingPricePaise: 3933 };
    expect(lineSalesExGstPaise(row)).toBe(3 * 3933);
    expect(lineSalesExGstPaise(row)).not.toBe(393 * 3 * 10);
  });
});

import { batchExpiryConflicts } from './purchase-line.js';

describe('batchExpiryConflicts (batch-integrity.md §2.1)', () => {
  const row = (over: Record<string, unknown>) => ({
    id: 'r1',
    sNo: 1,
    productId: 'p1',
    productName: 'Paracetamol',
    matchStatus: 'MATCHED' as const,
    batchNo: 'B001',
    expDate: '2027-12-31',
    ...over,
  });
  const stock = { p1: [{ batchNumber: 'B001', expiryDate: '2027-12-31' }] };

  it('same product + batch + expiry in stock is fine (stock is added)', () => {
    expect(batchExpiryConflicts([row({})], stock).size).toBe(0);
  });

  it('same product + batch in stock with a different expiry is a conflict', () => {
    const conflicts = batchExpiryConflicts([row({ expDate: '2028-06-30' })], stock);
    expect(conflicts.get('r1')).toMatch(/already in stock with expiry 2027-12-31/);
  });

  it('compares batch numbers trimmed and case-insensitively', () => {
    expect(batchExpiryConflicts([row({ batchNo: ' b001 ', expDate: '2028-06-30' })], stock).size).toBe(1);
  });

  it('a new batch number, or the same batch on another product, is fine', () => {
    expect(batchExpiryConflicts([row({ batchNo: 'B002', expDate: '2028-06-30' })], stock).size).toBe(0);
    expect(batchExpiryConflicts([row({ productId: 'p2', expDate: '2028-06-30' })], stock).size).toBe(0);
  });

  it('flags two rows of one invoice that give one batch two expiries', () => {
    const conflicts = batchExpiryConflicts(
      [
        row({ id: 'a', sNo: 1, matchStatus: 'NEW', productId: null, batchNo: 'X1', expDate: '2027-12-31' }),
        row({ id: 'b', sNo: 2, matchStatus: 'NEW', productId: null, batchNo: 'X1', expDate: '2028-06-30' }),
      ],
      {},
    );
    expect([...conflicts.keys()].sort()).toEqual(['a', 'b']);
  });

  it('ignores skipped and unmatched rows', () => {
    expect(batchExpiryConflicts([row({ matchStatus: 'SKIPPED', expDate: '2028-06-30' })], stock).size).toBe(0);
  });
});

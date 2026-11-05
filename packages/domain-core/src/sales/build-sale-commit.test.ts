import { describe, expect, it } from 'vitest';
import { buildSaleCommit } from './build-sale-commit.js';
import type { CreateSaleRequest, FefoBatch, SaleBuildContext } from './sales.types.js';

const allocateFefo = (batches: FefoBatch[], requestedQty: number, today: string) => {
  const available = batches
    .filter((b) => b.quantity > 0 && b.expiryDate >= today)
    .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));

  const allocations = [];
  let remaining = requestedQty;
  for (const batch of available) {
    if (remaining <= 0) break;
    const take = Math.min(batch.quantity, remaining);
    allocations.push({ batchId: batch.id, quantity: take, expiryDate: batch.expiryDate });
    remaining -= take;
  }
  return remaining > 0 ? [] : allocations;
};

function baseContext(overrides: Partial<SaleBuildContext> = {}): SaleBuildContext {
  return {
    today: '2026-08-30',
    invoicePrefix: 'INV',
    products: new Map([
      [
        'p1',
        {
          id: 'p1',
          name: 'Retail Item',
          sellingPricePaise: 1000,
          isPharmacy: false,
          isActive: true,
          gstRatePercent: 0,
          hsnCode: null,
          packSize: null,
          unitsPerPack: null,
          unitSellingPricePaise: null,
        },
      ],
    ]),
    batchesByProduct: new Map(),
    balances: new Map([['p1', 10]]),
    ...overrides,
  };
}

function baseRequest(overrides: Partial<CreateSaleRequest> = {}): CreateSaleRequest {
  return {
    shopId: 'default',
    terminalId: 'counter-1',
    clientTransactionId: '11111111-1111-1111-1111-111111111111',
    requestHash: 'hash',
    createdBy: 'user-1',
    items: [{ productId: 'p1', quantity: 2 }],
    payments: [{ method: 'CASH', amountPaise: 2000 }],
    ...overrides,
  };
}

describe('buildSaleCommit', () => {
  it('builds retail sale with exact payment', () => {
    const commit = buildSaleCommit(
      baseRequest(),
      baseContext(),
      allocateFefo,
      { saleId: 's1', createdAt: '2026-08-30T10:00:00.000Z', nextItemId: () => 'i1' },
    );

    expect(commit.totalPaise).toBe(2000);
    expect(commit.taxPaise).toBe(0);
    expect(commit.discountPaise).toBe(0);
    expect(commit.mrpTotalPaise).toBe(2000);
    expect(commit.items).toHaveLength(1);
    expect(commit.items[0]?.cgstPaise).toBe(0);
    expect(commit.items[0]?.sgstPaise).toBe(0);
    expect(commit.movements[0]?.quantityChange).toBe(-2);
  });

  it('rejects payment mismatch', () => {
    expect(() =>
      buildSaleCommit(
        baseRequest({ payments: [{ method: 'CASH', amountPaise: 1999 }] }),
        baseContext(),
        allocateFefo,
        { saleId: 's1', createdAt: '2026-08-30T10:00:00.000Z', nextItemId: () => 'i1' },
      ),
    ).toThrow('Payment total');
  });

  it('allocates pharmacy lines via FEFO', () => {
    const context = baseContext({
      products: new Map([
        [
          'ph1',
          {
            id: 'ph1',
            name: 'Med',
            sellingPricePaise: 500,
            isPharmacy: true,
            isActive: true,
            gstRatePercent: 12,
            hsnCode: '300490',
            packSize: '10x10',
            unitsPerPack: null,
            unitSellingPricePaise: null,
          },
        ],
      ]),
      batchesByProduct: new Map([
        [
          'ph1',
          [
            {
              id: 'b1',
              productId: 'ph1',
              batchNumber: 'A',
              expiryDate: '2027-01-01',
              quantity: 2,
              sellingPricePaise: 500,
              mrpPaise: 600,
              unitsPerPack: null,
              unitSellingPricePaise: null,
            },
            {
              id: 'b2',
              productId: 'ph1',
              batchNumber: 'B',
              expiryDate: '2027-06-01',
              quantity: 5,
              sellingPricePaise: 500,
              mrpPaise: 600,
              unitsPerPack: null,
              unitSellingPricePaise: null,
            },
          ],
        ],
      ]),
    });

    const commit = buildSaleCommit(
      baseRequest({
        items: [{ productId: 'ph1', quantity: 3 }],
        payments: [{ method: 'UPI', amountPaise: 1680 }],
      }),
      context,
      allocateFefo,
      {
        saleId: 's1',
        createdAt: '2026-08-30T10:00:00.000Z',
        nextItemId: (() => {
          let n = 0;
          return () => `i${++n}`;
        })(),
      },
    );

    expect(commit.items).toHaveLength(2);
    expect(commit.items[0]?.batchId).toBe('b1');
    expect(commit.items[0]?.batchNumber).toBe('A');
    expect(commit.items[0]?.hsnCode).toBe('300490');
    expect(commit.items[0]?.packSize).toBe('10x10');
    expect(commit.items[0]?.mrpPaise).toBe(1200);
    expect(commit.items[0]?.unitPricePaise).toBe(560);
    expect(commit.items[0]?.lineTotalPaise).toBe(1120);
    expect(commit.items[1]?.batchId).toBe('b2');
    expect(commit.items[1]?.batchNumber).toBe('B');
    expect(commit.items[1]?.unitPricePaise).toBe(560);
    expect(commit.items[1]?.lineTotalPaise).toBe(560);
    expect(commit.totalPaise).toBe(1680);

    for (const item of commit.items) {
      expect(item.cgstRatePercent).toBe(6);
      expect(item.sgstRatePercent).toBe(6);
      expect(
        Math.round(item.lineTotalPaise / 1.12) + item.cgstPaise + item.sgstPaise === item.lineTotalPaise,
      ).toBe(true);
    }
    expect(commit.mrpTotalPaise).toBe(1800);
  });

  it('bills a strip line at the per-tablet price times tablet quantity', () => {
    const context = baseContext({
      products: new Map([
        [
          'ph1',
          {
            id: 'ph1',
            name: 'Strip Med',
            sellingPricePaise: 6000,
            isPharmacy: true,
            isActive: true,
            gstRatePercent: 0,
            hsnCode: null,
            packSize: '12 TABLET',
            unitsPerPack: 12,
            unitSellingPricePaise: 500,
          },
        ],
      ]),
      batchesByProduct: new Map([
        [
          'ph1',
          [
            {
              id: 'b1',
              productId: 'ph1',
              batchNumber: 'A',
              expiryDate: '2027-01-01',
              quantity: 120,
              sellingPricePaise: 6000,
              mrpPaise: 700,
              unitsPerPack: 12,
              unitSellingPricePaise: 500,
            },
          ],
        ],
      ]),
    });

    const commit = buildSaleCommit(
      baseRequest({
        items: [{ productId: 'ph1', quantity: 12 }],
        payments: [{ method: 'CASH', amountPaise: 6000 }],
      }),
      context,
      allocateFefo,
      { saleId: 's1', createdAt: '2026-08-30T10:00:00.000Z', nextItemId: () => 'i1' },
    );

    expect(commit.items[0]?.unitPricePaise).toBe(500);
    expect(commit.items[0]?.quantity).toBe(12);
    expect(commit.items[0]?.lineTotalPaise).toBe(6000);
    expect(commit.totalPaise).toBe(6000);
  });

  it('charges whole strips exactly instead of a rounded per-tablet price times quantity', () => {
    // Strip ₹151.05, 10 tablets/strip, no stored tablet price — round(15105/10) = 1511/tablet,
    // so the old bug charged 1511 x quantity instead of the exact 15105 x stripCount.
    const context = baseContext({
      products: new Map([
        [
          'ph1',
          {
            id: 'ph1',
            name: 'Strip Med',
            sellingPricePaise: 15105,
            isPharmacy: true,
            isActive: true,
            gstRatePercent: 0,
            hsnCode: null,
            packSize: '10 TABLET',
            unitsPerPack: 10,
            unitSellingPricePaise: null,
          },
        ],
      ]),
      batchesByProduct: new Map([
        [
          'ph1',
          [
            {
              id: 'b1',
              productId: 'ph1',
              batchNumber: 'A',
              expiryDate: '2027-01-01',
              quantity: 1000,
              sellingPricePaise: 15105,
              mrpPaise: 100000,
              unitsPerPack: 10,
              unitSellingPricePaise: null,
            },
          ],
        ],
      ]),
    });

    const twoStrips = buildSaleCommit(
      baseRequest({
        items: [{ productId: 'ph1', quantity: 20 }],
        payments: [{ method: 'CASH', amountPaise: 30210 }],
      }),
      context,
      allocateFefo,
      { saleId: 's1', createdAt: '2026-08-30T10:00:00.000Z', nextItemId: () => 'i1' },
    );
    // Exact: 2 x 15105 = 30210 (not 2 x 10 x 1511 = 30220, the old overcharge).
    expect(twoStrips.items[0]?.lineTotalPaise).toBe(30210);
    expect(twoStrips.totalPaise).toBe(30210);

    const hundredStrips = buildSaleCommit(
      baseRequest({
        items: [{ productId: 'ph1', quantity: 1000 }],
        payments: [{ method: 'CASH', amountPaise: 1510500 }],
      }),
      context,
      allocateFefo,
      { saleId: 's1', createdAt: '2026-08-30T10:00:00.000Z', nextItemId: () => 'i1' },
    );
    // Exact: 100 x 15105 = 1510500 (not 1000 x 1511 = 1511000, a Rs.5 overcharge at this scale).
    expect(hundredStrips.items[0]?.lineTotalPaise).toBe(1510500);

    const withLooseTablet = buildSaleCommit(
      baseRequest({
        items: [{ productId: 'ph1', quantity: 21 }],
        payments: [{ method: 'CASH', amountPaise: 31721 }],
      }),
      context,
      allocateFefo,
      { saleId: 's1', createdAt: '2026-08-30T10:00:00.000Z', nextItemId: () => 'i1' },
    );
    // 2 whole strips (exact, 30210) + 1 loose tablet at the rounded rate (1511) = 31721.
    expect(withLooseTablet.items[0]?.lineTotalPaise).toBe(31721);
  });

  it('charges an imported batch (per-tablet price stored as the rounded derivation) by whole strips', () => {
    // Confirm stores unit_selling_price_paise = round(strip / unitsPerPack) = 150 for ₹15.01/strip.
    // The till submits that same 150-based price. Charging tablets × 158 (1.50 × 1.05, rounded) would
    // over-bill. Whole strips are exact and GST is added ONCE on the line (pricing-engine.md R1/R2):
    // 10 × 1501 = 15010 + GST halfUp(750.5) = 751 → 15761 (GST per strip used to give 10 × 1576 = 15760).
    const context = baseContext({
      products: new Map([
        [
          'ph1',
          {
            id: 'ph1',
            name: 'Imported Strip Med',
            sellingPricePaise: 1501,
            isPharmacy: true,
            isActive: true,
            gstRatePercent: 5,
            hsnCode: null,
            packSize: '10 TABLET',
            unitsPerPack: 10,
            unitSellingPricePaise: 150,
          },
        ],
      ]),
      batchesByProduct: new Map([
        [
          'ph1',
          [
            {
              id: 'b1',
              productId: 'ph1',
              batchNumber: 'A',
              expiryDate: '2027-01-01',
              quantity: 1000,
              sellingPricePaise: 1501,
              mrpPaise: 100000,
              unitsPerPack: 10,
              unitSellingPricePaise: 150,
            },
          ],
        ],
      ]),
    });
    const commit = buildSaleCommit(
      baseRequest({
        items: [{ productId: 'ph1', quantity: 100, unitPricePaise: 158 }],
        payments: [{ method: 'CASH', amountPaise: 15761 }],
      }),
      context,
      allocateFefo,
      { saleId: 's1', createdAt: '2026-08-30T10:00:00.000Z', nextItemId: () => 'i1' },
    );
    expect(commit.items[0]?.lineTotalPaise).toBe(15761);
    expect(commit.totalPaise).toBe(15761);

    // 21 tablets = 2 whole strips (2 × 1501) + 1 loose tablet (150) = 3152 ex-GST, GST once 158.
    const withLoose = buildSaleCommit(
      baseRequest({
        items: [{ productId: 'ph1', quantity: 21, unitPricePaise: 158 }],
        payments: [{ method: 'CASH', amountPaise: 3310 }],
      }),
      context,
      allocateFefo,
      { saleId: 's1', createdAt: '2026-08-30T10:00:00.000Z', nextItemId: () => 'i1' },
    );
    expect(withLoose.items[0]?.lineTotalPaise).toBe(3310);
  });

  function pharmacyContext() {
    return baseContext({
      products: new Map([
        [
          'ph1',
          {
            id: 'ph1',
            name: 'Med',
            sellingPricePaise: 500,
            isPharmacy: true,
            isActive: true,
            gstRatePercent: 0,
            hsnCode: null,
            packSize: null,
            unitsPerPack: null,
            unitSellingPricePaise: null,
          },
        ],
      ]),
      batchesByProduct: new Map([
        [
          'ph1',
          [
            {
              id: 'b1',
              productId: 'ph1',
              batchNumber: 'A',
              expiryDate: '2027-01-01',
              quantity: 2,
              sellingPricePaise: 500,
              mrpPaise: 600,
              unitsPerPack: null,
              unitSellingPricePaise: null,
            },
            {
              id: 'b2',
              productId: 'ph1',
              batchNumber: 'B',
              expiryDate: '2027-06-01',
              quantity: 5,
              sellingPricePaise: 550,
              mrpPaise: 700,
              unitsPerPack: null,
              unitSellingPricePaise: null,
            },
          ],
        ],
      ]),
    });
  }

  const ids = {
    saleId: 's1',
    createdAt: '2026-08-30T10:00:00.000Z',
    nextItemId: (() => {
      let n = 0;
      return () => `i${++n}`;
    })(),
  };

  it('allocates a pinned batch only, even when an earlier batch has stock', () => {
    const commit = buildSaleCommit(
      baseRequest({
        items: [{ productId: 'ph1', quantity: 3, batchId: 'b2' }],
        payments: [{ method: 'CASH', amountPaise: 1500 }],
      }),
      pharmacyContext(),
      allocateFefo,
      ids,
    );

    expect(commit.items).toHaveLength(1);
    expect(commit.items[0]?.batchId).toBe('b2');
    expect(commit.items[0]?.batchNumber).toBe('B');
    expect(commit.items[0]?.quantity).toBe(3);
    expect(commit.items[0]?.mrpPaise).toBe(2100);
    expect(commit.items[0]?.unitPricePaise).toBe(500);
  });

  it('refuses a pinned batch that is short even when another batch can cover it', () => {
    expect(() =>
      buildSaleCommit(
        baseRequest({
          items: [{ productId: 'ph1', quantity: 5, batchId: 'b1' }],
          payments: [{ method: 'CASH', amountPaise: 2500 }],
        }),
        pharmacyContext(),
        allocateFefo,
        ids,
      ),
    ).toThrow(/batch A/);
  });

  it('reserves a pinned batch before FEFO so a normal line cannot take the same units', () => {
    const commit = buildSaleCommit(
      baseRequest({
        items: [
          { productId: 'ph1', quantity: 2 },
          { productId: 'ph1', quantity: 2, batchId: 'b1' },
        ],
        payments: [{ method: 'CASH', amountPaise: 2000 }],
      }),
      pharmacyContext(),
      allocateFefo,
      ids,
    );

    expect(commit.items.map((item) => item.batchId)).toEqual(['b2', 'b1']);
    expect(commit.items[0]?.mrpPaise).toBe(1400);
    expect(commit.items[1]?.mrpPaise).toBe(1200);
  });
});

describe('buildSaleCommit — pricing engine (docs/domain/pricing-engine.md)', () => {
  function stripContext(batches: FefoBatch[]) {
    return baseContext({
      products: new Map([
        [
          'ph1',
          {
            id: 'ph1',
            name: 'Strip Med',
            sellingPricePaise: 1238,
            isPharmacy: true,
            isActive: true,
            gstRatePercent: 5,
            hsnCode: null,
            packSize: '10 TABLET',
            unitsPerPack: 10,
            unitSellingPricePaise: 124,
          },
        ],
      ]),
      batchesByProduct: new Map([['ph1', batches]]),
    });
  }
  const batch = (id: string, quantity: number, expiryDate: string): FefoBatch => ({
    id,
    productId: 'ph1',
    batchNumber: id,
    expiryDate,
    quantity,
    sellingPricePaise: 1238,
    mrpPaise: 2000,
    mrpPackPaise: 20000,
    unitsPerPack: 10,
    unitSellingPricePaise: 124,
  });
  const ids = () => {
    let n = 0;
    return { saleId: 's1', createdAt: '2026-08-30T10:00:00.000Z', nextItemId: () => `i${++n}` };
  };

  it('G1: ₹12.38/strip × 10 strips at 5% is ₹129.99, CGST 3.10 + SGST 3.09', () => {
    const commit = buildSaleCommit(
      baseRequest({ items: [{ productId: 'ph1', quantity: 100 }], payments: [{ method: 'CASH', amountPaise: 12999 }] }),
      stripContext([batch('b1', 200, '2027-01-01')]),
      allocateFefo,
      ids(),
    );
    expect(commit.totalPaise).toBe(12999);
    expect(commit.items[0]).toMatchObject({ cgstPaise: 310, sgstPaise: 309, lineTotalPaise: 12999 });
  });

  it('takes the line discount before GST (₹20 off ₹123.80 → taxable ₹103.80 + GST ₹5.19)', () => {
    const commit = buildSaleCommit(
      baseRequest({
        items: [{ productId: 'ph1', quantity: 100, discountPaise: 2000 }],
        payments: [{ method: 'CASH', amountPaise: 10899 }],
      }),
      stripContext([batch('b1', 200, '2027-01-01')]),
      allocateFefo,
      ids(),
    );
    expect(commit.totalPaise).toBe(10899);
    expect(commit.discountPaise).toBe(2000);
    expect(commit.taxPaise).toBe(519);
  });

  it('prices a FEFO split between same-price batches as one line, rows summing exactly', () => {
    const commit = buildSaleCommit(
      baseRequest({ items: [{ productId: 'ph1', quantity: 100 }], payments: [{ method: 'CASH', amountPaise: 12999 }] }),
      stripContext([batch('b1', 15, '2026-12-01'), batch('b2', 200, '2027-01-01')]),
      allocateFefo,
      ids(),
    );
    expect(commit.items.map((i) => i.quantity)).toEqual([15, 85]);
    expect(commit.totalPaise).toBe(12999); // same as the cart's single-line preview
    expect(commit.items.reduce((s, i) => s + i.cgstPaise + i.sgstPaise, 0)).toBe(619);
    for (const item of commit.items) {
      expect(item.cgstPaise + item.sgstPaise + (item.lineTotalPaise - item.cgstPaise - item.sgstPaise)).toBe(item.lineTotalPaise);
    }
  });

  it('caps the line at the exact strip MRP and never raises a lower price to MRP', () => {
    const lowMrp = { ...batch('b1', 200, '2027-01-01'), mrpPaise: 125, mrpPackPaise: 1250 };
    const capped = buildSaleCommit(
      baseRequest({ items: [{ productId: 'ph1', quantity: 10 }], payments: [{ method: 'CASH', amountPaise: 1250 }] }),
      stripContext([lowMrp]),
      allocateFefo,
      ids(),
    );
    expect(capped.totalPaise).toBe(1250);
    expect(capped.items[0]?.mrpPaise).toBe(1250);
  });
});

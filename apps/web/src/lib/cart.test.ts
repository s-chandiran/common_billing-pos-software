import { describe, expect, it } from 'vitest';
import {
  addProduct,
  canAddUnit,
  chargedUnitPricePaise,
  lineStripRatePaise,
  searchSuggestionPrices,
  cartGstTotals,
  cartNetDiscountPaise,
  cartNetGstTotals,
  cartNetTotalPaise,
  cartTotalPaise,
  lineMrpUnitPaise,
  clearCart,
  createCart,
  distributeBillDiscount,
  lineDiscountPaise,
  lineGrossPaise,
  lineGst,
  lineTotalPaise,
  pendingAddQuantity,
  setLineDiscountPaise,
  setLineDiscountPercent,
  setUnitMode,
  updateQuantity,
} from './cart.js';

describe('cart', () => {
  const product = { id: 'p1', name: 'Item', sellingPricePaise: 1250 };

  it('adds and increments lines in integer paise', () => {
    let cart = createCart();
    cart = addProduct(cart, product);
    cart = addProduct(cart, product);
    expect(cart.lines[0]?.quantity).toBe(2);
    expect(cartTotalPaise(cart)).toBe(2500);
  });

  it('removes line when quantity hits zero', () => {
    let cart = addProduct(createCart(), product);
    cart = updateQuantity(cart, product.id, 0);
    expect(cart.lines).toHaveLength(0);
    expect(cartTotalPaise(cart)).toBe(0);
  });

  it('clears cart', () => {
    const cart = clearCart();
    expect(cart.lines).toHaveLength(0);
  });

  it('blocks adding a unit when stock is zero or already in the cart', () => {
    const empty = createCart();
    expect(canAddUnit(empty, 'p1', 0)).toBe(false);
    expect(canAddUnit(empty, 'p1', 1)).toBe(true);

    const withOne = addProduct(empty, { ...product, availableQuantity: 1 });
    expect(canAddUnit(withOne, 'p1', 1)).toBe(false);
  });

  it('respects a larger increment when checking stock room', () => {
    const cart = createCart();
    expect(canAddUnit(cart, 'p1', 9, 10)).toBe(false);
    expect(canAddUnit(cart, 'p1', 10, 10)).toBe(true);
  });

  const stripProduct = {
    id: 'p2',
    name: 'Strip Item',
    sellingPricePaise: 1000,
    unitsPerPack: 10,
    unitSellingPricePaise: 100,
  };

  it('defaults a strip-priced product to Strip mode, one full strip at a time', () => {
    let cart = addProduct(createCart(), stripProduct);
    expect(cart.lines[0]?.unitMode).toBe('STRIP');
    expect(cart.lines[0]?.quantity).toBe(10);
    expect(cart.lines[0]?.unitPricePaise).toBe(100);

    cart = addProduct(cart, stripProduct);
    expect(cart.lines[0]?.quantity).toBe(20);
    expect(pendingAddQuantity(cart, stripProduct)).toBe(10);
  });

  it('still defaults a plain product (no strip pricing) to Tablet mode, quantity 1', () => {
    const cart = addProduct(createCart(), product);
    expect(cart.lines[0]?.unitMode).toBe('TABLET');
    expect(cart.lines[0]?.quantity).toBe(1);
    expect(pendingAddQuantity(createCart(), product)).toBe(1);
  });

  it('prices Tablet mode from the current pack, not a stale per-tablet price', () => {
    // ₹5.90 strip. Stored tablet price ₹0.59 is the old ÷10 figure; pack is now 12.
    const cart = addProduct(createCart(), {
      id: 'p12',
      name: 'Twelve',
      sellingPricePaise: 590,
      unitsPerPack: 12,
      unitSellingPricePaise: 59,
    });
    expect(cart.lines[0]?.unitMode).toBe('STRIP');
    expect(cart.lines[0]?.unitPricePaise).toBe(49);

    const asTablet = setUnitMode(cart, 'p12', 'TABLET');
    expect(asTablet.lines[0]?.unitMode).toBe('TABLET');
    expect(asTablet.lines[0]?.quantity).toBe(12);
    expect(asTablet.lines[0]?.unitPricePaise).toBe(49);

    const backToStrip = setUnitMode(asTablet, 'p12', 'STRIP');
    expect(backToStrip.lines[0]?.unitPricePaise).toBe(49);
  });

  it('charges the per-tablet price plus GST, not the whole strip capped at one tablet MRP', () => {
    // ₹30 ex-GST strip, 20 tablets, ₹2.65 per-tablet MRP, 5% GST.
    // Dividing first: ₹1.50 + GST = ₹1.58, still under ₹2.65. Capping the ₹30 strip
    // against ₹2.65 is the bug the search dropdown used to show.
    const product = {
      id: 'swasace',
      name: 'SWASACE P',
      sellingPricePaise: 3000,
      unitsPerPack: 20,
      unitSellingPricePaise: 100,
      gstRatePercent: 5,
      mrpPaise: 265,
      isPharmacy: true,
    };
    expect(chargedUnitPricePaise(product)).toBe(158);
    const line = addProduct(createCart(), product).lines[0];
    expect(line?.unitPricePaise).toBe(158);
    expect(lineStripRatePaise(line!)).toBe(3000);
    expect(searchSuggestionPrices(product)).toEqual({
      primaryPaise: 3000,
      unitsPerPack: 20,
      tabletPaise: 150,
    });
  });

  it('quotes the batch strip in search, not the catalog price', () => {
    expect(searchSuggestionPrices({
      id: 'p',
      name: 'Med',
      sellingPricePaise: 4000,
      unitsPerPack: 10,
      batchSellingPricePaise: 3000,
      batchUnitsPerPack: 20,
      batchUnitSellingPricePaise: 100,
    })).toEqual({ primaryPaise: 3000, unitsPerPack: 20, tabletPaise: 150 });
  });

  it('shows the ex-GST unit price as Strip Rate when the product has no strip', () => {
    const line = addProduct(createCart(), {
      id: 'loose',
      name: 'Loose',
      sellingPricePaise: 500,
      gstRatePercent: 12,
      mrpPaise: 600,
      isPharmacy: true,
    }).lines[0]!;
    expect(line.unitPricePaise).toBe(560);
    expect(line.stripPricePaise).toBeNull();
    expect(lineStripRatePaise(line)).toBe(500);
    expect(searchSuggestionPrices({
      id: 'loose',
      name: 'Loose',
      sellingPricePaise: 500,
      gstRatePercent: 12,
      mrpPaise: 600,
      isPharmacy: true,
    })).toEqual({ primaryPaise: 500, unitsPerPack: null, tabletPaise: null });
  });

  it('charges whole strips exactly instead of a rounded per-tablet price times quantity', () => {
    // Strip Rs.151.05, 10 tablets/strip, no GST, no stored tablet price —
    // round(15105/10) = 1511/tablet, so the old bug charged 1511 x quantity.
    const stripMed = {
      id: 'stripmed',
      name: 'Strip Med',
      sellingPricePaise: 15105,
      unitsPerPack: 10,
      unitSellingPricePaise: null,
      mrpPaise: 1000000,
      gstRatePercent: 0,
      isPharmacy: true,
    };
    const twoStrips = updateQuantity(addProduct(createCart(), stripMed), 'stripmed', 20);
    // Exact: 2 x 15105 = 30210 (not 2 x 10 x 1511 = 30220, the old overcharge).
    expect(lineGrossPaise(twoStrips.lines[0]!)).toBe(30210);

    const hundredStrips = updateQuantity(addProduct(createCart(), stripMed), 'stripmed', 1000);
    // Exact: 100 x 15105 = 1510500 (not 1000 x 1511 = 1511000, a Rs.5 overcharge at this scale).
    expect(lineGrossPaise(hundredStrips.lines[0]!)).toBe(1510500);

    const withLooseTablet = updateQuantity(addProduct(createCart(), stripMed), 'stripmed', 21);
    // 2 whole strips (exact, 30210) + 1 loose tablet at the rounded rate (1511) = 31721.
    expect(lineGrossPaise(withLooseTablet.lines[0]!)).toBe(31721);
  });

  it('leaves a retail price unchanged', () => {
    expect(
      chargedUnitPricePaise({
        id: 'soap',
        name: 'Soap',
        sellingPricePaise: 5000,
        gstRatePercent: 18,
        isPharmacy: false,
      }),
    ).toBe(5000);
  });
});

describe('cartGstTotals', () => {
  const product = { id: 'p1', name: 'Item', sellingPricePaise: 1250 };

  it('sums CGST and SGST across a mixed-rate cart', () => {
    let cart = addProduct(createCart(), { ...product, gstRatePercent: 5 });
    cart = addProduct(cart, { id: 'p2', name: 'Other', sellingPricePaise: 4000, gstRatePercent: 12 });
    cart = updateQuantity(cart, 'p2', 3);

    const expected = cart.lines.reduce(
      (totals, line) => {
        const gst = lineGst(line);
        return {
          cgstPaise: totals.cgstPaise + gst.cgstPaise,
          sgstPaise: totals.sgstPaise + gst.sgstPaise,
        };
      },
      { cgstPaise: 0, sgstPaise: 0 },
    );

    expect(cartGstTotals(cart)).toEqual(expected);
    expect(cartGstTotals(cart).cgstPaise).toBeGreaterThan(0);
  });

  it('returns zeros for an empty or zero-rated cart', () => {
    expect(cartGstTotals(createCart())).toEqual({ cgstPaise: 0, sgstPaise: 0 });

    const zeroRated = addProduct(createCart(), { ...product, gstRatePercent: 0 });
    expect(cartGstTotals(zeroRated)).toEqual({ cgstPaise: 0, sgstPaise: 0 });
  });
});

describe('line and bill discounts', () => {
  const product = { id: 'p1', name: 'Item', sellingPricePaise: 1000 };

  it('applies a line-level percent discount to the line total', () => {
    let cart = addProduct(createCart(), product);
    cart = updateQuantity(cart, 'p1', 4); // gross 4000
    cart = setLineDiscountPercent(cart, 'p1', 10);
    expect(lineDiscountPaise(cart.lines[0]!)).toBe(400);
    expect(lineTotalPaise(cart.lines[0]!)).toBe(3600);
  });

  it('back-solves the percent when a rupee discount is set directly', () => {
    let cart = addProduct(createCart(), product); // gross 1000
    cart = setLineDiscountPaise(cart, 'p1', 250);
    expect(cart.lines[0]?.discountPercent).toBeCloseTo(25);
    expect(lineDiscountPaise(cart.lines[0]!)).toBe(250);
  });

  it('clamps a rupee discount to the line gross', () => {
    let cart = addProduct(createCart(), product); // gross 1000
    cart = setLineDiscountPaise(cart, 'p1', 5000);
    expect(lineDiscountPaise(cart.lines[0]!)).toBe(1000);
    expect(lineTotalPaise(cart.lines[0]!)).toBe(0);
  });

  it('distributes a bill-level discount proportionally across lines', () => {
    let cart = addProduct(createCart(), product); // 1000
    cart = addProduct(cart, { id: 'p2', name: 'Other', sellingPricePaise: 3000 }); // 3000, total 4000
    const shares = distributeBillDiscount(cart, 400);
    expect(shares.map((s) => s.totalDiscountPaise).reduce((a, b) => a + b, 0)).toBe(400);
    expect(shares[0]!.totalDiscountPaise).toBe(100); // 1000/4000 * 400
    expect(shares[1]!.totalDiscountPaise).toBe(300);
    expect(cartNetTotalPaise(cart, 400)).toBe(3600);
  });

  it('clamps a bill discount to the cart total instead of going negative', () => {
    const cart = addProduct(createCart(), product); // 1000
    expect(cartNetTotalPaise(cart, 5000)).toBe(0);
  });

  it('keeps two pinned batches of one product, and a normal add, as separate lines', () => {
    const batchA = { ...product, pinnedBatchId: 'batch-a', batchNumber: 'A', expiryDate: '2027-09-01' };
    const batchB = { ...product, pinnedBatchId: 'batch-b', batchNumber: 'B', expiryDate: '2028-02-01' };
    let cart = addProduct(createCart(), batchA);
    cart = addProduct(cart, batchB);
    cart = addProduct(cart, product);
    expect(cart.lines).toHaveLength(3);
    expect(cart.lines.map((line) => line.pinnedBatchId ?? null)).toEqual(['batch-a', 'batch-b', null]);

    cart = addProduct(cart, batchA);
    expect(cart.lines).toHaveLength(3);
    expect(cart.lines[0]?.quantity).toBe(2);
    expect(cart.lines[1]?.quantity).toBe(1);
    expect(cart.lines[2]?.quantity).toBe(1);

    cart = updateQuantity(cart, 'batch-b', 0);
    expect(cart.lines.map((line) => line.pinnedBatchId ?? null)).toEqual(['batch-a', null]);
  });
});

describe('cart pricing engine parity with the server (docs/domain/pricing-engine.md)', () => {
  // Same product and numbers as the "pricing engine" block in
  // packages/domain-core/src/sales/build-sale-commit.test.ts — the preview must equal the charge.
  const stripMed = {
    id: 'ph1',
    name: 'Strip Med',
    sellingPricePaise: 1238,
    gstRatePercent: 5,
    mrpPaise: 2000,
    unitsPerPack: 10,
    unitSellingPricePaise: 124,
    availableQuantity: 1000,
    catalogBatch: { mrpPackPaise: 20000 },
  };
  const tenStrips = () => updateQuantity(addProduct(createCart(), stripMed), 'ph1', 100);

  it('G1: 10 strips of ₹12.38 at 5% preview ₹129.99 (GST once on the line)', () => {
    const cart = tenStrips();
    expect(cartNetTotalPaise(cart, 0)).toBe(12999);
    expect(cartNetGstTotals(cart, 0)).toEqual({ cgstPaise: 310, sgstPaise: 309 });
  });

  it('takes a ₹20 bill discount before GST — ₹108.99, same as the server', () => {
    const cart = tenStrips();
    const [share] = distributeBillDiscount(cart, 2000);
    expect(share!.totalDiscountPaise).toBe(2000);
    expect(cartNetTotalPaise(cart, 2000)).toBe(10899);
    expect(cartNetDiscountPaise(cart, 2000)).toBe(2000);
  });

  it('caps at the exact strip MRP and shows it as the pack MRP', () => {
    const cart = addProduct(createCart(), { ...stripMed, mrpPaise: 125, catalogBatch: { mrpPackPaise: 1250 } });
    expect(cartNetTotalPaise(cart, 0)).toBe(1250);
    expect(lineMrpUnitPaise(cart.lines[0]!)).toBe(1250);
  });

  it('keeps Subtotal − Discount + GST = Total on the bill bar', () => {
    const cart = setLineDiscountPercent(tenStrips(), 'ph1', 10);
    const total = cartNetTotalPaise(cart, 500);
    const { cgstPaise, sgstPaise } = cartNetGstTotals(cart, 500);
    const discount = cartNetDiscountPaise(cart, 500);
    const subtotal = total - cgstPaise - sgstPaise + discount;
    expect(subtotal).toBe(12380); // ex-GST value before discount
  });
});

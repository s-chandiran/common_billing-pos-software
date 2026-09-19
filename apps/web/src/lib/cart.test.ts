import { describe, expect, it } from 'vitest';
import {
  addProduct,
  canAddUnit,
  cartGstTotals,
  cartTotalPaise,
  clearCart,
  createCart,
  lineGst,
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

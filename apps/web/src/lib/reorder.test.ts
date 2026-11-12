import { describe, expect, it } from 'vitest';
import type { ProductSearchResult } from '../api/pos-api.js';
import { createCart } from './cart.js';
import { addReorderLine, parseReorderSource } from './reorder.js';

const product = (over: Partial<ProductSearchResult> = {}) =>
  ({ id: 'p1', name: 'Item', sellingPricePaise: 1250, barcodes: [], availableQuantity: 10, ...over }) as ProductSearchResult;

const stripProduct = (available: number) =>
  product({ id: 'p2', name: 'Strip Item', sellingPricePaise: 1000, unitsPerPack: 10, unitSellingPricePaise: 100, availableQuantity: available });

describe('addReorderLine', () => {
  it('adds the requested quantity of a plain product', () => {
    const { cart, added } = addReorderLine(createCart(), product(), 3);
    expect(added).toBe(3);
    expect(cart.lines[0]?.quantity).toBe(3);
  });

  it('caps at sellable stock (RO-1) and adds nothing when none is left', () => {
    const first = addReorderLine(createCart(), product({ availableQuantity: 2 }), 5);
    expect(first.added).toBe(2);
    expect(first.cart.lines[0]?.quantity).toBe(2);

    const second = addReorderLine(first.cart, product({ availableQuantity: 2 }), 1);
    expect(second.added).toBe(0);
    expect(second.cart).toBe(first.cart);
  });

  it('keeps whole strips in Strip mode', () => {
    const { cart } = addReorderLine(createCart(), stripProduct(100), 20);
    expect(cart.lines[0]).toMatchObject({ quantity: 20, unitMode: 'STRIP' });
  });

  it('puts a part-strip quantity in Tablet mode at the same per-tablet price', () => {
    const { cart } = addReorderLine(createCart(), stripProduct(100), 15);
    expect(cart.lines[0]).toMatchObject({ quantity: 15, unitMode: 'TABLET', unitPricePaise: 100 });
  });
});

describe('parseReorderSource', () => {
  it('accepts a well-formed source and rejects anything else', () => {
    expect(parseReorderSource({ saleId: 's', invoiceNumber: 'INV-1' })).toEqual({ saleId: 's', invoiceNumber: 'INV-1' });
    expect(parseReorderSource({ saleId: 5 })).toBeNull();
    expect(parseReorderSource(undefined)).toBeNull();
  });
});

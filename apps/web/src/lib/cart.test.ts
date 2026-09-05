import { describe, expect, it } from 'vitest';
import { addProduct, canAddUnit, cartTotalPaise, clearCart, createCart, updateQuantity } from './cart.js';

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

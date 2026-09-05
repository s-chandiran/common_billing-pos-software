import { describe, expect, it } from 'vitest';
import {
  addPaise,
  formatPaise,
  multiplyPaise,
  subtractPaise,
  toPaise,
  validatePaise,
} from './money.js';

describe('money', () => {
  it('converts rupees to paise as integer', () => {
    expect(toPaise(125.5)).toBe(12550);
    expect(toPaise(100)).toBe(10000);
    expect(toPaise(0.01)).toBe(1);
  });

  it('rejects floating-point paise values', () => {
    expect(() => validatePaise(100.5)).toThrow('Paise must be a non-negative integer');
    expect(() => validatePaise(NaN)).toThrow('Paise must be a non-negative integer');
  });

  it('formats paise for display', () => {
    expect(formatPaise(12550)).toBe('₹125.50');
    expect(formatPaise(10000)).toBe('₹100.00');
    expect(formatPaise(1)).toBe('₹0.01');
  });

  it('adds and subtracts paise as integers', () => {
    expect(addPaise(10000, 2550)).toBe(12550);
    expect(subtractPaise(12550, 2550)).toBe(10000);
  });

  it('multiplies paise by quantity with integer rounding', () => {
    expect(multiplyPaise(333, 3)).toBe(999);
    expect(multiplyPaise(10050, 2)).toBe(20100);
  });
});

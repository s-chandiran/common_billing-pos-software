import { describe, expect, it } from 'vitest';
import { cashStatus, parseRupeesToPaise } from './checkout.js';

describe('parseRupeesToPaise', () => {
  it('parses whole and fractional rupees into integer paise', () => {
    expect(parseRupeesToPaise('1000')).toBe(100000);
    expect(parseRupeesToPaise('640.5')).toBe(64050);
    expect(parseRupeesToPaise('640.50')).toBe(64050);
    expect(parseRupeesToPaise('0')).toBe(0);
    expect(parseRupeesToPaise('  640  ')).toBe(64000);
  });

  it('rejects empty and malformed values instead of guessing', () => {
    expect(parseRupeesToPaise('')).toBeNull();
    expect(parseRupeesToPaise('abc')).toBeNull();
    expect(parseRupeesToPaise('1e3')).toBeNull();
    expect(parseRupeesToPaise('-5')).toBeNull();
    expect(parseRupeesToPaise('1.234')).toBeNull();
    expect(parseRupeesToPaise('640.')).toBeNull();
    expect(parseRupeesToPaise('1,000')).toBeNull();
    expect(parseRupeesToPaise('12345678')).toBeNull();
  });
});

describe('cashStatus', () => {
  const total = 64000;

  it('reports empty when nothing is entered', () => {
    expect(cashStatus(total, null)).toEqual({ kind: 'empty' });
  });

  it('reports the shortfall when cash is insufficient', () => {
    expect(cashStatus(total, 50000)).toEqual({ kind: 'short', shortPaise: 14000 });
  });

  it('allows exact cash with zero change', () => {
    expect(cashStatus(total, 64000)).toEqual({ kind: 'ok', changePaise: 0 });
  });

  it('computes change for overpayment', () => {
    expect(cashStatus(total, 100000)).toEqual({ kind: 'ok', changePaise: 36000 });
  });
});

import { describe, expect, it } from 'vitest';
import { isUsableBatchNo, isUsableExpiryDate } from './purchases.service.js';
import { groupProductsByNormalizedName, normalizeProductName } from './purchases-matching.js';

describe('purchase product matching', () => {
  it('collapses whitespace and ignores case', () => {
    expect(normalizeProductName('  Amlodipine   5 mg  ')).toBe('amlodipine 5 mg');
  });

  it('does not auto-pick when more than one exact name exists', () => {
    const grouped = groupProductsByNormalizedName([
      { id: 'a', name: 'Paracetamol 500mg' },
      { id: 'b', name: 'paracetamol  500mg' },
    ]);
    expect(grouped.get('paracetamol 500mg')).toHaveLength(2);
  });
});

describe('purchase batch and expiry guards', () => {
  it('rejects empty and sentinel batch numbers', () => {
    expect(isUsableBatchNo('')).toBe(false);
    expect(isUsableBatchNo('UNKNOWN')).toBe(false);
    expect(isUsableBatchNo('unknown')).toBe(false);
    expect(isUsableBatchNo('169AM13')).toBe(true);
    expect(isUsableBatchNo('6296')).toBe(true);
  });

  it('rejects placeholder and malformed expiry dates', () => {
    expect(isUsableExpiryDate('')).toBe(false);
    expect(isUsableExpiryDate('1970-01-01')).toBe(false);
    expect(isUsableExpiryDate('0000-00-00')).toBe(false);
    expect(isUsableExpiryDate('30-05-2028')).toBe(false);
    expect(isUsableExpiryDate('2028-05-30')).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import { validateBatchExpiryDate } from './expiry.js';
import { DomainError } from '@retail-pos/domain-core';

describe('validateBatchExpiryDate', () => {
  it('rejects past expiry dates', () => {
    expect(() => validateBatchExpiryDate('2026-01-01', '2026-08-30')).toThrow(DomainError);
  });

  it('allows future expiry dates', () => {
    expect(() => validateBatchExpiryDate('2027-01-01', '2026-08-30')).not.toThrow();
  });
});

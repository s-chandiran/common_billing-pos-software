import { describe, expect, it } from 'vitest';
import { evaluateLicense } from './license-policy.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** A trial issued at this instant expires 14 days later. */
const ISSUED = new Date('2026-10-01T00:00:00.000Z');
const EXPIRES_AT = new Date(ISSUED.getTime() + 14 * DAY_MS).toISOString();

const trial = { expiresAt: EXPIRES_AT, status: 'ACTIVE' as const };

describe('evaluateLicense', () => {
  it('blocks a tenant with no license', () => {
    expect(evaluateLicense(null, ISSUED)).toEqual({ status: 'BLOCKED', reason: 'NO_LICENSE' });
  });

  it('blocks a revoked license even when the expiry is still in the future', () => {
    expect(evaluateLicense({ ...trial, status: 'REVOKED' }, ISSUED)).toEqual({
      status: 'BLOCKED',
      reason: 'LICENSE_REVOKED',
    });
  });

  it('blocks an unparseable expiry instead of treating it as expired', () => {
    expect(evaluateLicense({ expiresAt: 'not-a-date', status: 'ACTIVE' }, ISSUED)).toEqual({
      status: 'BLOCKED',
      reason: 'LICENSE_INVALID',
    });
  });

  it('treats a trial still inside its 14 days as valid', () => {
    const day13 = new Date(ISSUED.getTime() + 13 * DAY_MS);
    expect(evaluateLicense(trial, day13)).toEqual({ status: 'VALID' });
    expect(evaluateLicense(trial, new Date(EXPIRES_AT))).toEqual({ status: 'VALID' });
  });

  it('blocks the instant the 14-day trial is over', () => {
    const justAfter = new Date(new Date(EXPIRES_AT).getTime() + 1);
    expect(evaluateLicense(trial, justAfter)).toEqual({
      status: 'BLOCKED',
      reason: 'LICENSE_EXPIRED',
    });
    const day15 = new Date(ISSUED.getTime() + 15 * DAY_MS);
    expect(evaluateLicense(trial, day15)).toEqual({
      status: 'BLOCKED',
      reason: 'LICENSE_EXPIRED',
    });
  });
});

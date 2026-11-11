import { describe, expect, it } from 'vitest';
import { dismissKey, isDismissedToday, localDay, recordDismissal } from './ExpiryBanner.js';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: (k: string) => data[k] ?? null,
    setItem: (k: string, v: string) => {
      data[k] = v;
    },
  };
}

const KEY = dismissKey('tenant-1', 'user-1');
const EXPIRY = '2026-11-16T00:00:00.000Z';
const NOON = new Date(2026, 10, 11, 12, 0, 0); // local time

describe('expiry banner dismissal', () => {
  it('uses the local calendar date, not UTC', () => {
    // 00:30 local on 12 Nov is still 11 Nov in UTC for zones ahead of UTC; local must win.
    expect(localDay(new Date(2026, 10, 12, 0, 30, 0))).toBe('2026-11-12');
    expect(localDay(new Date(2026, 10, 12, 23, 59, 0))).toBe('2026-11-12');
  });

  it('is hidden after dismissing, on the same day, including after a reload', () => {
    const storage = memoryStorage();
    expect(isDismissedToday(storage, KEY, EXPIRY, NOON)).toBe(false);
    recordDismissal(storage, KEY, EXPIRY, NOON);
    expect(isDismissedToday(storage, KEY, EXPIRY, NOON)).toBe(true);
    expect(isDismissedToday(storage, KEY, EXPIRY, new Date(2026, 10, 11, 23, 59, 0))).toBe(true);
  });

  it('comes back on the next local calendar day', () => {
    const storage = memoryStorage();
    recordDismissal(storage, KEY, EXPIRY, NOON);
    expect(isDismissedToday(storage, KEY, EXPIRY, new Date(2026, 10, 12, 0, 1, 0))).toBe(false);
  });

  it('no longer applies once the subscription is renewed (new expiry date)', () => {
    const storage = memoryStorage();
    recordDismissal(storage, KEY, EXPIRY, NOON);
    expect(isDismissedToday(storage, KEY, '2026-12-16T00:00:00.000Z', NOON)).toBe(false);
  });

  it('is isolated per tenant and per user', () => {
    const storage = memoryStorage();
    recordDismissal(storage, KEY, EXPIRY, NOON);
    expect(isDismissedToday(storage, dismissKey('tenant-2', 'user-1'), EXPIRY, NOON)).toBe(false);
    expect(isDismissedToday(storage, dismissKey('tenant-1', 'user-2'), EXPIRY, NOON)).toBe(false);
  });

  it('never hides the banner when storage is missing, throws, or holds junk', () => {
    expect(isDismissedToday(null, KEY, EXPIRY, NOON)).toBe(false);
    const throwing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(isDismissedToday(throwing, KEY, EXPIRY, NOON)).toBe(false);
    expect(() => recordDismissal(throwing, KEY, EXPIRY, NOON)).not.toThrow();
    expect(() => recordDismissal(null, KEY, EXPIRY, NOON)).not.toThrow();
    expect(isDismissedToday(memoryStorage({ [KEY]: '{not json' }), KEY, EXPIRY, NOON)).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { LoginFailureLimiter, safeLogField } from './login-failure-limiter.js';

function limiter(start = 0) {
  let now = start;
  const l = new LoginFailureLimiter({ max: 5, windowMs: 15 * 60 * 1000, now: () => now });
  return { l, advance: (ms: number) => (now += ms) };
}

describe('LoginFailureLimiter', () => {
  it('never locks out a user whose logins succeed (refund/reset)', () => {
    const { l } = limiter();
    const key = LoginFailureLimiter.key('1.2.3.4', 'DEFAULT', 'admin');
    for (let i = 0; i < 20; i += 1) {
      expect(l.acquire(key)).toBe(true);
      l.reset(key);
    }
  });

  it('locks after 5 failures and unlocks after the window', () => {
    const { l, advance } = limiter();
    const key = LoginFailureLimiter.key('1.2.3.4', 'DEFAULT', 'admin');
    for (let i = 0; i < 5; i += 1) expect(l.acquire(key)).toBe(true);
    expect(l.acquire(key)).toBe(false);
    advance(15 * 60 * 1000);
    expect(l.acquire(key)).toBe(true);
  });

  it('reserves synchronously, so a parallel burst cannot exceed the cap', () => {
    const { l } = limiter();
    const key = LoginFailureLimiter.key('1.2.3.4', 'DEFAULT', 'admin');
    const granted = Array.from({ length: 50 }, () => l.acquire(key)).filter(Boolean);
    expect(granted).toHaveLength(5);
  });

  it('refunds non-credential failures', () => {
    const { l } = limiter();
    const key = LoginFailureLimiter.key('1.2.3.4', 'DEFAULT', 'admin');
    for (let i = 0; i < 10; i += 1) {
      expect(l.acquire(key)).toBe(true);
      l.refund(key);
    }
  });

  it('hashes keys instead of holding raw usernames', () => {
    const key = LoginFailureLimiter.key('1.2.3.4', 'DEFAULT', 'admin');
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain('admin');
  });
});

describe('safeLogField', () => {
  it('strips control characters and truncates', () => {
    expect(safeLogField('ad\nmin\r')).toBe('ad?min?');
    expect(safeLogField('x'.repeat(100))).toHaveLength(64);
    expect(safeLogField(42)).toBe('');
  });
});

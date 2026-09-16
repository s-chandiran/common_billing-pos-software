import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './password.js';

describe('password hashing', () => {
  it('produces an argon2id hash that verifies against the original password', async () => {
    const hash = await hashPassword('vendor-admin-secret');

    expect(hash.startsWith('$argon2id$')).toBe(true);
    await expect(verifyPassword('vendor-admin-secret', hash)).resolves.toBe(true);
  });

  it('rejects a wrong password', async () => {
    const hash = await hashPassword('vendor-admin-secret');

    await expect(verifyPassword('wrong', hash)).resolves.toBe(false);
  });

  it('salts each hash, so the same password never produces the same digest', async () => {
    const [a, b] = await Promise.all([hashPassword('same'), hashPassword('same')]);

    expect(a).not.toBe(b);
    await expect(verifyPassword('same', a)).resolves.toBe(true);
    await expect(verifyPassword('same', b)).resolves.toBe(true);
  });

  it('keeps the cost parameters vendor-admin tenants were created with', async () => {
    const hash = await hashPassword('x');

    // m=19456, t=2, p=1 — the values previously inlined in createTenant().
    expect(hash).toContain('$m=19456,t=2,p=1$');
  });

  it('returns false rather than throwing on a malformed stored hash', async () => {
    await expect(verifyPassword('x', 'not-a-hash')).resolves.toBe(false);
  });
});

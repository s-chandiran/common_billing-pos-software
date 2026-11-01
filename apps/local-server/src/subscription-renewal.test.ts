import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { approveRenewalRequest, createRenewalRequest } from './application/renewal-requests.service.js';
import { provisionTenant } from './application/tenant-provisioning.service.js';
import { hashPassword } from './infrastructure/auth/password.js';

/**
 * Renewal-only sessions and the /v1/subscription routes (docs/domain/subscription-renewal.md R10).
 * The point under test: an expired pharmacy can pay, and the token it gets for that opens nothing
 * else. Needs a real MySQL (DB_* env) — scratch database only.
 */
const hasDb = Boolean(process.env.DB_USER && process.env.DB_NAME);
const PASSWORD = 'renewal-session-pw-1';
const DAY_MS = 24 * 60 * 60 * 1000;

describe.skipIf(!hasDb)('renewal-only session', () => {
  let built: Awaited<ReturnType<typeof buildApp>>;
  let app: Awaited<ReturnType<typeof buildApp>>['app'];

  beforeAll(async () => {
    process.env.SUBSCRIPTION_UPI_VPA = 'vendor@upi';
    process.env.SUBSCRIPTION_UPI_PAYEE = 'SRP Web Solutions';
    built = await buildApp();
    app = built.app;
    await app.ready();
  }, 180_000);

  afterAll(async () => {
    await app?.close();
  });

  async function newTenant() {
    const tenantCode = `RS${randomUUID().slice(0, 8).toUpperCase()}`;
    const p = await provisionTenant(built.db.db, {
      tenantCode,
      displayName: 'Renewal session',
      adminUsername: 'owner',
      passwordHash: await hashPassword(PASSWORD),
    });
    return { ...p, tenantCode };
  }

  const setExpiry = (tenantId: string, offsetMs: number) =>
    built.db.db.run('UPDATE licenses SET expires_at = ? WHERE tenant_id = ?', new Date(Date.now() + offsetMs).toISOString(), tenantId);

  const login = (tenantCode: string) =>
    app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenantCode, username: 'owner', password: PASSWORD } });

  function multipart(fields: Record<string, string>) {
    const boundary = `----t${randomUUID()}`;
    let body = '';
    for (const [k, v] of Object.entries(fields)) {
      body += `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`;
    }
    body += `--${boundary}--\r\n`;
    return { body, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
  }

  it('gives a valid-licence login a normal session', async () => {
    const t = await newTenant();
    const res = await login(t.tenantCode);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.renewalOnly).toBeUndefined();
    expect(res.json().data.refreshToken).toBeTruthy();
  });

  it('gives an expired owner a renewal-only token that opens only /v1/subscription', async () => {
    const t = await newTenant();
    await setExpiry(t.tenantId, -DAY_MS);

    const res = await login(t.tenantCode);
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.renewalOnly).toBe(true);
    expect(data.refreshToken).toBeUndefined();
    expect(data.accessToken).toBeUndefined();
    const auth = { authorization: `Bearer ${data.renewalToken as string}` };

    const sub = await app.inject({ method: 'GET', url: '/v1/subscription', headers: auth });
    expect(sub.statusCode).toBe(200);
    expect(sub.json().data.license.expired).toBe(true);
    expect(sub.json().data.upi.vpa).toBe('vendor@upi');

    for (const url of ['/v1/settings', '/v1/sales', '/v1/products/search?q=a', '/v1/users', '/v1/reports/dashboard']) {
      const other = await app.inject({ method: 'GET', url, headers: auth });
      expect(other.statusCode, url).toBe(401);
    }
    const refresh = await app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refreshToken: data.renewalToken } });
    expect(refresh.statusCode).toBe(401);
  });

  it('lets that token submit and cancel a request, scoped to its own pharmacy', async () => {
    const t = await newTenant();
    const other = await newTenant();
    await setExpiry(t.tenantId, -DAY_MS);
    const token = (await login(t.tenantCode)).json().data.renewalToken as string;
    const headers = { authorization: `Bearer ${token}` };

    const form = multipart({ planCode: 'MONTH_1', paymentReference: `UTR${randomUUID().slice(0, 10)}` });
    const created = await app.inject({
      method: 'POST',
      url: '/v1/subscription/renewal-requests',
      headers: { ...headers, ...form.headers },
      payload: form.body,
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().data.id as string;

    // A second open request is refused.
    const form2 = multipart({ planCode: 'MONTH_1', paymentReference: `UTR${randomUUID().slice(0, 10)}` });
    const dup = await app.inject({ method: 'POST', url: '/v1/subscription/renewal-requests', headers: { ...headers, ...form2.headers }, payload: form2.body });
    expect(dup.statusCode).toBe(409);

    // Another pharmacy's owner cannot cancel it.
    const otherToken = (await login(other.tenantCode)).json().data.accessToken as string;
    const foreign = await app.inject({
      method: 'POST',
      url: `/v1/subscription/renewal-requests/${id}/cancel`,
      headers: { authorization: `Bearer ${otherToken}` },
    });
    expect(foreign.statusCode).toBe(404);

    const cancelled = await app.inject({ method: 'POST', url: `/v1/subscription/renewal-requests/${id}/cancel`, headers });
    expect(cancelled.statusCode).toBe(200);
  });

  it('opens a normal session again once the vendor approves', async () => {
    const t = await newTenant();
    await setExpiry(t.tenantId, -DAY_MS);
    const req = await createRenewalRequest(built.db.pool, {
      tenantId: t.tenantId,
      shopId: t.shopId,
      requestedBy: t.userId,
      planCode: 'MONTH_1',
      paymentReference: `UTR${randomUUID().slice(0, 10)}`,
    });
    await approveRenewalRequest(built.db.pool, req.id, t.userId);

    const res = await login(t.tenantCode);
    expect(res.json().data.renewalOnly).toBeUndefined();
    expect(res.json().data.accessToken).toBeTruthy();
  });

  it('keeps a revoked licence fully blocked', async () => {
    const t = await newTenant();
    await built.db.db.run("UPDATE licenses SET status = 'REVOKED' WHERE tenant_id = ?", t.tenantId);
    const res = await login(t.tenantCode);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('LICENSE_REVOKED');
  });

  it('gives an expired user without subscription.manage the ordinary expiry error', async () => {
    const t = await newTenant();
    await setExpiry(t.tenantId, -DAY_MS);
    await built.db.db.run("UPDATE users SET role_id = 'role-cashier' WHERE id = ?", t.userId);
    const res = await login(t.tenantCode);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('LICENSE_EXPIRED');
  });

  it('does not reveal an expired licence before the password is proven', async () => {
    const t = await newTenant();
    await setExpiry(t.tenantId, -DAY_MS);
    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { tenantCode: t.tenantCode, username: 'owner', password: 'wrong-password-1' },
    });
    expect(res.statusCode).toBe(401);
  });
});

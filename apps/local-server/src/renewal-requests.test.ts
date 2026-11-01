import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import {
  approveRenewalRequest,
  cancelRenewalRequest,
  createRenewalRequest,
  listRenewalRequests,
  listTenantRenewalRequests,
  rejectRenewalRequest,
} from './application/renewal-requests.service.js';
import { provisionTenant } from './application/tenant-provisioning.service.js';
import { hashPassword } from './infrastructure/auth/password.js';

/**
 * Renewal requests (docs/domain/subscription-renewal.md). Needs a real MySQL (DB_* env) — use a
 * scratch database such as pos_test, never pos_hospital. The concurrency cases matter most: the
 * one-pending-per-tenant and one-live-request-per-reference rules are database keys.
 */
const hasDb = Boolean(process.env.DB_USER && process.env.DB_NAME);
const DAY_MS = 24 * 60 * 60 * 1000;

describe.skipIf(!hasDb)('renewal requests', () => {
  let built: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    built = await buildApp();
    await built.app.ready();
  }, 180_000);

  afterAll(async () => {
    await built?.app.close();
  });

  async function newTenant() {
    const p = await provisionTenant(built.db.db, {
      tenantCode: `REN${randomUUID().slice(0, 7).toUpperCase()}`,
      displayName: 'Renewal test',
      adminUsername: 'owner',
      passwordHash: await hashPassword('renewal-test-pw-1'),
    });
    return p;
  }

  const ref = () => `UTR${randomUUID().replace(/-/g, '').slice(0, 12)}`;

  async function expiryOf(tenantId: string): Promise<number> {
    const row = await built.db.db.get<{ expires_at: string }>(
      'SELECT expires_at FROM licenses WHERE tenant_id = ? ORDER BY issued_at DESC, created_at DESC, id DESC LIMIT 1',
      tenantId,
    );
    return new Date(row!.expires_at).getTime();
  }

  const input = (t: { tenantId: string; shopId: string; userId: string }, planCode = 'MONTH_1', paymentReference = ref()) => ({
    tenantId: t.tenantId,
    shopId: t.shopId,
    requestedBy: t.userId,
    planCode,
    paymentReference,
  });

  it('approve extends from the current expiry and links the license', async () => {
    const t = await newTenant();
    const before = await expiryOf(t.tenantId);
    const req = await createRenewalRequest(built.db.pool, input(t));
    expect(req.status).toBe('PENDING');
    expect(req.amountPaise).toBe(69900);

    const result = await approveRenewalRequest(built.db.pool, req.id, t.userId);
    const after = await expiryOf(t.tenantId);
    // Trial is still running, so unused days are kept: expiry moves forward by exactly 30 days.
    expect(after - before).toBe(30 * DAY_MS);

    const [row] = (await listTenantRenewalRequests(built.db.db, t.tenantId)).filter((r) => r.id === req.id);
    expect(row?.status).toBe('APPROVED');
    expect(row?.licenseId).toBe(result.licenseId);
  });

  it('refuses a second approve and a reject after approve', async () => {
    const t = await newTenant();
    const req = await createRenewalRequest(built.db.pool, input(t));
    await approveRenewalRequest(built.db.pool, req.id, t.userId);
    await expect(approveRenewalRequest(built.db.pool, req.id, t.userId)).rejects.toMatchObject({
      code: 'RENEWAL_REQUEST_NOT_PENDING',
    });
    await expect(rejectRenewalRequest(built.db.pool, req.id, t.userId, 'too late')).rejects.toMatchObject({
      code: 'RENEWAL_REQUEST_NOT_PENDING',
    });
  });

  it('reject leaves the license alone and frees the reference', async () => {
    const t = await newTenant();
    const before = await expiryOf(t.tenantId);
    const reference = ref();
    const req = await createRenewalRequest(built.db.pool, input(t, 'MONTH_1', reference));
    await rejectRenewalRequest(built.db.pool, req.id, t.userId, 'not in statement');
    expect(await expiryOf(t.tenantId)).toBe(before);

    const again = await createRenewalRequest(built.db.pool, input(t, 'MONTH_1', reference));
    expect(again.status).toBe('PENDING');
  });

  it('allows one pending request per tenant, even when submitted at the same instant', async () => {
    const t = await newTenant();
    const results = await Promise.allSettled([
      createRenewalRequest(built.db.pool, input(t)),
      createRenewalRequest(built.db.pool, input(t)),
      createRenewalRequest(built.db.pool, input(t)),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results.filter((x) => x.status === 'rejected')) {
      expect((r as PromiseRejectedResult).reason).toMatchObject({ code: 'RENEWAL_REQUEST_PENDING' });
    }
  });

  it('rejects the same payment reference across tenants, case-insensitively', async () => {
    const a = await newTenant();
    const b = await newTenant();
    const reference = ref();
    await createRenewalRequest(built.db.pool, input(a, 'MONTH_1', reference));
    await expect(
      createRenewalRequest(built.db.pool, input(b, 'MONTH_1', ` ${reference.toLowerCase()} `)),
    ).rejects.toMatchObject({ code: 'PAYMENT_REFERENCE_IN_USE' });
  });

  it('does not accept TRIAL', async () => {
    const t = await newTenant();
    await expect(createRenewalRequest(built.db.pool, input(t, 'TRIAL'))).rejects.toMatchObject({
      code: 'TRIAL_NOT_RENEWABLE',
    });
  });

  it("another tenant cannot cancel a pharmacy's request", async () => {
    const a = await newTenant();
    const b = await newTenant();
    const req = await createRenewalRequest(built.db.pool, input(a));
    await expect(cancelRenewalRequest(built.db.pool, b.tenantId, req.id, b.userId)).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(await listTenantRenewalRequests(built.db.db, b.tenantId)).toHaveLength(0);

    await cancelRenewalRequest(built.db.pool, a.tenantId, req.id, a.userId);
    const [row] = await listTenantRenewalRequests(built.db.db, a.tenantId);
    expect(row?.status).toBe('CANCELLED');
  });

  it('lists only pending requests when filtered', async () => {
    const t = await newTenant();
    const req = await createRenewalRequest(built.db.pool, input(t));
    const pending = await listRenewalRequests(built.db.db, 'PENDING');
    expect(pending.some((r) => r.id === req.id)).toBe(true);
    expect(pending.every((r) => r.status === 'PENDING')).toBe(true);
  });
});

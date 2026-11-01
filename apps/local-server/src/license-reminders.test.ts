import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { dueReminderKind, runReminderPass } from './application/license-reminders.service.js';
import { createRenewalRequest } from './application/renewal-requests.service.js';
import { provisionTenant } from './application/tenant-provisioning.service.js';
import { hashPassword } from './infrastructure/auth/password.js';
import type { RenewalMail, RenewalMailer } from './infrastructure/notifications/renewal-mailer.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date('2030-01-15T06:00:00.000Z');
const at = (days: number) => new Date(NOW.getTime() + days * DAY_MS);

describe('dueReminderKind', () => {
  it('picks the single most urgent kind', () => {
    expect(dueReminderKind(at(30), NOW)).toBeNull();
    expect(dueReminderKind(at(8), NOW)).toBeNull();
    expect(dueReminderKind(at(7), NOW)).toBe('D7');
    expect(dueReminderKind(at(5.5), NOW)).toBe('D7');
    expect(dueReminderKind(at(3), NOW)).toBe('D3');
    expect(dueReminderKind(at(2.2), NOW)).toBe('D3');
    expect(dueReminderKind(at(1), NOW)).toBe('D1');
    expect(dueReminderKind(at(0.2), NOW)).toBe('D1');
  });

  it('sends EXPIRED only for a recently lapsed licence', () => {
    expect(dueReminderKind(at(-0.1), NOW)).toBe('EXPIRED');
    expect(dueReminderKind(at(-14), NOW)).toBe('EXPIRED');
    expect(dueReminderKind(at(-15), NOW)).toBeNull();
    expect(dueReminderKind(at(-400), NOW)).toBeNull();
  });

  it('ignores an unparseable date', () => {
    expect(dueReminderKind(new Date('not a date'), NOW)).toBeNull();
  });
});

const hasDb = Boolean(process.env.DB_USER && process.env.DB_NAME);

describe.skipIf(!hasDb)('runReminderPass', () => {
  let built: Awaited<ReturnType<typeof buildApp>>;
  const log = { info() {}, warn() {}, error() {} } as unknown as FastifyBaseLogger;

  beforeAll(async () => {
    built = await buildApp();
    await built.app.ready();
  }, 180_000);

  afterAll(async () => {
    await built?.app.close();
  });

  function mailer(opts: { gate?: boolean; ok?: boolean } = {}) {
    const sent: RenewalMail[] = [];
    const m: RenewalMailer = {
      canSend: async () => (opts.gate === false ? { send: false, reason: 'channel_disabled' } : { send: true }),
      send: async (mail) => {
        sent.push(mail);
        return opts.ok !== false;
      },
    };
    return { m, sent };
  }

  async function tenantExpiringIn(days: number) {
    const email = `rem-${randomUUID().slice(0, 8)}@example.test`;
    const p = await provisionTenant(built.db.db, {
      tenantCode: `RM${randomUUID().slice(0, 8).toUpperCase()}`,
      displayName: 'Reminder test',
      adminUsername: 'owner',
      passwordHash: await hashPassword('reminder-test-pw-1'),
      contactEmail: email,
    });
    await built.db.db.run('UPDATE licenses SET expires_at = ? WHERE tenant_id = ?', at(days).toISOString(), p.tenantId);
    return { ...p, email };
  }

  const mine = (sent: RenewalMail[], email: string) => sent.filter((s) => s.to === email);

  it('sends each kind once per licence', async () => {
    const t = await tenantExpiringIn(2);
    const first = mailer();
    await runReminderPass(built.db.db, first.m, log, NOW);
    expect(mine(first.sent, t.email)).toHaveLength(1);
    expect(mine(first.sent, t.email)[0]!.subject).toContain('ends on');

    const second = mailer();
    await runReminderPass(built.db.db, second.m, log, NOW);
    expect(mine(second.sent, t.email)).toHaveLength(0);

    // A day later it is D1 - a new kind, so it is sent once more.
    const later = mailer();
    await runReminderPass(built.db.db, later.m, log, new Date(NOW.getTime() + 1.5 * DAY_MS));
    expect(mine(later.sent, t.email)).toHaveLength(1);
  });

  it('sends the expired notice once', async () => {
    const t = await tenantExpiringIn(-2);
    const a = mailer();
    await runReminderPass(built.db.db, a.m, log, NOW);
    expect(mine(a.sent, t.email)[0]?.subject).toContain('has expired');
    const b = mailer();
    await runReminderPass(built.db.db, b.m, log, NOW);
    expect(mine(b.sent, t.email)).toHaveLength(0);
  });

  it('records nothing while the email gate is closed, then sends once it opens', async () => {
    const t = await tenantExpiringIn(3);
    const closed = mailer({ gate: false });
    const result = await runReminderPass(built.db.db, closed.m, log, NOW);
    expect(result.skipped).toBe('gate_closed');
    expect(closed.sent).toHaveLength(0);

    const open = mailer();
    await runReminderPass(built.db.db, open.m, log, NOW);
    expect(mine(open.sent, t.email)).toHaveLength(1);
  });

  it('releases the claim when delivery fails so the next pass retries', async () => {
    const t = await tenantExpiringIn(1);
    const failing = mailer({ ok: false });
    await runReminderPass(built.db.db, failing.m, log, NOW);
    expect(mine(failing.sent, t.email)).toHaveLength(1);

    const retry = mailer();
    await runReminderPass(built.db.db, retry.m, log, NOW);
    expect(mine(retry.sent, t.email)).toHaveLength(1);
  });

  it('skips a pharmacy with a renewal already waiting, a far-off expiry, or a revoked licence', async () => {
    const waiting = await tenantExpiringIn(2);
    await createRenewalRequest(built.db.pool, {
      tenantId: waiting.tenantId,
      shopId: waiting.shopId,
      requestedBy: waiting.userId,
      planCode: 'MONTH_1',
      paymentReference: `UTR${randomUUID().slice(0, 10)}`,
    });
    const far = await tenantExpiringIn(60);
    const revoked = await tenantExpiringIn(2);
    await built.db.db.run("UPDATE licenses SET status = 'REVOKED' WHERE tenant_id = ?", revoked.tenantId);

    const m = mailer();
    await runReminderPass(built.db.db, m.m, log, NOW);
    expect(mine(m.sent, waiting.email)).toHaveLength(0);
    expect(mine(m.sent, far.email)).toHaveLength(0);
    expect(mine(m.sent, revoked.email)).toHaveLength(0);
  });
});

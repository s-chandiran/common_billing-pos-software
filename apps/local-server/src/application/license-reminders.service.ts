import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { DbClient } from '../infrastructure/database/connection.js';
import { isDuplicateKeyError } from '../infrastructure/database/connection.js';
import type { RenewalMailer } from '../infrastructure/notifications/renewal-mailer.js';
import { SIGNUP_BRAND } from '../infrastructure/notifications/signup-notifier.js';

export type ReminderKind = 'D7' | 'D3' | 'D1' | 'EXPIRED';

const DAY_MS = 24 * 60 * 60 * 1000;
/** A licence that lapsed longer ago than this gets no "expired" email: the first run after a long
 *  outage or a fresh deploy must not mail every long-dead tenant. */
const EXPIRED_REMINDER_WINDOW_DAYS = 14;
const TICK_MS = 60 * 60 * 1000;
const FIRST_TICK_DELAY_MS = 60 * 1000;

/** The single most urgent reminder that applies right now, or null. Only the latest applicable kind
 *  is ever due: a tenant first seen at 2 days left gets D3, not D7 and D3 together. */
export function dueReminderKind(expiresAt: Date, now: Date): ReminderKind | null {
  const expiresMs = expiresAt.getTime();
  if (Number.isNaN(expiresMs)) return null;
  if (now.getTime() > expiresMs) {
    return now.getTime() - expiresMs <= EXPIRED_REMINDER_WINDOW_DAYS * DAY_MS ? 'EXPIRED' : null;
  }
  const daysLeft = Math.ceil((expiresMs - now.getTime()) / DAY_MS);
  if (daysLeft <= 1) return 'D1';
  if (daysLeft <= 3) return 'D3';
  if (daysLeft <= 7) return 'D7';
  return null;
}

interface CandidateRow {
  tenant_id: string;
  display_name: string;
  contact_email: string | null;
  license_id: string;
  expires_at: string;
  status: 'ACTIVE' | 'REVOKED';
}

function reminderMail(kind: ReminderKind, pharmacy: string, expiresAt: Date) {
  const when = expiresAt.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
  const subject =
    kind === 'EXPIRED'
      ? `${pharmacy}: your ${SIGNUP_BRAND} subscription has expired`
      : `${pharmacy}: your ${SIGNUP_BRAND} subscription ends on ${when}`;
  const lead =
    kind === 'EXPIRED'
      ? `Your subscription expired on ${when}, so billing is paused.`
      : `Your subscription ends on ${when}.`;
  const how =
    'To renew, sign in and open Settings → Subscription. If your subscription has already expired, signing in takes you straight to the renewal screen. Pay by UPI, enter the transaction reference, and we extend your subscription once the payment is confirmed. Renewing before the end date keeps your remaining days.';
  return {
    subject,
    text: `${lead}\n\n${how}\n`,
    html: `<p>${lead}</p><p>${how}</p>`,
  };
}

export interface ReminderPassResult {
  sent: number;
  skipped: 'gate_closed' | null;
}

/**
 * One pass over every pharmacy. Idempotent: the (licence, kind) unique key is claimed BEFORE the
 * send, so two overlapping passes (or two API instances) cannot both email; a failed send releases
 * the claim so the next pass retries. While the platform email gate is closed nothing is claimed,
 * so reminders go out as soon as email is switched on.
 */
export async function runReminderPass(
  db: DbClient,
  mailer: RenewalMailer,
  log: FastifyBaseLogger,
  now: Date = new Date(),
): Promise<ReminderPassResult> {
  const gate = await mailer.canSend();
  if (!gate.send) {
    log.info({ reason: gate.reason }, 'License reminders skipped — platform email gate closed');
    return { sent: 0, skipped: 'gate_closed' };
  }

  const candidates = await db.all<CandidateRow>(
    `SELECT t.id AS tenant_id, t.display_name, t.contact_email, l.id AS license_id, l.expires_at, l.status
       FROM tenants t
       JOIN licenses l ON l.id = (
         SELECT id FROM licenses WHERE tenant_id = t.id ORDER BY issued_at DESC, created_at DESC, id DESC LIMIT 1
       )
      WHERE t.is_active = 1 AND t.is_system_tenant = 0`,
  );

  let sent = 0;
  for (const c of candidates) {
    if (c.status === 'REVOKED' || !c.contact_email) continue;
    const expiresAt = new Date(c.expires_at);
    const kind = dueReminderKind(expiresAt, now);
    if (!kind) continue;

    // Already paid and waiting on the vendor: a reminder would only be noise.
    const pending = await db.get<{ id: string }>(
      "SELECT id FROM license_renewal_requests WHERE tenant_id = ? AND status = 'PENDING' LIMIT 1",
      c.tenant_id,
    );
    if (pending) continue;

    const claimId = randomUUID();
    try {
      await db.run(
        'INSERT INTO license_reminders (id, tenant_id, license_id, kind, sent_to, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        claimId,
        c.tenant_id,
        c.license_id,
        kind,
        c.contact_email,
        now.toISOString(),
      );
    } catch (err) {
      if (isDuplicateKeyError(err, 'uq_license_reminders_license_kind')) continue;
      throw err;
    }

    const ok = await mailer.send({ to: c.contact_email, ...reminderMail(kind, c.display_name, expiresAt) });
    if (ok) {
      sent += 1;
    } else {
      await db.run('DELETE FROM license_reminders WHERE id = ?', claimId);
    }
  }
  return { sent, skipped: null };
}

/** Hourly pass, first one a minute after boot. Started from startServer() — never buildApp() — so
 *  tests don't spawn the timer (same rule as the daily report and the outbox drain). */
export function startLicenseReminderSchedule(db: DbClient, mailer: RenewalMailer, log: FastifyBaseLogger): NodeJS.Timeout {
  const run = () =>
    void runReminderPass(db, mailer, log)
      .then((r) => {
        if (r.sent > 0) log.info({ sent: r.sent }, 'License reminders sent');
      })
      .catch((err) => log.error({ err }, 'license reminder pass failed'));
  setTimeout(run, FIRST_TICK_DELAY_MS).unref();
  const timer = setInterval(run, TICK_MS);
  timer.unref();
  return timer;
}

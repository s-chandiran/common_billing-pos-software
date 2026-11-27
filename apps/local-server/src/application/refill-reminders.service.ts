import type { FastifyBaseLogger } from 'fastify';
import type { DbClient } from '../infrastructure/database/connection.js';
import { enqueue } from '../infrastructure/database/repositories/outbox.repository.js';
import { shopLocalClock } from '../infrastructure/database/repositories/reports.repository.js';
import { normalizePhone } from '../infrastructure/notifications/phone.js';
import type { WhatsappConfig } from '../infrastructure/notifications/channels/types.js';
import { getGroupResolved, getWhatsappConfig } from './integration-settings.service.js';
import { kick, type DispatcherDeps } from './notification-dispatcher.js';

/**
 * Monthly WhatsApp refill reminder.
 *
 * It ONLY enqueues rows into `notification_outbox` (template `refill_reminder`). Whether a row
 * is actually sent is the dispatcher's decision (NOTIFY_MODE gate, per-shop credentials,
 * opt-in re-check), so this pass is safe to run in sandbox mode: it produces rows that settle
 * to `skipped`.
 *
 * Idempotency: `event_key = refill:<customerId>:<YYYY-MM>` against the outbox's unique key
 * `(event_key, channel, recipient)`; `enqueue()` uses ON DUPLICATE KEY UPDATE id = id, so a
 * second pass, a second API instance or a restart is a harmless no-op.
 *
 * TENANT INVARIANT: every query carries `shop_id = ?`; `sale_items` is reached only through
 * `sales`, and `products` is joined on the sale's own shop.
 */

export const REFILL_TEMPLATE = 'refill_reminder';
const TICK_MS = 60_000;
const LOOKBACK_DAYS = 90;
const MAX_MEDICINES_LISTED = 5;
const MAX_MEDICINE_CHARS = 150;
export const REFILL_FALLBACK_MEDICINES = 'your regular medicines';

export const DEFAULT_REFILL_SEND_DAY = 25;
export const DEFAULT_REFILL_SEND_HOUR = 10;
export const DEFAULT_REFILL_SEND_MINUTE = 0;

export interface RefillLogger {
  info(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
  warn?(obj: unknown, msg?: string): void;
}

/**
 * Pure. Before the send day: not due. On the send day: due from the send time (hour:minute).
 * After the send day: due immediately, so a server that was down on the 25th catches up on its
 * next pass. `clock.date` is shop-local `YYYY-MM-DD`; a missing minute (on either side) is 0.
 */
export function refillDue(
  clock: { date: string; hour: number; minute?: number },
  sendDay: number,
  sendHour: number,
  sendMinute = 0,
): boolean {
  const day = Number(clock.date.slice(8, 10));
  if (day < sendDay) return false;
  if (day === sendDay) {
    return clock.hour * 60 + (clock.minute ?? 0) >= sendHour * 60 + sendMinute;
  }
  return true;
}

/** `2026-11-25` -> `2026-11`. The dedupe period. */
export function refillPeriod(date: string): string {
  return date.slice(0, 7);
}

/**
 * At most five names AND at most `MAX_MEDICINE_CHARS` characters in total, then "and more", so
 * the single template variable can never overflow Meta's parameter limit. A single name longer
 * than the budget is cut with an ellipsis.
 */
export function formatMedicineList(names: string[]): string {
  const unique = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  if (unique.length === 0) return REFILL_FALLBACK_MEDICINES;

  const shown: string[] = [];
  let length = 0;
  for (const name of unique) {
    if (shown.length >= MAX_MEDICINES_LISTED) break;
    const next = length + (shown.length > 0 ? 2 : 0) + name.length;
    if (next > MAX_MEDICINE_CHARS) {
      if (shown.length === 0) shown.push(`${name.slice(0, MAX_MEDICINE_CHARS - 1)}…`);
      break;
    }
    shown.push(name);
    length = next;
  }
  return shown.length < unique.length ? `${shown.join(', ')} and more` : shown.join(', ');
}

/** What is missing before a refill message could possibly be sent. Empty = ready. */
export function refillConfigIssues(config: WhatsappConfig): string[] {
  const issues: string[] = [];
  if (!config.enabled) issues.push('WhatsApp is not enabled.');
  if (!config.phone_number_id) issues.push('Phone number ID is missing.');
  if (!config.access_token) issues.push('Access token is missing.');
  if (!config.refill_template_name) issues.push('Refill template name is missing.');
  if (!config.template_lang) issues.push('Template language is missing.');
  return issues;
}

interface RefillPolicy {
  enabled: boolean;
  sendDay: number;
  sendHour: number;
  sendMinute: number;
}

async function getRefillPolicy(db: DbClient, shopId: string): Promise<RefillPolicy> {
  const resolved = await getGroupResolved(db, shopId, 'notifications');
  const day = Number(resolved.refill_send_day);
  const hour = Number(resolved.refill_send_hour);
  const minute = Number(resolved.refill_send_minute);
  return {
    enabled: resolved.refill_enabled === true,
    sendDay: Number.isInteger(day) && day >= 1 && day <= 28 ? day : DEFAULT_REFILL_SEND_DAY,
    sendHour: Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : DEFAULT_REFILL_SEND_HOUR,
    sendMinute:
      Number.isInteger(minute) && minute >= 0 && minute <= 59 ? minute : DEFAULT_REFILL_SEND_MINUTE,
  };
}

/** Net-positive pharmacy products per customer from COMPLETED, shop-scoped sales. */
async function loadMedicinesByCustomer(
  db: DbClient,
  shopId: string,
  sinceIso: string,
): Promise<Map<string, string[]>> {
  const rows = await db.all<{ customer_id: string; name: string; net: number | string }>(
    `SELECT s.customer_id, p.name, SUM(si.quantity - COALESCE(r.returned, 0)) AS net
       FROM sales s
       JOIN sale_items si ON si.sale_id = s.id
       JOIN products p ON p.id = si.product_id AND p.shop_id = s.shop_id
       LEFT JOIN (
         SELECT sale_item_id, SUM(quantity) AS returned FROM sale_return_items GROUP BY sale_item_id
       ) r ON r.sale_item_id = si.id
      WHERE s.shop_id = ? AND s.status = 'COMPLETED' AND s.customer_id IS NOT NULL
        AND s.created_at >= ? AND p.is_pharmacy = 1
      GROUP BY s.customer_id, p.id, p.name
     HAVING net > 0
      ORDER BY s.customer_id, p.name`,
    shopId,
    sinceIso,
  );
  const byCustomer = new Map<string, string[]>();
  for (const row of rows) {
    if (Number(row.net) <= 0) continue;
    const list = byCustomer.get(row.customer_id) ?? [];
    list.push(row.name);
    byCustomer.set(row.customer_id, list);
  }
  return byCustomer;
}

export interface RefillCandidate {
  id: string;
  name: string;
  /** E.164, already validated by normalizePhone(). */
  phone: string;
  medicines: string;
  /** The automatic monthly reminder for this month has already been delivered. */
  autoSentThisMonth: boolean;
}

/**
 * Active, opted-in customers of ONE shop with a valid phone, plus the same medicine text the
 * automatic reminder uses (90 days, completed, net of returns, capped, fallback). Backs the
 * manual click-to-chat list on the Customers screen. Independent of `refill_enabled` and of
 * any Cloud API credentials: consent and a valid phone are all it needs.
 */
export async function listRefillCandidates(
  db: DbClient,
  shopId: string,
  now = new Date(),
): Promise<RefillCandidate[]> {
  const customers = await db.all<{ id: string; name: string; phone: string | null }>(
    `SELECT id, name, phone FROM customers
      WHERE shop_id = ? AND is_active = 1 AND refill_opt_in = 1 AND phone IS NOT NULL
      ORDER BY name`,
    shopId,
  );
  if (customers.length === 0) return [];

  const since = new Date(now.getTime() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const medicines = await loadMedicinesByCustomer(db, shopId, since);
  const period = refillPeriod(shopLocalClock(now).date);
  const sentRows = await db.all<{ event_key: string }>(
    `SELECT event_key FROM notification_outbox
      WHERE shop_id = ? AND template = ? AND status = 'sent' AND event_key LIKE ?`,
    shopId,
    REFILL_TEMPLATE,
    `refill:%:${period}`,
  );
  const sent = new Set(sentRows.map((r) => r.event_key));

  const result: RefillCandidate[] = [];
  for (const customer of customers) {
    const phone = normalizePhone(customer.phone);
    if (!phone) continue;
    result.push({
      id: customer.id,
      name: customer.name,
      phone,
      medicines: formatMedicineList(medicines.get(customer.id) ?? []),
      autoSentThisMonth: sent.has(`refill:${customer.id}:${period}`),
    });
  }
  return result;
}

export interface ShopPassResult {
  enqueued: number;
  skipped: string | null;
}

/** Last scheduler pass per shop, in memory (resets on restart, per process). Shown on the
 *  status panel so "nothing happened" can be told apart from "the scheduler never ran". */
const lastRunByShop = new Map<string, { at: string; outcome: string; enqueued: number }>();

/** One pharmacy, one pass. Returns how many new outbox rows were created. */
export async function enqueueRefillsForShop(
  db: DbClient,
  shopId: string,
  clock: { date: string; hour: number; minute?: number },
  now: Date,
  log: RefillLogger,
): Promise<ShopPassResult> {
  const policy = await getRefillPolicy(db, shopId);
  if (!policy.enabled) return { enqueued: 0, skipped: 'refill_disabled' };
  if (!refillDue(clock, policy.sendDay, policy.sendHour, policy.sendMinute)) {
    return { enqueued: 0, skipped: 'not_due' };
  }

  const config = await getWhatsappConfig(db, shopId);
  const issues = refillConfigIssues(config);
  if (issues.length > 0) {
    log.error({ shopId, issues }, 'refill reminders enabled but WhatsApp is not configured');
    return { enqueued: 0, skipped: `incomplete_config: ${issues.join(' ')}` };
  }

  const customers = await db.all<{ id: string; name: string; phone: string | null }>(
    `SELECT id, name, phone FROM customers
      WHERE shop_id = ? AND is_active = 1 AND refill_opt_in = 1 AND phone IS NOT NULL`,
    shopId,
  );
  if (customers.length === 0) return { enqueued: 0, skipped: null };

  const period = refillPeriod(clock.date);
  // Cheap early exit: once every opted-in customer has this month's row, the per-minute tick must
  // not rerun the 90-day sales join. Customers without a valid phone are never enqueued, so they
  // are excluded from the expected count.
  const expected = customers.filter((c) => normalizePhone(c.phone)).length;
  const existing = await db.get<{ n: number | string }>(
    `SELECT COUNT(DISTINCT event_key) AS n FROM notification_outbox
      WHERE shop_id = ? AND template = ? AND event_key LIKE ?`,
    shopId,
    REFILL_TEMPLATE,
    `refill:%:${period}`,
  );
  if (Number(existing?.n ?? 0) >= expected) return { enqueued: 0, skipped: null };

  const since = new Date(now.getTime() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const medicines = await loadMedicinesByCustomer(db, shopId, since);

  let enqueued = 0;
  for (const customer of customers) {
    const recipient = normalizePhone(customer.phone);
    if (!recipient) continue;
    const eventKey = `refill:${customer.id}:${period}`;
    // One reminder per customer per calendar month, even if their phone changed since the
    // first row: the outbox unique key includes the recipient, so check by event_key alone.
    const already = await db.get<{ id: number }>(
      'SELECT id FROM notification_outbox WHERE shop_id = ? AND event_key = ? LIMIT 1',
      shopId,
      eventKey,
    );
    if (already) continue;
    await enqueue(db, {
      shopId,
      channel: 'whatsapp',
      eventKey,
      template: REFILL_TEMPLATE,
      recipient,
      payload: {
        customerId: customer.id,
        customerName: customer.name,
        medicines: formatMedicineList(medicines.get(customer.id) ?? []),
        period,
      },
      saleId: null,
      invoiceNumber: null,
    });
    enqueued += 1;
  }
  return { enqueued, skipped: null };
}

/** All pharmacies with refill enabled. Returns the total offered to the outbox. */
export async function runRefillPass(
  db: DbClient,
  log: RefillLogger,
  now = new Date(),
): Promise<number> {
  const shops = await db.all<{ shop_id: string }>(
    `SELECT DISTINCT shop_id FROM app_settings
      WHERE setting_key = 'notifications.refill_enabled' AND value_text = 'true'`,
  );
  const clock = shopLocalClock(now);
  let total = 0;
  for (const shop of shops) {
    try {
      const result = await enqueueRefillsForShop(db, shop.shop_id, clock, now, log);
      total += result.enqueued;
      lastRunByShop.set(shop.shop_id, {
        at: now.toISOString(),
        outcome: result.skipped ?? 'ran',
        enqueued: result.enqueued,
      });
    } catch (err) {
      lastRunByShop.set(shop.shop_id, { at: now.toISOString(), outcome: 'error', enqueued: 0 });
      // One pharmacy's failure must not stop the others.
      log.error({ err, shopId: shop.shop_id }, 'refill reminder pass failed for shop');
    }
  }
  return total;
}

/**
 * Minute tick. Started from startServer() only — never buildApp() — so tests don't spawn the
 * timer. Runs in sandbox and live: it only enqueues; the dispatcher gates real delivery.
 */
export function startRefillReminderSchedule(
  db: DbClient,
  log: FastifyBaseLogger,
  dispatcherDeps: DispatcherDeps,
): NodeJS.Timeout {
  const run = () =>
    void runRefillPass(db, log)
      .then((count) => {
        if (count > 0) kick(dispatcherDeps);
      })
      .catch((err) => log.error({ err }, 'refill reminder tick failed'));
  const timer = setInterval(run, TICK_MS);
  timer.unref();
  return timer;
}

export interface RefillStatusRow {
  id: number;
  status: string;
  recipient: string;
  customerName: string;
  period: string;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
}

export interface RefillStatus {
  counts: Record<'pending' | 'sending' | 'sent' | 'failed' | 'skipped', number>;
  recent: RefillStatusRow[];
  configIssues: string[];
  /** Last scheduler pass for this shop since the API process started; null if none yet. */
  lastRun: { at: string; outcome: string; enqueued: number } | null;
}

/** Shop-scoped snapshot for the Settings screen: counts by status plus the latest 50 rows. */
export async function getRefillStatus(db: DbClient, shopId: string): Promise<RefillStatus> {
  const countRows = await db.all<{ status: string; n: number | string }>(
    `SELECT status, COUNT(*) AS n FROM notification_outbox
      WHERE shop_id = ? AND template = ? GROUP BY status`,
    shopId,
    REFILL_TEMPLATE,
  );
  const counts = { pending: 0, sending: 0, sent: 0, failed: 0, skipped: 0 };
  for (const row of countRows) {
    if (row.status in counts) counts[row.status as keyof typeof counts] = Number(row.n);
  }

  const rows = await db.all<{
    id: number;
    status: string;
    recipient: string;
    payload: unknown;
    last_error: string | null;
    created_at: unknown;
    sent_at: unknown;
  }>(
    `SELECT id, status, recipient, payload, last_error, created_at, sent_at
       FROM notification_outbox
      WHERE shop_id = ? AND template = ?
      ORDER BY id DESC LIMIT 50`,
    shopId,
    REFILL_TEMPLATE,
  );

  const recent = rows.map((row): RefillStatusRow => {
    const payload = (typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload) as {
      customerName?: string;
      period?: string;
    };
    return {
      id: row.id,
      status: row.status,
      recipient: row.recipient,
      customerName: payload.customerName ?? '',
      period: payload.period ?? '',
      lastError: row.last_error,
      createdAt: new Date(row.created_at as string).toISOString(),
      sentAt: row.sent_at ? new Date(row.sent_at as string).toISOString() : null,
    };
  });

  const policy = await getRefillPolicy(db, shopId);
  const configIssues = policy.enabled ? refillConfigIssues(await getWhatsappConfig(db, shopId)) : [];
  return { counts, recent, configIssues, lastRun: lastRunByShop.get(shopId) ?? null };
}

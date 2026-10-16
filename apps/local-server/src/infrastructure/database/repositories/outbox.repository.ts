import { randomUUID } from 'node:crypto';
import type { DbClient } from '../connection.js';

/**
 * `notification_outbox` access. The table is the whole durable-delivery mechanism —
 * there is no broker and no job runner in this app.
 *
 * TENANT INVARIANT: every row carries `shop_id`, and `shop_id` is what decides whose
 * WhatsApp credentials send the message. `claimBatch()` is the one function that reads
 * across shops (a single worker drains every pharmacy), and it returns `shop_id` on
 * each row so the dispatcher resolves configuration per row. Nothing downstream may
 * fall back to a global.
 */

export type OutboxChannel = 'whatsapp' | 'sms' | 'email';
export type OutboxStatus = 'pending' | 'sending' | 'sent' | 'failed' | 'skipped';

export interface EnqueueRow {
  shopId: string;
  channel: OutboxChannel;
  /** Idempotency key, e.g. `sale.completed:<saleId>:customer`. */
  eventKey: string;
  template: string;
  /** E.164, from normalizePhone(). */
  recipient: string;
  /** Template variables only — never secrets, never presentation strings. */
  payload: unknown;
  saleId: string | null;
  invoiceNumber: string | null;
}

export interface ClaimedRow {
  id: number;
  shop_id: string;
  channel: OutboxChannel;
  event_key: string;
  template: string;
  recipient: string;
  payload: string;
  status: OutboxStatus;
  attempts: number;
  sale_id: string | null;
  invoice_number: string | null;
}

/**
 * Takes the CALLER'S transaction client so the row commits or rolls back with the sale
 * that produced it. A rolled-back sale therefore leaves no message behind.
 *
 * `ON DUPLICATE KEY UPDATE id = id` rather than `INSERT IGNORE`: this is a precise
 * no-op on exactly one condition — the unique event key already exists, i.e. a replayed
 * clientTransactionId. `INSERT IGNORE` would also swallow truncation, bad-date and FK
 * problems, which must still error and roll the sale back.
 */
export async function enqueue(tx: DbClient, row: EnqueueRow): Promise<void> {
  await tx.run(
    `INSERT INTO notification_outbox
       (shop_id, channel, event_key, template, recipient, payload, sale_id, invoice_number)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE id = id`,
    row.shopId,
    row.channel,
    row.eventKey,
    row.template,
    row.recipient,
    JSON.stringify(row.payload),
    row.saleId,
    row.invoiceNumber,
  );
}

/**
 * Atomically claims up to `limit` due rows and returns exactly those rows.
 *
 * The claim token is generated PER INVOCATION, not per process: the follow-up SELECT
 * therefore cannot pick up rows claimed by an overlapping drain or by another process.
 * `${pid}:` is prefixed purely so `locked_by` is readable during incident triage.
 *
 * `attempts` is incremented AT CLAIM TIME, not on failure. A process that dies
 * mid-send has already burned an attempt, so a poison row cannot loop forever.
 */
export async function claimBatch(db: DbClient, limit = 10): Promise<ClaimedRow[]> {
  const claimToken = `${process.pid}:${randomUUID()}`.slice(0, 64);
  const { changes } = await db.run(
    `UPDATE notification_outbox
        SET status = 'sending', locked_by = ?, locked_at = UTC_TIMESTAMP(), attempts = attempts + 1
      WHERE status = 'pending' AND next_attempt_at <= UTC_TIMESTAMP()
      ORDER BY id
      LIMIT ?`,
    claimToken,
    limit,
  );
  if (changes === 0) return [];

  const rows = await db.all<ClaimedRow>(
    `SELECT id, shop_id, channel, event_key, template, recipient, payload, status, attempts,
            sale_id, invoice_number
       FROM notification_outbox
      WHERE locked_by = ? AND status = 'sending'
      ORDER BY id`,
    claimToken,
  );
  // `payload` is a MySQL JSON column, which mysql2 returns already parsed (an object), not
  // the string ClaimedRow promises — the dispatcher's JSON.parse() then threw
  // `"[object Object]" is not valid JSON` and no invoice message was ever delivered.
  // Re-serialise here so the contract holds for every caller.
  return rows.map((row) => ({
    ...row,
    payload: typeof row.payload === 'string' ? row.payload : JSON.stringify(row.payload),
  }));
}

export async function markSent(
  db: DbClient,
  id: number,
  provider: string,
  providerMessageId: string | null,
): Promise<void> {
  await db.run(
    `UPDATE notification_outbox
        SET status = 'sent', provider = ?, provider_message_id = ?, last_error = NULL,
            sent_at = UTC_TIMESTAMP(), locked_by = NULL, locked_at = NULL
      WHERE id = ?`,
    provider,
    providerMessageId,
    id,
  );
}

export async function markRetry(
  db: DbClient,
  id: number,
  error: string,
  nextAttemptAt: Date,
): Promise<void> {
  await db.run(
    `UPDATE notification_outbox
        SET status = 'pending', last_error = ?, next_attempt_at = ?,
            locked_by = NULL, locked_at = NULL
      WHERE id = ?`,
    error,
    nextAttemptAt,
    id,
  );
}

export async function markFailed(db: DbClient, id: number, error: string): Promise<void> {
  await db.run(
    `UPDATE notification_outbox
        SET status = 'failed', last_error = ?, locked_by = NULL, locked_at = NULL
      WHERE id = ?`,
    error,
    id,
  );
}

export async function markSkipped(db: DbClient, id: number, reason: string): Promise<void> {
  await db.run(
    `UPDATE notification_outbox
        SET status = 'skipped', last_error = ?, locked_by = NULL, locked_at = NULL
      WHERE id = ?`,
    reason,
    id,
  );
}

/**
 * Rows stuck in `sending` because the process died mid-delivery. Five minutes is well
 * past the provider's own 20s request timeout, so a live send is never reclaimed under
 * itself. This is the mechanism behind the documented at-least-once behaviour: Meta may
 * already have accepted a message whose `markSent` never ran.
 */
export async function reclaimStale(db: DbClient, olderThanMinutes = 5): Promise<number> {
  const { changes } = await db.run(
    `UPDATE notification_outbox
        SET status = 'pending', locked_by = NULL, locked_at = NULL
      WHERE status = 'sending'
        AND locked_at IS NOT NULL
        AND locked_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? MINUTE)`,
    olderThanMinutes,
  );
  return changes;
}

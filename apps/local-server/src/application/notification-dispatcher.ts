import type { DbClient } from '../infrastructure/database/connection.js';
import { writeAuditLog } from '../infrastructure/database/audit-log.js';
import {
  claimBatch,
  markFailed,
  markRetry,
  markSent,
  markSkipped,
  reclaimStale,
  type ClaimedRow,
} from '../infrastructure/database/repositories/outbox.repository.js';
import { getProvider, notifyMode, shouldSend } from '../infrastructure/notifications/channels/index.js';
import type {
  NotificationProvider,
  WhatsappConfig,
} from '../infrastructure/notifications/channels/types.js';
import {
  invoiceMessageFormat,
  invoiceTemplateParams,
  templateShopName,
} from '../infrastructure/notifications/channels/whatsapp-meta-cloud.js';
import { normalizePhone } from '../infrastructure/notifications/phone.js';
import { buildInvoicePdf } from '../infrastructure/pdf/invoice-pdf.js';
import { getGroupResolved, getWhatsappConfig } from './integration-settings.service.js';
import { getShopSettings } from './settings.service.js';
import { recordAccepted, type DeliverySource } from './whatsapp-delivery-status.service.js';
import type { InvoiceView } from './invoice-view.service.js';

/**
 * Drains `notification_outbox`. In-process, dependency-free, and deliberately outside
 * every business transaction.
 *
 * Two invariants govern this file:
 *
 *  1. Nothing here can affect a sale. `kick()` runs post-commit, is never awaited, and
 *     swallows its own errors. A provider outage delays a message; it never fails a bill.
 *  2. Configuration is resolved from the CLAIMED ROW'S `shop_id`, never from a global or
 *     the environment. Pharmacy A's credentials cannot send Pharmacy B's bill.
 */

const BACKOFF_SECONDS = [60, 300, 1800, 7200];

/** Starts Meta delivery tracking for an accepted message. Swallowed: the message already left. */
async function recordDeliveryRow(
  db: DbClient,
  row: ClaimedRow,
  source: DeliverySource,
  providerMessageId: string | null,
): Promise<void> {
  try {
    await recordAccepted(db, {
      shopId: row.shop_id,
      providerMessageId,
      source,
      outboxId: row.id,
      recipient: row.recipient,
    });
  } catch {
    // A missing status row only means "no delivery report"; the outbox row is already 'sent'.
  }
}
const MAX_ATTEMPTS = 5;
const DRAIN_INTERVAL_MS = 60_000;
const BATCH_SIZE = 10;

export interface DispatcherLogger {
  info(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
}

export interface DispatcherDeps {
  db: DbClient;
  log: DispatcherLogger;
  /** Shop-scoped bill loader — the same one the print/PDF routes use. */
  loadInvoiceView(shopId: string, saleId: string): Promise<InvoiceView>;
  /** Test seam only: replaces the provider registry lookup so the failure matrix
   *  (500 / 429 / timeout / 4xx) can be exercised without touching the network.
   *  Production never passes this. */
  resolveProvider?: ((channel: string, providerId: string | null) => NotificationProvider) | undefined;
}

/** The stored event payload. Structured values only: no currency strings, no shop
 *  name -- presentation and anything readable from the shop's own row are resolved at
 *  send time, so a template change does not need a data migration. */
interface InvoicePayload {
  invoiceNumber?: string;
  totalPaise?: number;
}

let draining = false;

/**
 * Fire-and-forget. Called POST-COMMIT only, and never awaited: a slow or dead Graph API
 * must not add a millisecond to the Charge button. The `draining` guard keeps a burst of
 * sales from starting N overlapping drains.
 */
export function kick(deps: DispatcherDeps): void {
  if (draining) return;
  setImmediate(() => {
    void drain(deps).catch((err) => {
      deps.log.error({ err }, 'notification_outbox drain failed');
    });
  });
}

export async function drain(deps: DispatcherDeps): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    const rows = await claimBatch(deps.db, BATCH_SIZE);
    for (const row of rows) {
      await deliver(deps, row);
    }
  } finally {
    draining = false;
  }
}

async function deliver(deps: DispatcherDeps, row: ClaimedRow): Promise<void> {
  // Per-row, per-shop. This line is the tenant boundary for the whole send path.
  const config = await getWhatsappConfig(deps.db, row.shop_id);

  const gate = shouldSend(config);
  if (!gate.send) {
    await markSkipped(deps.db, row.id, gate.reason ?? 'not_sending');
    return;
  }

  // The monthly refill reminder has its own policy, template and consent re-check; it never
  // touches the invoice path below.
  if (row.template === REFILL_TEMPLATE_KEY) {
    await deliverRefill(deps, row, config);
    return;
  }

  // Event-level policy, evaluated HERE rather than at enqueue time: the sale transaction
  // may not read configuration, so the row is always written and the decision to send is
  // taken later. A skipped row therefore still records that the bill happened.
  const policy = await getGroupResolved(deps.db, row.shop_id, 'notifications');
  const parsedPayload = JSON.parse(row.payload) as InvoicePayload;
  if (policy.on_sale_completed !== true) {
    await markSkipped(deps.db, row.id, 'event_disabled');
    return;
  }
  const minTotalPaise = Number(policy.min_total_paise ?? 0);
  if ((parsedPayload.totalPaise ?? 0) < minTotalPaise) {
    await markSkipped(deps.db, row.id, `below_min_total:${minTotalPaise}`);
    return;
  }

  const provider = (deps.resolveProvider ?? getProvider)(row.channel, config.provider);
  const verified = provider.verify(config);
  if (!verified.ok) {
    await markSkipped(deps.db, row.id, `incomplete_config: ${verified.detail ?? 'unknown'}`);
    return;
  }

  // Flips the instant the provider accepts the message. Past that point the customer
  // has been messaged, and no bookkeeping failure may put the row back on the retry path.
  let sendAccepted = false;

  try {
    const payload = parsedPayload;

    const format = invoiceMessageFormat(config.message_format);
    // Loaded once for both the PDF and the savings figure.
    const view =
      row.sale_id && (config.attach_pdf || format === 'savings')
        ? await deps.loadInvoiceView(row.shop_id, row.sale_id)
        : null;

    let mediaId: string | null = null;
    if (config.attach_pdf && view) {
      // Regenerated at send time rather than stored: a COMPLETED sale is immutable, so
      // the bytes are identical, and no PDFs are parked in the database.
      mediaId = await provider.uploadPdf(
        await buildInvoicePdf(view),
        `${row.invoice_number ?? 'invoice'}.pdf`,
        config,
      );
    }

    // Shop-scoped, and deliberately not from the payload: the pharmacy may have been
    // renamed since the bill was rung up, and the message should carry today's name.
    const shopName = templateShopName((await getShopSettings(deps.db, row.shop_id))?.name);

    const result = await provider.send(
      {
        to: row.recipient,
        mediaId,
        filename: `${row.invoice_number ?? 'invoice'}.pdf`,
        // Presentation is applied here, at the edge — the stored payload keeps integer
        // paise. Savings matches the printed bill: MRP total minus bill total.
        bodyParams: invoiceTemplateParams(format, {
          shopName,
          invoiceNumber: payload.invoiceNumber ?? row.invoice_number ?? '',
          totalPaise: payload.totalPaise ?? 0,
          savingsPaise: view ? view.totals.mrpTotalPaise - view.totals.totalPaise : 0,
        }),
      },
      config,
    );
    sendAccepted = true;

    await markSent(deps.db, row.id, provider.id, result.providerMessageId);
    await recordDeliveryRow(deps.db, row, 'bill', result.providerMessageId);
    try {
      await writeAuditLog(deps.db, {
        shopId: row.shop_id,
        userId: null,
        action: 'NOTIFICATION_SENT',
        entityType: 'sale',
        entityId: row.sale_id,
        // `attempt` and `outboxId` are what make a duplicate customer message
        // diagnosable: two NOTIFICATION_SENT rows for one outboxId, different attempts.
        metadata: {
          channel: row.channel,
          provider: provider.id,
          outboxId: row.id,
          attempt: row.attempts,
          providerMessageId: result.providerMessageId,
        },
      });
    } catch (auditErr) {
      deps.log.error(
        { err: auditErr, outboxId: row.id },
        'notification audit write failed after a successful send',
      );
    }
  } catch (err) {
    // Belt and suspenders on the same rule as the inner catch: anything thrown after the
    // provider accepted is a bookkeeping problem, not a reason to message the customer
    // twice. The row stays `sending`, and only the 5-minute reclaim can touch it again —
    // the already-documented at-least-once case, not a fresh send.
    if (sendAccepted) {
      deps.log.error(
        { err, outboxId: row.id },
        'post-send bookkeeping failed; the message was already delivered',
      );
      return;
    }

    const message = String((err as Error).message ?? err).slice(0, 500);
    const retryable = (err as { retryable?: boolean }).retryable === true;

    if (!retryable || row.attempts >= MAX_ATTEMPTS) {
      await markFailed(deps.db, row.id, message);
      try {
        await writeAuditLog(deps.db, {
          shopId: row.shop_id,
          userId: null,
          action: 'NOTIFICATION_FAILED',
          entityType: 'sale',
          entityId: row.sale_id,
          metadata: {
            channel: row.channel,
            provider: provider.id,
            outboxId: row.id,
            attempt: row.attempts,
            retryable,
            error: message,
          },
        });
      } catch (auditErr) {
        deps.log.error({ err: auditErr, outboxId: row.id }, 'notification audit write failed');
      }
      return;
    }

    const delaySeconds =
      BACKOFF_SECONDS[Math.min(row.attempts - 1, BACKOFF_SECONDS.length - 1)] ?? 60;
    await markRetry(deps.db, row.id, message, new Date(Date.now() + delaySeconds * 1000));
  }
}

/** Matches REFILL_TEMPLATE in refill-reminders.service.ts (not imported: that file imports this one). */
const REFILL_TEMPLATE_KEY = 'refill_reminder';

interface RefillPayload {
  customerId?: string;
  customerName?: string;
  medicines?: string;
}

/**
 * Monthly refill reminder. Everything that can change between enqueue and send is re-checked
 * here: the shop's refill switch, and that the customer is still active, still opted in and
 * still has the same valid phone. A failed check settles the row as `skipped`, never `failed`.
 * Body parameters (frozen contract): {{1}} shop name, {{2}} customer name — exactly two.
 * The medicine list stays in the payload (and in the manual click-to-chat text) but is NOT
 * sent: Meta rejects a parameter count that differs from the approved template.
 */
async function deliverRefill(
  deps: DispatcherDeps,
  row: ClaimedRow,
  config: WhatsappConfig,
): Promise<void> {
  const policy = await getGroupResolved(deps.db, row.shop_id, 'notifications');
  if (policy.refill_enabled !== true) {
    await markSkipped(deps.db, row.id, 'refill_disabled');
    return;
  }
  if (!config.refill_template_name) {
    await markSkipped(deps.db, row.id, 'incomplete_config: refill_template_name is required.');
    return;
  }

  const payload = JSON.parse(row.payload) as RefillPayload;
  const customer = payload.customerId
    ? await deps.db.get<{ name: string; phone: string | null; is_active: number; refill_opt_in: number }>(
        'SELECT name, phone, is_active, refill_opt_in FROM customers WHERE shop_id = ? AND id = ?',
        row.shop_id,
        payload.customerId,
      )
    : undefined;
  if (!customer || Number(customer.is_active) !== 1 || Number(customer.refill_opt_in) !== 1) {
    await markSkipped(deps.db, row.id, 'not_opted_in');
    return;
  }
  if (normalizePhone(customer.phone) !== row.recipient) {
    await markSkipped(deps.db, row.id, 'phone_changed_or_invalid');
    return;
  }

  // The provider's verify() demands `template_name`; for this message that is the refill one.
  const refillConfig: WhatsappConfig = { ...config, template_name: config.refill_template_name };
  const provider = (deps.resolveProvider ?? getProvider)(row.channel, config.provider);
  const verified = provider.verify(refillConfig);
  if (!verified.ok) {
    await markSkipped(deps.db, row.id, `incomplete_config: ${verified.detail ?? 'unknown'}`);
    return;
  }

  let sendAccepted = false;
  try {
    const shopName = templateShopName((await getShopSettings(deps.db, row.shop_id))?.name);
    const result = await provider.send(
      {
        to: row.recipient,
        mediaId: null,
        filename: 'refill-reminder',
        templateName: config.refill_template_name,
        bodyParams: [shopName, customer.name || payload.customerName || 'Customer'],
      },
      refillConfig,
    );
    sendAccepted = true;
    await markSent(deps.db, row.id, provider.id, result.providerMessageId);
    await recordDeliveryRow(deps.db, row, 'refill', result.providerMessageId);
    try {
      await writeAuditLog(deps.db, {
        shopId: row.shop_id,
        userId: null,
        action: 'NOTIFICATION_SENT',
        entityType: 'customer',
        entityId: payload.customerId ?? null,
        metadata: {
          channel: row.channel,
          template: row.template,
          provider: provider.id,
          outboxId: row.id,
          attempt: row.attempts,
          providerMessageId: result.providerMessageId,
        },
      });
    } catch (auditErr) {
      deps.log.error({ err: auditErr, outboxId: row.id }, 'refill audit write failed after send');
    }
  } catch (err) {
    if (sendAccepted) {
      deps.log.error({ err, outboxId: row.id }, 'post-send bookkeeping failed; message delivered');
      return;
    }
    const message = String((err as Error).message ?? err).slice(0, 500);
    const retryable = (err as { retryable?: boolean }).retryable === true;
    if (!retryable || row.attempts >= MAX_ATTEMPTS) {
      await markFailed(deps.db, row.id, message);
      try {
        await writeAuditLog(deps.db, {
          shopId: row.shop_id,
          userId: null,
          action: 'NOTIFICATION_FAILED',
          entityType: 'customer',
          entityId: payload.customerId ?? null,
          metadata: {
            channel: row.channel,
            template: row.template,
            provider: provider.id,
            outboxId: row.id,
            attempt: row.attempts,
            retryable,
            error: message,
          },
        });
      } catch (auditErr) {
        deps.log.error({ err: auditErr, outboxId: row.id }, 'refill audit write failed');
      }
      return;
    }
    const delaySeconds =
      BACKOFF_SECONDS[Math.min(row.attempts - 1, BACKOFF_SECONDS.length - 1)] ?? 60;
    await markRetry(deps.db, row.id, message, new Date(Date.now() + delaySeconds * 1000));
  }
}

/**
 * Reclaim anything a previous process left mid-flight, drain once, then poll.
 *
 * Call this ONLY from the server entrypoint — never from buildApp() — so Vitest never
 * spawns a timer. The interval is `.unref()`d so it cannot hold the process open.
 */
export function startBackgroundDrain(deps: DispatcherDeps): NodeJS.Timeout {
  deps.log.info(
    { mode: notifyMode() },
    `WhatsApp notifications: ${notifyMode().toUpperCase()}`,
  );

  void reclaimStale(deps.db)
    .then((reclaimed) => {
      if (reclaimed > 0) {
        deps.log.info({ reclaimed }, 'notification_outbox rows reclaimed from a previous run');
      }
      kick(deps);
    })
    .catch((err) => deps.log.error({ err }, 'notification_outbox reclaim failed'));

  const timer = setInterval(() => {
    void reclaimStale(deps.db)
      .then(() => drain(deps))
      .catch((err) => deps.log.error({ err }, 'notification_outbox drain failed'));
  }, DRAIN_INTERVAL_MS);

  timer.unref();
  return timer;
}

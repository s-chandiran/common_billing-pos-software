import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DbClient } from '../infrastructure/database/connection.js';
import { getGroupResolved, setGroup } from './integration-settings.service.js';

/**
 * WhatsApp delivery status from Meta's webhook (docs/domain/whatsapp-delivery-status.md).
 *
 * A send writes an 'accepted' row; Meta's webhook later moves it to sent/delivered/read/failed.
 * TENANT INVARIANT: the shop comes from the webhook URL, the signature is checked with THAT
 * shop's App Secret before the body is read, the body's phone_number_id must be that shop's,
 * and every UPDATE is `WHERE shop_id = ? AND provider_message_id = ?`. One pharmacy's secret can
 * therefore never change another pharmacy's rows.
 */

export type DeliverySource = 'bill' | 'refill' | 'test';
export type DeliveryStatus = 'accepted' | 'sent' | 'delivered' | 'read' | 'failed';

export interface DeliveryStatusRow {
  providerMessageId: string;
  source: DeliverySource;
  recipient: string;
  status: DeliveryStatus;
  errorCode: number | null;
  errorTitle: string | null;
  errorHint: string | null;
  statusAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StatusEvent {
  phoneNumberId: string | null;
  messageId: string;
  status: Exclude<DeliveryStatus, 'accepted'>;
  statusAt: string | null;
  errorCode: number | null;
  errorTitle: string | null;
}

/** R5: which current statuses a new status may replace. Nothing replaces read or failed. */
const REPLACES: Record<StatusEvent['status'], DeliveryStatus[]> = {
  sent: ['accepted'],
  delivered: ['accepted', 'sent'],
  read: ['accepted', 'sent', 'delivered'],
  failed: ['accepted', 'sent'],
};

const ERROR_HINTS: Record<number, string> = {
  131042: 'Add a payment method in WhatsApp Manager (billing problem).',
  131026: "This number can't receive WhatsApp messages (not on WhatsApp, or an old app).",
  131030: "Add this number to the test number's allowed list in Meta API Setup.",
  131047: 'More than 24 hours since the customer last replied — only templates can be sent.',
  131049: 'Meta held this message back to protect the customer experience. Try later.',
  131051: 'Unsupported message type.',
  131053: 'The PDF could not be uploaded or sent.',
  132000: "The template's variables do not match the approved template.",
  132001: 'Template name or language does not match an approved template in Meta.',
  130472: "The customer's number is part of a Meta experiment and was not sent.",
};

export function errorHint(code: number | null): string | null {
  return code == null ? null : (ERROR_HINTS[code] ?? null);
}

/** Constant-time check of Meta's `X-Hub-Signature-256: sha256=<hex>` over the RAW body. */
export function verifySignature(
  rawBody: Buffer,
  header: string | undefined,
  appSecret: string,
): boolean {
  if (!header || !header.startsWith('sha256=')) return false;
  const submitted = Buffer.from(header.slice('sha256='.length), 'hex');
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  return submitted.length === expected.length && timingSafeEqual(submitted, expected);
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

const STATUSES = new Set(['sent', 'delivered', 'read', 'failed']);

/** Pulls `statuses[]` out of a Meta webhook body. Anything unexpected is skipped, never thrown. */
export function parseStatusEvents(body: unknown): StatusEvent[] {
  const events: StatusEvent[] = [];
  const entries = (body as { entry?: unknown })?.entry;
  if (!Array.isArray(entries)) return events;

  for (const entry of entries) {
    const changes = (entry as { changes?: unknown })?.changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      const value = (change as { value?: Record<string, unknown> })?.value;
      if (!value || !Array.isArray(value.statuses)) continue;
      const phoneNumberId =
        typeof (value.metadata as { phone_number_id?: unknown })?.phone_number_id === 'string'
          ? ((value.metadata as { phone_number_id: string }).phone_number_id)
          : null;

      for (const raw of value.statuses as Array<Record<string, unknown>>) {
        if (typeof raw?.id !== 'string' || !STATUSES.has(String(raw.status))) continue;
        const seconds = Number(raw.timestamp);
        const firstError = Array.isArray(raw.errors)
          ? (raw.errors[0] as { code?: unknown; title?: unknown; message?: unknown } | undefined)
          : undefined;
        const code = Number(firstError?.code);
        const title = firstError?.title ?? firstError?.message;
        events.push({
          phoneNumberId,
          messageId: raw.id.slice(0, 190),
          status: raw.status as StatusEvent['status'],
          statusAt: Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : null,
          errorCode: Number.isInteger(code) ? code : null,
          errorTitle: typeof title === 'string' ? title.slice(0, 255) : null,
        });
      }
    }
  }
  return events;
}

/** Called right after the Graph API returns a message id. Never throws into the send path. */
export async function recordAccepted(
  db: DbClient,
  input: {
    shopId: string;
    providerMessageId: string | null;
    source: DeliverySource;
    outboxId: number | null;
    recipient: string;
  },
): Promise<void> {
  if (!input.providerMessageId) return;
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO whatsapp_message_status
       (shop_id, provider_message_id, source, outbox_id, recipient, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'accepted', ?, ?)
     ON DUPLICATE KEY UPDATE id = id`,
    input.shopId,
    input.providerMessageId.slice(0, 190),
    input.source,
    input.outboxId,
    input.recipient,
    now,
    now,
  );
}

/** R4 + R5: updates only an existing row of this shop, and never moves the status backwards. */
export async function applyStatusEvent(
  db: DbClient,
  shopId: string,
  event: StatusEvent,
): Promise<boolean> {
  const allowed = REPLACES[event.status];
  const placeholders = allowed.map(() => '?').join(', ');
  const isFailed = event.status === 'failed';
  const result = await db.run(
    `UPDATE whatsapp_message_status
        SET status = ?, status_at = ?, error_code = ?, error_title = ?, updated_at = ?
      WHERE shop_id = ? AND provider_message_id = ? AND status IN (${placeholders})`,
    event.status,
    event.statusAt,
    isFailed ? event.errorCode : null,
    isFailed ? event.errorTitle : null,
    new Date().toISOString(),
    shopId,
    event.messageId,
    ...allowed,
  );
  return result.changes > 0;
}

interface WebhookSecrets {
  appSecret: string | null;
  verifyToken: string | null;
  phoneNumberId: string | null;
}

async function loadSecrets(db: DbClient, shopId: string): Promise<WebhookSecrets> {
  // The webhook is public: an unknown shop id must not reach getGroupResolved(), whose cache is
  // keyed by shop and never pruned — random ids would grow it without bound.
  const shop = await db.get<{ id: string }>('SELECT id FROM shops WHERE id = ?', shopId);
  if (!shop) return { appSecret: null, verifyToken: null, phoneNumberId: null };
  const resolved = await getGroupResolved(db, shopId, 'whatsapp');
  const text = (value: unknown): string | null =>
    typeof value === 'string' && value.trim() !== '' ? value : null;
  return {
    appSecret: text(resolved.app_secret),
    verifyToken: text(resolved.webhook_verify_token),
    phoneNumberId: text(resolved.phone_number_id),
  };
}

/** R2: Meta's one-time GET handshake. Returns the challenge to echo, or null (403). */
export async function verifyHandshake(
  db: DbClient,
  shopId: string,
  query: { mode?: string | undefined; token?: string | undefined; challenge?: string | undefined },
): Promise<string | null> {
  if (query.mode !== 'subscribe' || !query.token || !query.challenge) return null;
  const { verifyToken, appSecret } = await loadSecrets(db, shopId);
  if (!verifyToken || !appSecret) return null;
  return safeEqual(query.token, verifyToken) ? query.challenge : null;
}

export type WebhookOutcome =
  | { kind: 'not_configured' }
  | { kind: 'bad_signature' }
  | { kind: 'accepted'; applied: number; ignored: number };

/** R1 → R3 → R4 → R5. The body is not parsed until the signature has passed. */
export async function handleWebhook(
  db: DbClient,
  shopId: string,
  rawBody: Buffer,
  signatureHeader: string | undefined,
): Promise<WebhookOutcome> {
  const { appSecret, phoneNumberId } = await loadSecrets(db, shopId);
  if (!appSecret) return { kind: 'not_configured' };
  if (!verifySignature(rawBody, signatureHeader, appSecret)) return { kind: 'bad_signature' };

  let body: unknown;
  try {
    body = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return { kind: 'accepted', applied: 0, ignored: 1 };
  }

  let applied = 0;
  let ignored = 0;
  for (const event of parseStatusEvents(body)) {
    if (!phoneNumberId || event.phoneNumberId !== phoneNumberId) {
      ignored += 1;
      continue;
    }
    if (await applyStatusEvent(db, shopId, event)) applied += 1;
    else ignored += 1;
  }
  return { kind: 'accepted', applied, ignored };
}

/** Generates the verify token once; an existing token is kept so Meta's saved one stays valid. */
export async function ensureVerifyToken(
  db: DbClient,
  shopId: string,
  actorUserId: string | null,
): Promise<void> {
  const { verifyToken } = await loadSecrets(db, shopId);
  if (verifyToken) return;
  await setGroup(
    db,
    shopId,
    'whatsapp',
    { webhook_verify_token: randomBytes(24).toString('hex') },
    actorUserId,
  );
}

interface StatusDbRow {
  provider_message_id: string;
  source: DeliverySource;
  recipient: string;
  status: DeliveryStatus;
  error_code: number | null;
  error_title: string | null;
  status_at: string | null;
  created_at: string;
  updated_at: string;
}

export async function listRecentStatuses(
  db: DbClient,
  shopId: string,
  limit = 20,
): Promise<DeliveryStatusRow[]> {
  const rows = await db.all<StatusDbRow>(
    `SELECT provider_message_id, source, recipient, status, error_code, error_title,
            status_at, created_at, updated_at
       FROM whatsapp_message_status
      WHERE shop_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT ?`,
    shopId,
    limit,
  );
  return rows.map((row) => ({
    providerMessageId: row.provider_message_id,
    source: row.source,
    recipient: row.recipient,
    status: row.status,
    errorCode: row.error_code == null ? null : Number(row.error_code),
    errorTitle: row.error_title,
    errorHint: errorHint(row.error_code == null ? null : Number(row.error_code)),
    statusAt: row.status_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

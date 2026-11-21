import { formatPaise } from '@retail-pos/shared-utils';
import {
  PermanentError,
  RetryableError,
  type NotificationProvider,
  type SendResult,
  type VerifyResult,
  type WhatsappConfig,
  type WhatsappMessage,
} from './types.js';

/**
 * Meta (WhatsApp) Cloud API.
 *
 * A business-initiated message outside an open 24h customer session MUST use a
 * pre-approved template — which is why this provider only ever sends
 * `type: 'template'` and never free-form text. The template contract is frozen in
 * docs/BUSINESS_RULES.md:
 *
 *   invoice_generated (UTILITY)
 *     header   : document  -> the invoice PDF (omitted when attach_pdf = false)
 *     body {{1}}: shop name
 *     body {{2}}: invoice number
 *     body {{3}}: total amount
 *
 * Credentials arrive per shop from `app_settings`; this module never reads the
 * environment. See settings-registry.ts for why there is no env fallback.
 */

/**
 * Fallback when a shop has not set `whatsapp.graph_version`. Meta deprecates Graph
 * versions on roughly a two-year cycle, so this is a maintenance item, not a constant
 * to forget: verify it against Meta's current supported-versions list at each
 * dependency review, and bump the per-shop setting rather than shipping code when a
 * single pharmacy needs a different version.
 */
export const DEFAULT_GRAPH_VERSION = 'v26.0';

/** Printed as {{1}} when a shop has no name. Meta rejects the whole message when any
 *  template text parameter is empty, so a blank name must never reach the API. */
export const FALLBACK_SHOP_NAME = 'Pharmacy';

export function templateShopName(name: string | null | undefined): string {
  const trimmed = (name ?? '').trim();
  return trimmed === '' ? FALLBACK_SHOP_NAME : trimmed;
}

export type InvoiceMessageFormat = 'bill_number' | 'savings';

export function invoiceMessageFormat(value: string | null | undefined): InvoiceMessageFormat {
  return value === 'savings' ? 'savings' : 'bill_number';
}

/**
 * Body parameters for the invoice template, in the order the approved template expects.
 *   bill_number: {{1}} shop name, {{2}} bill number, {{3}} total
 *   savings:     {{1}} amount saved, {{2}} shop name, {{3}} total
 * Amounts already carry the rupee sign, so the template text must not add one.
 */
export function invoiceTemplateParams(
  format: InvoiceMessageFormat,
  values: { shopName: string; invoiceNumber: string; totalPaise: number; savingsPaise: number },
): string[] {
  const total = formatPaise(values.totalPaise);
  if (format === 'savings') {
    return [formatPaise(Math.max(0, values.savingsPaise)), values.shopName, total];
  }
  return [values.shopName, values.invoiceNumber, total];
}

/**
 * Meta error codes that are throttling or pacing, not a bad request. Meta can return
 * them with HTTP 400, so the status alone would wrongly mark them permanent.
 *   130429  Cloud API throughput limit reached
 *   131056  too many messages to the same recipient in a short time (pair rate limit)
 *   131048  spam rate limit hit (sending paced down by quality)
 */
export const RETRYABLE_META_ERROR_CODES: ReadonlySet<number> = new Set([130429, 131056, 131048]);

/** A hung socket must not hold a claimed outbox row for the full 5-minute stale-reclaim
 *  window. A timeout is retryable — the message may or may not have been accepted, and
 *  at-least-once is the documented contract. */
const REQUEST_TIMEOUT_MS = 20_000;

function graphBase(config: WhatsappConfig): string {
  return `https://graph.facebook.com/${config.graph_version ?? DEFAULT_GRAPH_VERSION}`;
}

/** 5xx, 429 and Meta's throttling codes are worth another attempt. Every other non-2xx is
 *  a bad template, a bad number or a revoked token, and will fail identically on every
 *  retry. Exported for unit tests. */
export function classify(status: number, body: unknown): Error {
  const error = (body as { error?: { message?: string; code?: unknown } })?.error;
  const message = error?.message ?? `WhatsApp Cloud API HTTP ${status}`;
  const code = Number(error?.code);
  const retryable =
    status >= 500 || status === 429 || (Number.isFinite(code) && RETRYABLE_META_ERROR_CODES.has(code));
  return retryable ? new RetryableError(message) : new PermanentError(message);
}

async function graphFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (error) {
    // Network failure, DNS failure or timeout — none of them tell us the message was
    // rejected, so they are retryable.
    throw new RetryableError(`WhatsApp Cloud API request failed: ${(error as Error).message}`);
  }
}

export const whatsappMetaCloud: NotificationProvider = {
  id: 'meta_cloud',
  channel: 'whatsapp',

  verify(config: WhatsappConfig): VerifyResult {
    if (!config.phone_number_id || !config.access_token) {
      return { ok: false, detail: 'phone_number_id and access_token are both required.' };
    }
    if (!config.template_name) {
      return { ok: false, detail: 'template_name is required.' };
    }
    return { ok: true };
  },

  async uploadPdf(pdf: Buffer, filename: string, config: WhatsappConfig): Promise<string> {
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', 'application/pdf');
    form.append('file', new Blob([pdf], { type: 'application/pdf' }), filename);

    const res = await graphFetch(`${graphBase(config)}/${config.phone_number_id}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.access_token}` },
      body: form,
    });
    const body = (await res.json().catch(() => ({}))) as { id?: string };
    if (!res.ok) throw classify(res.status, body);
    if (!body.id) throw new RetryableError('WhatsApp media upload returned no media id.');
    return body.id;
  },

  async send(message: WhatsappMessage, config: WhatsappConfig): Promise<SendResult> {
    const verified = this.verify(config);
    if (!verified.ok) {
      throw new PermanentError(`WhatsApp is not configured (${verified.detail}).`);
    }

    const components: unknown[] = [];
    if (message.mediaId) {
      components.push({
        type: 'header',
        parameters: [
          { type: 'document', document: { id: message.mediaId, filename: message.filename } },
        ],
      });
    }
    components.push({
      type: 'body',
      parameters: message.bodyParams.map((text) => ({ type: 'text', text })),
    });
    if (message.urlButtonParam !== undefined) {
      components.push({
        type: 'button',
        sub_type: 'url',
        index: '0',
        parameters: [{ type: 'text', text: message.urlButtonParam }],
      });
    }

    const res = await graphFetch(`${graphBase(config)}/${config.phone_number_id}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: message.to,
        type: 'template',
        template: {
          name: message.templateName ?? config.template_name,
          language: { code: config.template_lang ?? 'en' },
          components,
        },
      }),
    });

    const body = (await res.json().catch(() => ({}))) as {
      messages?: Array<{ id?: string }>;
    };
    if (!res.ok) throw classify(res.status, body);
    return { providerMessageId: body?.messages?.[0]?.id ?? null, raw: body };
  },
};

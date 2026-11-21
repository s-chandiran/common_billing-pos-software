/** Resolved, plaintext WhatsApp configuration for exactly one shop. Never cached
 *  across shops, never sourced from the environment — see settings-registry.ts. */
export interface WhatsappConfig {
  enabled: boolean;
  provider: string | null;
  phone_number_id: string | null;
  access_token: string | null;
  template_name: string | null;
  template_lang: string | null;
  /** Approved template for the monthly refill reminder; null until the pharmacy sets it. */
  refill_template_name?: string | null;
  attach_pdf: boolean;
  /** 'bill_number' (default) or 'savings' — which body variables the invoice template takes. */
  message_format?: string | null;
  graph_version: string | null;
}

export interface WhatsappMessage {
  /** E.164, from normalizePhone(). */
  to: string;
  /** Meta media id for the invoice PDF, or null when the template has no document header. */
  mediaId: string | null;
  filename: string;
  /** Positional template body parameters, built by invoiceTemplateParams() for invoices. */
  bodyParams: string[];
  /** Parameter for the template's first URL button. Meta AUTHENTICATION (one-time-code)
   *  templates require it to repeat the code; invoice templates leave it undefined. */
  urlButtonParam?: string;
  /** Overrides `config.template_name` for this message (refill reminder). */
  templateName?: string;
}

export interface SendResult {
  providerMessageId: string | null;
  raw: unknown;
}

export interface VerifyResult {
  ok: boolean;
  detail?: string;
}

export interface NotificationProvider {
  readonly id: string;
  readonly channel: string;
  verify(config: WhatsappConfig): VerifyResult;
  uploadPdf(pdf: Buffer, filename: string, config: WhatsappConfig): Promise<string>;
  send(message: WhatsappMessage, config: WhatsappConfig): Promise<SendResult>;
}

/** Thrown for conditions a later attempt could plausibly survive: 5xx, 429, timeouts. */
export class RetryableError extends Error {
  readonly retryable = true;
}

/** Thrown for conditions that will fail identically forever: a bad template name, an
 *  unregistered recipient, a revoked token. Burning five attempts on these is waste. */
export class PermanentError extends Error {
  readonly retryable = false;
}

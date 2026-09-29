import nodemailer from 'nodemailer';

/** Resolved SMTP account for exactly one shop. Never logged, never returned by a route. */
export interface SmtpAccount {
  host: string;
  port: number;
  /** True = implicit TLS (typically port 465). False = STARTTLS (typically 587). */
  secure: boolean;
  user: string;
  password: string;
  fromAddress: string;
  fromName: string | null;
}

export interface OutboundMail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

function transport(account: SmtpAccount) {
  return nodemailer.createTransport({
    host: account.host,
    port: account.port,
    secure: account.secure,
    auth: { user: account.user, pass: account.password },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
}

/** Nodemailer sometimes echoes the AUTH response. Never let the password leave this module. */
export function redactMailError(err: unknown, password: string): string {
  const raw = err instanceof Error ? err.message : String(err);
  const cleaned = password.length > 0 ? raw.split(password).join('••••') : raw;
  return cleaned.slice(0, 500);
}

export interface SmtpFailure {
  message: string;
  /** Timeouts, 4xx greetings, and most 5xx responses can succeed on a later try.
   *  A bad login, an unknown host, or a rejected mailbox will not. */
  retryable: boolean;
}

const PERMANENT_CODES = new Set(['EAUTH', 'EENVELOPE', 'ENOTFOUND']);

function errorCode(err: unknown): string {
  if (typeof err !== 'object' || err == null || !('code' in err)) return '';
  return String((err as { code?: unknown }).code ?? '');
}

function responseCode(err: unknown): number {
  if (typeof err !== 'object' || err == null || !('responseCode' in err)) return NaN;
  return Number((err as { responseCode?: unknown }).responseCode);
}

/** A bad password or a missing host must not be retried. A timeout or a busy server should. */
export function classifySmtpError(err: unknown, password: string): SmtpFailure {
  const message = redactMailError(err, password);
  const code = errorCode(err);
  const smtpCode = responseCode(err);
  const rejectedMailbox = smtpCode >= 550 && smtpCode < 560;
  const retryable = !PERMANENT_CODES.has(code) && smtpCode !== 535 && !rejectedMailbox;
  return { message, retryable };
}

/** Handshake and login only. Does not send a message. */
export async function verifySmtp(account: SmtpAccount): Promise<void> {
  const client = transport(account);
  try {
    await client.verify();
  } finally {
    client.close();
  }
}

export async function sendSmtpMail(account: SmtpAccount, mail: OutboundMail): Promise<void> {
  const client = transport(account);
  try {
    await client.sendMail({
      from: account.fromName
        ? { name: account.fromName, address: account.fromAddress }
        : account.fromAddress,
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    });
  } finally {
    client.close();
  }
}

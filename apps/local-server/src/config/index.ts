import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertEncryptionKeyValid } from '../infrastructure/security/secret-box.js';
import type { SmtpAccount } from '../infrastructure/email/smtp.js';

const NODE_ENVS = ['development', 'test', 'production'] as const;
export type NodeEnv = (typeof NODE_ENVS)[number];

export interface ServerConfig {
  port: number;
  host: string;
  db: {
    host: string;
    port: number;
    user: string;
    password: string;
    database: string;
  };
  backupDir: string;
  purchaseInvoiceDir: string;
  shopLogoDir: string;
  /** Payment screenshots attached to subscription renewal requests. */
  renewalProofDir: string;
  /** UPI payee shown to a pharmacy paying for a renewal. Both null = payee not configured. */
  subscriptionUpi: { vpa: string; payeeName: string } | null;
  /** Vendor inbox told about each new renewal request. Null = nobody is emailed (the queue still shows it). */
  subscriptionNotifyEmail: string | null;
  logLevel: string;
  nodeEnv: NodeEnv;
  jwtSecret: string;
  frontendOrigin: string | null;
  /** Fastify `trustProxy`. See TRUST_PROXY handling in loadConfig(). */
  trustProxy: boolean | string;
  /** Origin to build externally-scannable links from (QR codes). See PUBLIC_BASE_URL. */
  publicBaseUrl: string | null;
  /** Self-hosted/dev escape hatch that fully bypasses evaluateLicense() everywhere
   *  (login, refresh, and every per-request license guard). See LICENSE_ENFORCEMENT_DISABLED
   *  handling in loadConfig(). Independent of, and not a substitute for, per-seat
   *  entitlements (POS terminals, user seats) — those are still enforced when this is on. */
  licenseEnforcementDisabled: boolean;
  /** Platform-level senders for pre-tenant signup mail (verification codes, welcome). Null when
   *  not configured. Distinct from per-shop SMTP/WhatsApp in `app_settings`: at signup there is
   *  no shop yet. Nothing is sent unless NOTIFY_MODE=live. */
  platformMail: SmtpAccount | null;
  platformWhatsapp: PlatformWhatsappConfig | null;
  /** Whether signup also requires a WhatsApp one-time code for the mobile number. Off by
   *  default: WhatsApp messages are paid and need Meta template approval, so out of the box
   *  only the email is verified and the mobile number is stored as an unverified contact.
   *  See SIGNUP_VERIFY_PHONE handling in loadConfig(). */
  signupVerifyPhone: boolean;
  /** EMERGENCY switch (ADMIN_OTP_DISABLED=true): skips the vendor-portal email second factor.
   *  Environment only — no UI or API can set it. Requires `adminOtpDisabledReason`. */
  adminOtpDisabled: boolean;
  adminOtpDisabledReason: string | null;
  /** Development only: write an undeliverable vendor-portal code to the server log. Requires the
   *  explicit opt-in ADMIN_OTP_LOG_CODES=true AND NODE_ENV !== 'production' — NODE_ENV alone is not
   *  enough because it defaults to 'development' when unset. */
  adminOtpLogCodes: boolean;
}

export interface PlatformWhatsappConfig {
  phoneNumberId: string;
  accessToken: string;
  /** Approved Meta AUTHENTICATION template: body {{1}} = code, plus a copy-code url button. */
  otpTemplate: string;
  /** Optional approved UTILITY template: body {{1}} = pharmacy name, {{2}} = Pharmacy Code. */
  welcomeTemplate: string | null;
  /** Whether the OTP template has a copy-code URL button (Meta AUTHENTICATION templates do;
   *  a body-only UTILITY template does not and must not be sent a button component). */
  otpButton: boolean;
  templateLang: string;
  graphVersion: string | null;
}

// Ships in .env.example for local dev only — must never sign real tokens in production.
const DEV_DEFAULT_JWT_SECRET = 'dev-secret-change-in-production-min-16-chars';

// Shipped in .env.example / docker-compose.yml for local dev only. A production
// deployment must supply its own, and must never fall back to these: the vendor-admin
// account created from them administers every tenant on the platform.
export const DEV_DEFAULT_SEED_ADMIN_PASSWORD = 'admin123';
export const DEV_DEFAULT_SEED_VENDOR_ADMIN_PASSWORD = 'vendor123';

/** The password the seed should use for a built-in account, or a hard failure.
 *
 *  Fail-closed in production: the variable must be set AND must differ from the shipped
 *  default. Anything else would let a deployment boot with a credential that is public in
 *  this repository. Mirrors the JWT_SECRET check above.
 *
 *  Note this cannot repair a deployment that already ran: the seed only ever INSERTs a
 *  missing account and never rotates an existing one, so an account created earlier from a
 *  default keeps that password until an operator resets it. See docs/ARCHITECTURE.md
 *  § Deployment — existing deployments. */
export function resolveSeedPassword(
  envVar: 'SEED_ADMIN_PASSWORD' | 'SEED_VENDOR_ADMIN_PASSWORD',
  shippedDefault: string,
  nodeEnv: NodeEnv = (process.env.NODE_ENV as NodeEnv | undefined) ?? 'development',
): string {
  const value = process.env[envVar];

  if (nodeEnv !== 'production') {
    return value && value.length > 0 ? value : shippedDefault;
  }

  if (!value || value.length === 0) {
    throw new Error(
      `${envVar} env var is required when NODE_ENV=production — the seeded account would otherwise be created with the shipped development password`,
    );
  }
  if (value === shippedDefault) {
    throw new Error(
      `${envVar} is still set to the shipped development default — set a unique password before running in production`,
    );
  }
  return value;
}

export function loadConfig(): ServerConfig {
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret || jwtSecret.length < 16) {
    throw new Error('JWT_SECRET env var is required (min 16 characters)');
  }

  const rawNodeEnv = process.env.NODE_ENV ?? 'development';
  if (!NODE_ENVS.includes(rawNodeEnv as NodeEnv)) {
    throw new Error(
      `NODE_ENV must be one of ${NODE_ENVS.join(', ')} — got ${JSON.stringify(rawNodeEnv)}. ` +
        'An unrecognized value would otherwise fall through to production-unsafe defaults (e.g. permissive CORS).',
    );
  }
  const nodeEnv = rawNodeEnv as NodeEnv;

  if (nodeEnv === 'production' && jwtSecret === DEV_DEFAULT_JWT_SECRET) {
    throw new Error(
      'JWT_SECRET is still set to the shipped development default — set a unique secret before running in production',
    );
  }

  // Integration-secret encryption key (app_settings.value_encrypted). Two distinct
  // outcomes on purpose: absent means the WhatsApp channel degrades to "not configured"
  // and nothing sends, which is fine for a deployment that does not use it; present but
  // malformed is an operator typo that would leave every saved credential unreadable, so
  // it fails startup loudly instead. See infrastructure/security/secret-box.ts, which
  // also documents the key-rotation procedure and the backup implications of losing it.
  assertEncryptionKeyValid();

  // NOTIFY_MODE other than `live` (including unset, `sandbox`, or `Production`) sends nothing.
  // It does not stop startup: a pharmacy install must boot even when mail is not configured.
  // startServer() logs a failed SMTP login and continues.

  const dbUser = process.env.DB_USER;
  const dbPassword = process.env.DB_PASSWORD;
  const dbName = process.env.DB_NAME;
  if (!dbUser || !dbPassword || !dbName) {
    throw new Error('DB_USER, DB_PASSWORD and DB_NAME env vars are required');
  }

  const backupDir = resolve(process.env.BACKUP_DIR ?? './data/backups');
  mkdirSync(backupDir, { recursive: true });
  const purchaseInvoiceDir = resolve(
    process.env.PURCHASE_INVOICE_DIR ?? './data/purchase-invoices',
  );
  mkdirSync(purchaseInvoiceDir, { recursive: true });
  const shopLogoDir = resolve(process.env.SHOP_LOGO_DIR ?? './data/shop-logos');
  mkdirSync(shopLogoDir, { recursive: true });
  const renewalProofDir = resolve(process.env.RENEWAL_PROOF_DIR ?? './data/renewal-proofs');
  mkdirSync(renewalProofDir, { recursive: true });
  const upiVpa = process.env.SUBSCRIPTION_UPI_VPA?.trim();
  const upiPayee = process.env.SUBSCRIPTION_UPI_PAYEE?.trim();
  const subscriptionUpi = upiVpa && upiPayee ? { vpa: upiVpa, payeeName: upiPayee } : null;
  const subscriptionNotifyEmail = process.env.SUBSCRIPTION_NOTIFY_EMAIL?.trim() || null;

  // Whether X-Forwarded-For may be believed. OFF by default and explicitly configured
  // per deployment — never globally trusted: with it on, any client can forge its own
  // source address, and every IP-keyed rate limit becomes meaningless. With it off behind
  // a reverse proxy the opposite happens — every request appears to come from the proxy,
  // so the login limiter degrades into a global per-account lockout. Neither default is
  // safe for the other topology, so this is a deliberate operator decision.
  //   unset/false -> trust nobody (direct exposure, or dev)
  //   true        -> trust the immediate hop (nginx in docker-compose)
  //   <value>     -> passed through to Fastify verbatim: an IP, CIDR, comma-separated
  //                  list, or a hop count for deeper proxy chains
  // Where this API is reachable from OUTSIDE the machine, e.g. https://pos.example.com or
  // http://192.168.1.10:3005. Only used to build links meant to be opened elsewhere — the
  // product QR code. `host`/`port` cannot serve that purpose: host is a BIND address, and
  // `0.0.0.0` (the default) is not routable, so every QR encoded http://0.0.0.0:3000/… and
  // scanned to nothing. Unset falls back to the requesting host, which is right whenever
  // the phone reaches the API the same way the browser that printed the label did.
  const publicBaseUrl = process.env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, '') || null;

  const rawTrustProxy = process.env.TRUST_PROXY?.trim();
  const trustProxy: boolean | string =
    !rawTrustProxy || rawTrustProxy === 'false'
      ? false
      : rawTrustProxy === 'true'
        ? true
        : rawTrustProxy;

  // Off by default — every tenant's license is enforced. Setting this to 'true' bypasses
  // evaluateLicense() everywhere (AuthService.resolveActiveTenant at login/refresh, and
  // every route wired through createProtectedPreHandlers()) for every tenant on this
  // deployment. Intended for a self-hosted, single-operator install that doesn't sell
  // licenses at all — never flip this on a multi-tenant SaaS deployment, it disables the
  // paywall platform-wide with no per-tenant granularity. It does NOT affect per-seat
  // entitlements (POS terminals, user seats) — those keep enforcing independently.
  const licenseEnforcementDisabled = process.env.LICENSE_ENFORCEMENT_DISABLED?.trim() === 'true';

  // Off unless explicitly 'true'. With it off, signup verifies the email only; the mobile number
  // is still required and stored, but never proven, so it is not unique and must not be trusted
  // for anything that reaches a person (e.g. WhatsApp invoice messages) until verified.
  const signupVerifyPhone = process.env.SIGNUP_VERIFY_PHONE?.trim() === 'true';

  // Vendor-portal email second factor is ON unless this is exactly 'true'. It is an authentication
  // bypass, so it refuses to start without a stated reason (which is written to the audit log on
  // every login that skips the factor) and startServer() logs a CRITICAL line at boot. A failed
  // email delivery NEVER disables it — only this flag does. Must be unset before go-live.
  const adminOtpDisabled = process.env.ADMIN_OTP_DISABLED?.trim() === 'true';
  const adminOtpDisabledReason = process.env.ADMIN_OTP_DISABLED_REASON?.trim() || null;
  const adminOtpLogCodes = nodeEnv !== 'production' && process.env.ADMIN_OTP_LOG_CODES?.trim() === 'true';
  if (adminOtpDisabled && !adminOtpDisabledReason) {
    throw new Error(
      'ADMIN_OTP_DISABLED=true requires ADMIN_OTP_DISABLED_REASON (why the vendor-portal second factor is off)',
    );
  }

  // Platform SMTP (SMTP_HOST/PORT/SECURE/USER/PASSWORD/FROM[/FROM_NAME]) — all of host, user,
  // password and from are needed, otherwise email stays "not configured".
  const smtpHost = process.env.SMTP_HOST?.trim();
  const smtpUser = process.env.SMTP_USER?.trim();
  const smtpPassword = process.env.SMTP_PASSWORD;
  const smtpFrom = process.env.SMTP_FROM?.trim();
  const smtpPort = parseInt(process.env.SMTP_PORT ?? '587', 10);
  const platformMail: SmtpAccount | null =
    smtpHost && smtpUser && smtpPassword && smtpFrom
      ? {
          host: smtpHost,
          port: smtpPort,
          secure: process.env.SMTP_SECURE?.trim() === 'true' || smtpPort === 465,
          user: smtpUser,
          password: smtpPassword,
          fromAddress: smtpFrom,
          fromName: process.env.SMTP_FROM_NAME?.trim() || null,
        }
      : null;

  // Platform WhatsApp (WA_PLATFORM_*): phone number id, token and an approved OTP template.
  const waPhoneId = process.env.WA_PLATFORM_PHONE_NUMBER_ID?.trim();
  const waToken = process.env.WA_PLATFORM_ACCESS_TOKEN?.trim();
  const waOtpTemplate = process.env.WA_PLATFORM_OTP_TEMPLATE?.trim();
  const platformWhatsapp: PlatformWhatsappConfig | null =
    waPhoneId && waToken && waOtpTemplate
      ? {
          phoneNumberId: waPhoneId,
          accessToken: waToken,
          otpTemplate: waOtpTemplate,
          welcomeTemplate: process.env.WA_PLATFORM_WELCOME_TEMPLATE?.trim() || null,
          otpButton: process.env.WA_PLATFORM_OTP_BUTTON?.trim() !== 'false',
          templateLang: process.env.WA_PLATFORM_TEMPLATE_LANG?.trim() || 'en',
          graphVersion: process.env.WA_PLATFORM_GRAPH_VERSION?.trim() || null,
        }
      : null;

  return {
    port: parseInt(process.env.PORT ?? '3000', 10),
    host: process.env.HOST ?? '0.0.0.0',
    db: {
      host: process.env.DB_HOST ?? '127.0.0.1',
      port: parseInt(process.env.DB_PORT ?? '3306', 10),
      user: dbUser,
      password: dbPassword,
      database: dbName,
    },
    backupDir,
    purchaseInvoiceDir,
    shopLogoDir,
    renewalProofDir,
    subscriptionUpi,
    subscriptionNotifyEmail,
    logLevel: process.env.LOG_LEVEL ?? 'info',
    nodeEnv,
    jwtSecret,
    frontendOrigin: process.env.FRONTEND_ORIGIN ?? null,
    trustProxy,
    publicBaseUrl,
    licenseEnforcementDisabled,
    platformMail,
    platformWhatsapp,
    signupVerifyPhone,
    adminOtpDisabled,
    adminOtpDisabledReason,
    adminOtpLogCodes,
  };
}

import type { FastifyBaseLogger } from 'fastify';
import type { ServerConfig } from '../config/index.js';
import type { DbClient } from '../infrastructure/database/connection.js';
import { writeAuditLog } from '../infrastructure/database/audit-log.js';
import { classifySmtpError, verifySmtp } from '../infrastructure/email/smtp.js';
import { notifyMode } from '../infrastructure/notifications/channels/index.js';
import {
  createSignupNotifier,
  type NotificationChannel,
  type NotificationEvent,
  type NotificationGate,
  type SignupNotifier,
} from '../infrastructure/notifications/signup-notifier.js';
import { AppError } from '../shared/errors/app-error.js';
import { resolveProviders, type CredentialSource } from './platform-notification-credentials.service.js';

/**
 * Platform-wide notification switches, stored in `platform_notification_settings` (migration 043).
 *
 * This is a CONTROL layer. It stores on/off and sandbox/live state only. Provider connection
 * details live elsewhere: runtime-configurable and encrypted in `platform_notification_credentials`
 * (platform-notification-credentials.service.ts), with the SMTP_* / WA_PLATFORM_* environment as the
 * fallback. Neither ever touches this table or any value this module returns.
 *
 * Every setting defaults to disabled / sandbox, and a missing row is read as that default.
 */

export type PlatformPlatform = Pick<ServerConfig, 'platformMail' | 'platformWhatsapp'>;

type SettingKind = 'boolean' | 'mode';

/** The only keys that may exist, and the only shape each may take. Anything else is rejected
 *  before it reaches the table or the audit log, so no free text can ever be stored. */
const SETTING_KINDS: Record<string, SettingKind> = {
  'email.enabled': 'boolean',
  'email.mode': 'mode',
  'whatsapp.enabled': 'boolean',
  'whatsapp.mode': 'mode',
  'event.signup_otp.email': 'boolean',
  'event.signup_otp.whatsapp': 'boolean',
  'event.welcome.email': 'boolean',
  'event.welcome.whatsapp': 'boolean',
};

export const NOTIFICATION_SETTING_KEYS = Object.keys(SETTING_KINDS);

export type SettingValue = boolean | 'sandbox' | 'live';
export type PlatformNotificationSettings = Record<string, SettingValue>;

const CACHE_TTL_MS = 30_000;
let cache: { at: number; settings: PlatformNotificationSettings } | null = null;

export function invalidateNotificationSettingsCache(): void {
  cache = null;
}

function defaultFor(kind: SettingKind): SettingValue {
  return kind === 'boolean' ? false : 'sandbox';
}

function invalid(message: string): AppError {
  return new AppError('INVALID_NOTIFICATION_SETTING', message, 400);
}

/** Validates one patch entry and returns the canonical stored string. */
function normalizeValue(key: string, value: unknown): string {
  const kind = SETTING_KINDS[key];
  if (!kind) throw invalid(`Unknown notification setting "${key}".`);
  if (kind === 'boolean') {
    if (typeof value !== 'boolean') throw invalid(`"${key}" must be true or false.`);
    return value ? 'true' : 'false';
  }
  if (value !== 'sandbox' && value !== 'live') throw invalid(`"${key}" must be "sandbox" or "live".`);
  return value;
}

function parseStored(key: string, stored: string): SettingValue {
  const kind = SETTING_KINDS[key]!;
  if (kind === 'boolean') return stored === 'true';
  return stored === 'live' ? 'live' : 'sandbox';
}

export async function getSettings(db: DbClient): Promise<PlatformNotificationSettings> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.settings;
  const rows = await db.all<{ setting_key: string; setting_value: string }>(
    'SELECT setting_key, setting_value FROM platform_notification_settings',
  );
  const settings: PlatformNotificationSettings = {};
  for (const [key, kind] of Object.entries(SETTING_KINDS)) settings[key] = defaultFor(kind);
  for (const row of rows) {
    if (SETTING_KINDS[row.setting_key]) settings[row.setting_key] = parseStored(row.setting_key, row.setting_value);
  }
  cache = { at: Date.now(), settings };
  return settings;
}

/** Validates the WHOLE patch first, then upserts every entry and audits each change. An
 *  invalid entry rejects the lot, so a patch is never half-applied. `updated_by` is the vendor
 *  admin's user id; `auditShopId` exists only because audit_logs.shop_id is NOT NULL (the
 *  vendor's own shop) — these settings are never scoped to a shop. */
export async function updateSettings(
  db: DbClient,
  patch: Record<string, unknown>,
  actorUserId: string,
  auditShopId: string,
): Promise<PlatformNotificationSettings> {
  const entries = Object.entries(patch).map(([key, value]) => [key, normalizeValue(key, value)] as const);
  const now = new Date().toISOString();
  for (const [key, value] of entries) {
    await db.run(
      `INSERT INTO platform_notification_settings (setting_key, setting_value, updated_by, updated_at)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value),
         updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)`,
      key,
      value,
      actorUserId,
      now,
    );
    // Booleans and the two mode strings only — nothing secret can be in `value`.
    await writeAuditLog(db, {
      shopId: auditShopId,
      userId: actorUserId,
      action: 'PLATFORM_NOTIFICATION_SETTING_SET',
      entityType: 'platform_notification_setting',
      entityId: key,
      metadata: { key, value },
    });
  }
  invalidateNotificationSettingsCache();
  return getSettings(db);
}

export type ChannelState = 'not_configured' | 'disabled' | 'sandbox' | 'live';

export interface ChannelStatus {
  /** True when usable credentials exist (database or environment). Never the credentials themselves. */
  configured: boolean;
  /** Where the connection is read from right now. */
  source: CredentialSource;
  enabled: boolean;
  mode: 'sandbox' | 'live';
  /** What a send would actually do right now, after every gate. */
  state: ChannelState;
}

export interface NotificationStatus {
  /** The global NOTIFY_MODE kill switch from the server environment. */
  globalMode: 'sandbox' | 'live';
  email: ChannelStatus;
  whatsapp: ChannelStatus;
}

async function isConfigured(
  db: DbClient,
  platform: PlatformPlatform,
  channel: NotificationChannel,
): Promise<boolean> {
  const resolved = await resolveProviders(db, platform);
  return channel === 'email' ? resolved.mail !== null : resolved.whatsapp !== null;
}

async function channelStatus(
  db: DbClient,
  settings: PlatformNotificationSettings,
  platform: PlatformPlatform,
  channel: NotificationChannel,
): Promise<ChannelStatus> {
  const resolved = await resolveProviders(db, platform);
  const configured = channel === 'email' ? resolved.mail !== null : resolved.whatsapp !== null;
  const source = resolved.sources[channel];
  const enabled = settings[`${channel}.enabled`] === true;
  const mode = settings[`${channel}.mode`] === 'live' ? 'live' : 'sandbox';
  let state: ChannelState;
  if (!configured) state = 'not_configured';
  else if (!enabled) state = 'disabled';
  else if (mode === 'live' && notifyMode() === 'live') state = 'live';
  else state = 'sandbox';
  return { configured, source, enabled, mode, state };
}

export async function getStatus(db: DbClient, platform: PlatformPlatform): Promise<NotificationStatus> {
  const settings = await getSettings(db);
  return {
    globalMode: notifyMode(),
    email: await channelStatus(db, settings, platform, 'email'),
    whatsapp: await channelStatus(db, settings, platform, 'whatsapp'),
  };
}

/**
 * The single decision point for "does this message really leave the server?". Checked in order,
 * strictest first, so a vendor-admin mistake alone can never send a paid message:
 *   1. NOTIFY_MODE env (global kill switch)   2. channel enabled   3. channel mode = live
 *   4. event toggle for the channel (skipped for a test)   5. credentials configured
 * Any failure means "log, don't send".
 */
export async function resolveGate(
  db: DbClient,
  platform: PlatformPlatform,
  channel: NotificationChannel,
  event: NotificationEvent | null,
): Promise<{ send: boolean; reason?: string }> {
  if (notifyMode() !== 'live') return { send: false, reason: 'global_mode_sandbox' };
  const settings = await getSettings(db);
  if (settings[`${channel}.enabled`] !== true) return { send: false, reason: 'channel_disabled' };
  if (settings[`${channel}.mode`] !== 'live') return { send: false, reason: 'channel_mode_sandbox' };
  if (event && settings[`event.${event}.${channel}`] !== true) return { send: false, reason: 'event_disabled' };
  if (!(await isConfigured(db, platform, channel))) return { send: false, reason: 'not_configured' };
  return { send: true };
}

/** One construction path for the signup notifier, shared by the public signup routes and the
 *  vendor-admin test route, so a test exercises exactly the production gate and provider. */
/**
 * Production boot check, fail-closed: signup must be able to deliver its one-time codes.
 *  - an email provider must resolve (environment SMTP_* or complete vendor-portal credentials);
 *  - when SIGNUP_VERIFY_PHONE is on, a WhatsApp provider must resolve too;
 *  - the SMTP account must complete a handshake + login (verifySmtp; no message is sent).
 * Any failure throws. startServer() logs that error and continues, so a missing or
 * unreachable mailbox does not stop the API. The vendor-portal toggles (channel enabled /
 * live / event) are NOT enforced here — they can only be switched on from a running server — so a
 * closed gate is logged as an error instead; while it is closed, codes are neither sent nor logged.
 */
export async function assertSignupDeliveryReady(
  db: DbClient,
  platform: PlatformPlatform & { signupVerifyPhone: boolean },
  log: FastifyBaseLogger,
): Promise<void> {
  const providers = await resolveProviders(db, platform);
  if (!providers.mail) {
    throw new Error(
      'Production requires a signup email provider: set SMTP_HOST, SMTP_USER, SMTP_PASSWORD and SMTP_FROM, or save complete email credentials in the vendor portal',
    );
  }
  if (platform.signupVerifyPhone && !providers.whatsapp) {
    throw new Error(
      'SIGNUP_VERIFY_PHONE=true requires a WhatsApp provider: set WA_PLATFORM_PHONE_NUMBER_ID, WA_PLATFORM_ACCESS_TOKEN and WA_PLATFORM_OTP_TEMPLATE, or save them in the vendor portal',
    );
  }
  try {
    await verifySmtp(providers.mail);
  } catch (error) {
    throw new Error(
      `Signup email provider failed its SMTP login check: ${classifySmtpError(error, providers.mail.password).message}`,
    );
  }
  const decision = await resolveGate(db, platform, 'email', 'signup_otp');
  if (!decision.send) {
    log.error(
      { reason: decision.reason },
      'Signup verification email is switched off in the vendor portal Notifications page — no pharmacy can sign up until it is enabled',
    );
  }
}

export function buildSignupNotifier(
  db: DbClient,
  platform: PlatformPlatform,
  log: FastifyBaseLogger,
): SignupNotifier {
  const gate: NotificationGate = (channel, event) => resolveGate(db, platform, channel, event);
  return createSignupNotifier(
    {
      providers: async () => resolveProviders(db, platform),
      gate,
      // A code in a production log is a credential anyone with log access can use to sign up.
      logCodes: process.env.NODE_ENV !== 'production',
    },
    log,
  );
}

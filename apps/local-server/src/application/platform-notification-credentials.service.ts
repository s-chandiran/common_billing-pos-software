import type { PlatformWhatsappConfig, ServerConfig } from '../config/index.js';
import type { DbClient } from '../infrastructure/database/connection.js';
import { writeAuditLog } from '../infrastructure/database/audit-log.js';
import type { SmtpAccount } from '../infrastructure/email/smtp.js';
import * as secretBox from '../infrastructure/security/secret-box.js';
import { AppError } from '../shared/errors/app-error.js';

/**
 * Runtime-configurable provider credentials for the platform notifications, edited from the
 * vendor-admin Notifications page (migration 044).
 *
 *  - Plain values (host, port, username, template names…) are stored as-is.
 *  - Secrets (SMTP password, WhatsApp access token) are AES-256-GCM encrypted before they touch
 *    the table. The master key is SETTINGS_ENCRYPTION_KEY in the server environment, never in the
 *    database. Each ciphertext is bound to `platform:notification-credentials:<provider>.<key>`.
 *  - A secret is NEVER returned by any function here: views carry `configured: boolean` only.
 *  - The database config wins when it is COMPLETE; otherwise the SMTP_* / WA_PLATFORM_*
 *    environment is used. A half-filled form therefore never breaks a working .env setup.
 */

export type CredentialProvider = 'email' | 'whatsapp';
export type PlatformProviderEnv = Pick<ServerConfig, 'platformMail' | 'platformWhatsapp'>;

type FieldKind = 'string' | 'int' | 'bool';

interface FieldDef {
  secret: boolean;
  kind: FieldKind;
  /** Needed for the provider to count as configured. */
  required: boolean;
  max: number;
}

/** The only legal (provider, key) pairs. Anything else is INVALID_NOTIFICATION_SETTING. */
const FIELDS: Record<CredentialProvider, Record<string, FieldDef>> = {
  email: {
    host: { secret: false, kind: 'string', required: true, max: 255 },
    port: { secret: false, kind: 'int', required: true, max: 5 },
    secure: { secret: false, kind: 'bool', required: false, max: 5 },
    username: { secret: false, kind: 'string', required: true, max: 255 },
    password: { secret: true, kind: 'string', required: true, max: 512 },
    from_address: { secret: false, kind: 'string', required: true, max: 255 },
    from_name: { secret: false, kind: 'string', required: false, max: 120 },
  },
  whatsapp: {
    phone_number_id: { secret: false, kind: 'string', required: true, max: 64 },
    business_account_id: { secret: false, kind: 'string', required: false, max: 64 },
    access_token: { secret: true, kind: 'string', required: true, max: 512 },
    otp_template: { secret: false, kind: 'string', required: true, max: 120 },
    welcome_template: { secret: false, kind: 'string', required: false, max: 120 },
    otp_button: { secret: false, kind: 'bool', required: false, max: 5 },
    template_lang: { secret: false, kind: 'string', required: false, max: 16 },
    graph_version: { secret: false, kind: 'string', required: false, max: 16 },
  },
};

export function isCredentialProvider(value: string): value is CredentialProvider {
  return value === 'email' || value === 'whatsapp';
}

const AUDIT_ACTION = 'PLATFORM_NOTIFICATION_CREDENTIAL_SET';

function invalid(message: string): AppError {
  return new AppError('INVALID_NOTIFICATION_SETTING', message, 400);
}

function aad(provider: CredentialProvider, key: string): Buffer {
  return secretBox.aadFor('platform', 'notification-credentials', `${provider}.${key}`);
}

interface Row {
  provider: string;
  credential_key: string;
  value_plain: string | null;
  value_encrypted: Buffer | null;
}

/** One provider's decrypted-where-needed values, server-side only. Never serialise this. */
type RawValues = Record<string, string>;

async function loadRaw(db: DbClient, provider: CredentialProvider): Promise<RawValues> {
  const rows = await db.all<Row>(
    'SELECT provider, credential_key, value_plain, value_encrypted FROM platform_notification_credentials WHERE provider = ?',
    provider,
  );
  const values: RawValues = {};
  for (const row of rows) {
    const def = FIELDS[provider][row.credential_key];
    if (!def) continue;
    if (def.secret) {
      const plain = secretBox.decrypt(row.value_encrypted, aad(provider, row.credential_key));
      if (plain) values[row.credential_key] = plain;
    } else if (row.value_plain !== null && row.value_plain !== '') {
      values[row.credential_key] = row.value_plain;
    }
  }
  return values;
}

function isComplete(provider: CredentialProvider, values: RawValues): boolean {
  return Object.entries(FIELDS[provider]).every(([key, def]) => !def.required || values[key] !== undefined);
}

function toSmtp(values: RawValues): SmtpAccount {
  const port = Number.parseInt(values.port ?? '587', 10);
  return {
    host: values.host!,
    port,
    secure: values.secure === 'true' || port === 465,
    user: values.username!,
    password: values.password!,
    fromAddress: values.from_address!,
    fromName: values.from_name ?? null,
  };
}

function toWhatsapp(values: RawValues): PlatformWhatsappConfig {
  return {
    phoneNumberId: values.phone_number_id!,
    accessToken: values.access_token!,
    otpTemplate: values.otp_template!,
    welcomeTemplate: values.welcome_template ?? null,
    otpButton: values.otp_button !== 'false',
    templateLang: values.template_lang ?? 'en',
    graphVersion: values.graph_version ?? null,
  };
}

export type CredentialSource = 'database' | 'environment' | 'none';

export interface ResolvedProviders {
  mail: SmtpAccount | null;
  whatsapp: PlatformWhatsappConfig | null;
  sources: { email: CredentialSource; whatsapp: CredentialSource };
}

const CACHE_TTL_MS = 30_000;
let cache: {
  at: number;
  resolved: ResolvedProviders;
  envMail: PlatformProviderEnv['platformMail'];
  envWhatsapp: PlatformProviderEnv['platformWhatsapp'];
} | null = null;

export function invalidateCredentialsCache(): void {
  cache = null;
}

/** What the notifier actually uses right now: complete database config first, else the
 *  environment, else nothing. Contains decrypted secrets — server-side only, never returned. */
export async function resolveProviders(db: DbClient, env: PlatformProviderEnv): Promise<ResolvedProviders> {
  // Valid only for the same environment config it was built from (it is a fallback input).
  if (
    cache &&
    Date.now() - cache.at < CACHE_TTL_MS &&
    cache.envMail === env.platformMail &&
    cache.envWhatsapp === env.platformWhatsapp
  ) {
    return cache.resolved;
  }

  const emailValues = await loadRaw(db, 'email');
  const waValues = await loadRaw(db, 'whatsapp');

  const emailFromDb = isComplete('email', emailValues);
  const waFromDb = isComplete('whatsapp', waValues);

  const resolved: ResolvedProviders = {
    mail: emailFromDb ? toSmtp(emailValues) : env.platformMail,
    whatsapp: waFromDb ? toWhatsapp(waValues) : env.platformWhatsapp,
    sources: {
      email: emailFromDb ? 'database' : env.platformMail ? 'environment' : 'none',
      whatsapp: waFromDb ? 'database' : env.platformWhatsapp ? 'environment' : 'none',
    },
  };
  cache = { at: Date.now(), resolved, envMail: env.platformMail, envWhatsapp: env.platformWhatsapp };
  return resolved;
}

export interface CredentialFieldView {
  secret: boolean;
  required: boolean;
  /** Plain fields only. Never set for a secret. */
  value: string | null;
  /** Whether a database value exists. For a secret this is ALL the client ever learns. */
  configured: boolean;
}

export interface CredentialProviderView {
  /** Where the notifier is reading this provider's connection from right now. */
  source: CredentialSource;
  /** True when the database holds every required field. */
  databaseComplete: boolean;
  fields: Record<string, CredentialFieldView>;
}

export interface CredentialsView {
  /** False means secret writes will fail with 503 until SETTINGS_ENCRYPTION_KEY is set. */
  encryptionConfigured: boolean;
  email: CredentialProviderView;
  whatsapp: CredentialProviderView;
}

async function providerView(
  db: DbClient,
  provider: CredentialProvider,
  source: CredentialSource,
): Promise<CredentialProviderView> {
  const rows = await db.all<Row>(
    'SELECT provider, credential_key, value_plain, value_encrypted FROM platform_notification_credentials WHERE provider = ?',
    provider,
  );
  const byKey = new Map(rows.map((r) => [r.credential_key, r]));
  const values = await loadRaw(db, provider);
  const fields: Record<string, CredentialFieldView> = {};
  for (const [key, def] of Object.entries(FIELDS[provider])) {
    const row = byKey.get(key);
    fields[key] = {
      secret: def.secret,
      required: def.required,
      value: def.secret ? null : (row?.value_plain ?? null),
      configured: def.secret ? row?.value_encrypted != null : row?.value_plain != null && row.value_plain !== '',
    };
  }
  return { source, databaseComplete: isComplete(provider, values), fields };
}

export async function getCredentialsView(db: DbClient, env: PlatformProviderEnv): Promise<CredentialsView> {
  const resolved = await resolveProviders(db, env);
  return {
    encryptionConfigured: secretBox.isConfigured(),
    email: await providerView(db, 'email', resolved.sources.email),
    whatsapp: await providerView(db, 'whatsapp', resolved.sources.whatsapp),
  };
}

function normalizePlain(provider: CredentialProvider, key: string, def: FieldDef, value: unknown): string | null {
  if (value === null || value === '') return null; // clears a plain field
  if (def.kind === 'bool') {
    if (typeof value !== 'boolean') throw invalid(`"${provider}.${key}" must be true or false.`);
    return value ? 'true' : 'false';
  }
  if (def.kind === 'int') {
    const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw invalid(`"${provider}.${key}" must be a whole number from 1 to 65535.`);
    return String(n);
  }
  if (typeof value !== 'string') throw invalid(`"${provider}.${key}" must be text.`);
  const text = value.trim();
  if (text.length === 0) return null;
  if (text.length > def.max) throw invalid(`"${provider}.${key}" is too long (max ${def.max}).`);
  if (/[\r\n]/.test(text)) throw invalid(`"${provider}.${key}" must be a single line.`);
  return text;
}

/**
 * Validates the WHOLE patch first, then writes. Rules:
 *  - unknown field → INVALID_NOTIFICATION_SETTING; wrong type / over-long → 400;
 *  - a secret that is empty or omitted is LEFT UNCHANGED (the UI never has the old value to send
 *    back); a non-empty one is encrypted and replaces it;
 *  - a plain field that is empty or null is cleared.
 * Audit rows record provider + key + whether it was a secret — never a value.
 */
export async function updateCredentials(
  db: DbClient,
  provider: CredentialProvider,
  patch: Record<string, unknown>,
  actorUserId: string,
  auditShopId: string,
): Promise<void> {
  const defs = FIELDS[provider];
  const writes: Array<{ key: string; secret: boolean; plain: string | null; secretValue: string | null }> = [];
  for (const [key, value] of Object.entries(patch)) {
    const def = defs[key];
    if (!def) throw invalid(`Unknown ${provider} setting "${key}".`);
    if (def.secret) {
      if (value === undefined || value === null || value === '') continue;
      if (typeof value !== 'string') throw invalid(`"${provider}.${key}" must be text.`);
      if (value.length > def.max) throw invalid(`"${provider}.${key}" is too long (max ${def.max}).`);
      if (/[\r\n]/.test(value)) throw invalid(`"${provider}.${key}" must be a single line.`);
      writes.push({ key, secret: true, plain: null, secretValue: value });
    } else {
      writes.push({ key, secret: false, plain: normalizePlain(provider, key, def, value), secretValue: null });
    }
  }
  if (writes.some((w) => w.secret) && !secretBox.isConfigured()) {
    throw new AppError(
      'ENCRYPTION_NOT_CONFIGURED',
      'Secret storage is not configured on this server. Set SETTINGS_ENCRYPTION_KEY, then save again.',
      503,
    );
  }

  const now = new Date().toISOString();
  for (const write of writes) {
    if (write.secret) {
      await db.run(
        `INSERT INTO platform_notification_credentials (provider, credential_key, value_plain, value_encrypted, updated_by, updated_at)
         VALUES (?, ?, NULL, ?, ?, ?)
         ON DUPLICATE KEY UPDATE value_plain = NULL, value_encrypted = VALUES(value_encrypted),
           updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)`,
        provider,
        write.key,
        secretBox.encrypt(write.secretValue!, aad(provider, write.key)),
        actorUserId,
        now,
      );
    } else if (write.plain === null) {
      await db.run(
        'DELETE FROM platform_notification_credentials WHERE provider = ? AND credential_key = ?',
        provider,
        write.key,
      );
    } else {
      await db.run(
        `INSERT INTO platform_notification_credentials (provider, credential_key, value_plain, value_encrypted, updated_by, updated_at)
         VALUES (?, ?, ?, NULL, ?, ?)
         ON DUPLICATE KEY UPDATE value_plain = VALUES(value_plain), value_encrypted = NULL,
           updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)`,
        provider,
        write.key,
        write.plain,
        actorUserId,
        now,
      );
    }
    await writeAuditLog(db, {
      shopId: auditShopId,
      userId: actorUserId,
      action: AUDIT_ACTION,
      entityType: 'platform_notification_credential',
      entityId: `${provider}.${write.key}`.slice(0, 36),
      metadata: { provider, key: write.key, secret: write.secret },
    });
  }
  invalidateCredentialsCache();
}

/** Removes every database value for a provider, so it falls back to the environment. */
export async function clearCredentials(
  db: DbClient,
  provider: CredentialProvider,
  actorUserId: string,
  auditShopId: string,
): Promise<void> {
  await db.run('DELETE FROM platform_notification_credentials WHERE provider = ?', provider);
  await writeAuditLog(db, {
    shopId: auditShopId,
    userId: actorUserId,
    action: `${AUDIT_ACTION}_CLEARED`,
    entityType: 'platform_notification_credential',
    entityId: provider,
    metadata: { provider },
  });
  invalidateCredentialsCache();
}

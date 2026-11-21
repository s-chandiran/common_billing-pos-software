import { randomUUID } from 'node:crypto';
import type { DbClient } from '../infrastructure/database/connection.js';
import { writeAuditLog } from '../infrastructure/database/audit-log.js';
import {
  defFor,
  isGroup,
  keysForGroup,
  subKey,
  type SettingDef,
  type SettingType,
} from '../infrastructure/config/settings-registry.js';
import * as secretBox from '../infrastructure/security/secret-box.js';
import type { WhatsappConfig } from '../infrastructure/notifications/channels/types.js';
import { AppError } from '../shared/errors/app-error.js';

/**
 * Per-shop integration configuration stored in `app_settings`.
 *
 * TENANT INVARIANT: every function here takes `shopId` first and every query carries
 * `shop_id = ?`. There is no variant that reads configuration without a shop, and no
 * environment fallback for any credential — one pharmacy's WhatsApp token can never be
 * resolved for another. Secrets are additionally AAD-bound to their own
 * (shopId, group, key), so a row copied across shops decrypts to null.
 */

const RESOLVED_TTL_MS = 30_000;
const resolvedCache = new Map<string, { value: Record<string, unknown>; expiresAt: number }>();

interface SettingRow {
  setting_key: string;
  value_text: string | null;
  value_encrypted: Buffer | null;
  secret_hint: string | null;
}

/** What a route is allowed to return: a secret is reported as set-or-not, never read. */
export type MaskedSetting =
  | { key: string; isSecret: true; isSet: boolean; hint: string | null }
  | { key: string; isSecret: false; value: unknown };

function assertGroup(group: string): string {
  if (!isGroup(group)) {
    throw new AppError('UNKNOWN_SETTING_GROUP', `Unknown settings group "${group}".`, 400);
  }
  return group;
}

function coerce(type: SettingType, raw: unknown): unknown {
  if (raw == null) return null;
  switch (type) {
    case 'int':
      return Number(raw);
    case 'bool':
      return raw === true || raw === 'true' || raw === '1' || raw === 1;
    case 'json':
      return typeof raw === 'string' ? JSON.parse(raw) : raw;
    default:
      return String(raw);
  }
}

function stringify(type: SettingType, value: unknown): string | null {
  if (value == null) return null;
  return type === 'json' ? JSON.stringify(value) : String(value);
}

function validate(fullKey: string, def: SettingDef, value: unknown): void {
  if (def.enum && !def.enum.includes(String(value))) {
    throw AppError.validation(`${fullKey} must be one of: ${def.enum.join(', ')}.`);
  }
  if (def.type === 'int' && !Number.isFinite(Number(value))) {
    throw AppError.validation(`${fullKey} must be a number.`);
  }
}

async function listByGroup(db: DbClient, shopId: string, group: string): Promise<SettingRow[]> {
  return db.all<SettingRow>(
    `SELECT setting_key, value_text, value_encrypted, secret_hint
       FROM app_settings
      WHERE shop_id = ? AND setting_group = ?`,
    shopId,
    group,
  );
}

export function invalidateCache(shopId: string, group: string): void {
  resolvedCache.delete(`${shopId}:${group}`);
}

/** Test seam only: drops every cached shop/group pair. */
export function clearResolvedCache(): void {
  resolvedCache.clear();
}

/**
 * The ONLY shape a route may return. A `secret: true` key comes back as
 * `{ isSecret: true, isSet, hint }` — never the value, in any form, to any caller.
 */
export async function getGroupMasked(
  db: DbClient,
  shopId: string,
  group: string,
): Promise<MaskedSetting[]> {
  assertGroup(group);
  const rows = await listByGroup(db, shopId, group);
  const byKey = new Map(rows.map((row) => [row.setting_key, row]));

  return keysForGroup(group).map((fullKey): MaskedSetting => {
    const def = defFor(fullKey)!;
    const key = subKey(fullKey, group);
    const row = byKey.get(fullKey);

    if (def.secret) {
      const isSet = row?.value_encrypted != null;
      return { key, isSecret: true, isSet, hint: isSet ? (row?.secret_hint ?? null) : null };
    }

    if (row && row.value_text != null) {
      return { key, isSecret: false, value: coerce(def.type, row.value_text) };
    }
    return { key, isSecret: false, value: def.default ?? null };
  });
}

/**
 * Plaintext, SERVER-ONLY. Never call this from a route handler — integration-settings
 * routes return getGroupMasked() instead, and a test asserts no file under routes/
 * imports this function. The dispatcher and the email test path are the only callers.
 *
 * Cached per (shopId, group) for 30s. The cache key includes the shop precisely so one
 * pharmacy's resolved credentials can never be served for another.
 */
export async function getGroupResolved(
  db: DbClient,
  shopId: string,
  group: string,
): Promise<Record<string, unknown>> {
  assertGroup(group);
  const cacheKey = `${shopId}:${group}`;
  const cached = resolvedCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const rows = await listByGroup(db, shopId, group);
  const byKey = new Map(rows.map((row) => [row.setting_key, row]));

  const resolved: Record<string, unknown> = {};
  for (const fullKey of keysForGroup(group)) {
    const def = defFor(fullKey)!;
    const key = subKey(fullKey, group);
    const row = byKey.get(fullKey);

    if (def.secret) {
      // decrypt() never throws: a wrong key, or a ciphertext that belongs to another
      // shop (AAD mismatch), yields null and the channel reports "not configured".
      resolved[key] = row?.value_encrypted
        ? secretBox.decrypt(row.value_encrypted, secretBox.aadFor(shopId, group, fullKey))
        : null;
      continue;
    }

    resolved[key] =
      row && row.value_text != null ? coerce(def.type, row.value_text) : (def.default ?? null);
  }

  resolvedCache.set(cacheKey, { value: resolved, expiresAt: Date.now() + RESOLVED_TTL_MS });
  return resolved;
}

/** Convenience wrapper with the provider's own shape. Shop-scoped, like everything here. */
export async function getWhatsappConfig(db: DbClient, shopId: string): Promise<WhatsappConfig> {
  const resolved = await getGroupResolved(db, shopId, 'whatsapp');
  return {
    enabled: resolved.enabled === true,
    provider: (resolved.provider as string | null) ?? null,
    phone_number_id: (resolved.phone_number_id as string | null) ?? null,
    access_token: (resolved.access_token as string | null) ?? null,
    template_name: (resolved.template_name as string | null) ?? null,
    template_lang: (resolved.template_lang as string | null) ?? null,
    refill_template_name: (resolved.refill_template_name as string | null) ?? null,
    attach_pdf: resolved.attach_pdf === true,
    message_format: (resolved.message_format as string | null) ?? null,
    graph_version: (resolved.graph_version as string | null) ?? null,
  };
}

/** Plaintext email configuration. SERVER-ONLY — same rule as getWhatsappConfig. */
export interface EmailConfig {
  reportEnabled: boolean;
  reportHour: number;
  smtpHost: string | null;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string | null;
  smtpPassword: string | null;
  fromAddress: string | null;
  fromName: string | null;
  mdRecipient: string | null;
  smtpVerified: boolean;
  mdVerified: boolean;
}

export async function getEmailConfig(db: DbClient, shopId: string): Promise<EmailConfig> {
  const resolved = await getGroupResolved(db, shopId, 'email');
  const hour = Number(resolved.report_hour);
  return {
    reportEnabled: resolved.report_enabled === true,
    reportHour: Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : 21,
    smtpHost: (resolved.smtp_host as string | null) ?? null,
    smtpPort: Number(resolved.smtp_port) || 587,
    smtpSecure: resolved.smtp_secure === true,
    smtpUser: (resolved.smtp_user as string | null) ?? null,
    smtpPassword: (resolved.smtp_password as string | null) ?? null,
    fromAddress: (resolved.from_address as string | null) ?? null,
    fromName: (resolved.from_name as string | null) ?? null,
    mdRecipient: (resolved.md_recipient as string | null) ?? null,
    smtpVerified: resolved.smtp_verified === true,
    mdVerified: resolved.md_verified === true,
  };
}

/** Fields whose change means the last SMTP login no longer applies. */
const SMTP_IDENTITY = ['smtp_host', 'smtp_port', 'smtp_secure', 'smtp_user', 'from_address'] as const;

/** A saved password or a changed mailbox invalidates verification. The caller writes the flags. */
export function emailVerificationClears(
  current: EmailConfig,
  patch: SettingsPatch,
): { smtp_verified?: false; md_verified?: false } {
  const currentValues: Record<(typeof SMTP_IDENTITY)[number], unknown> = {
    smtp_host: current.smtpHost,
    smtp_port: current.smtpPort,
    smtp_secure: current.smtpSecure,
    smtp_user: current.smtpUser,
    from_address: current.fromAddress,
  };
  const smtpChanged =
    'smtp_password' in patch ||
    SMTP_IDENTITY.some((key) => key in patch && patch[key] !== currentValues[key]);
  const mdChanged = 'md_recipient' in patch && patch.md_recipient !== current.mdRecipient;
  if (smtpChanged) return { smtp_verified: false, md_verified: false };
  if (mdChanged) return { md_verified: false };
  return {};
}

export type SettingsPatch = Record<string, unknown>;

/**
 * `patch` is `{ subKey: value | null }`. A key absent from the patch is untouched —
 * that is what lets the UI submit the form without re-typing the access token. `null`
 * clears a key. Secrets are encrypted before storage and never echoed back.
 *
 * Every key written produces an audit row recording the group, the key and whether it
 * was a secret. The VALUE IS NEVER AUDITED.
 */
export async function setGroup(
  db: DbClient,
  shopId: string,
  group: string,
  patch: SettingsPatch,
  actorUserId: string | null,
): Promise<void> {
  assertGroup(group);
  const allowed = new Set(keysForGroup(group).map((key) => subKey(key, group)));

  for (const [key, value] of Object.entries(patch ?? {})) {
    if (!allowed.has(key)) {
      throw new AppError('UNKNOWN_SETTING', `Unknown setting "${group}.${key}".`, 400);
    }
    const fullKey = `${group}.${key}`;
    const def = defFor(fullKey)!;

    let valueText: string | null = null;
    let valueEncrypted: Buffer | null = null;
    let secretHint: string | null = null;

    if (value !== null) {
      validate(fullKey, def, value);
      if (def.secret) {
        valueEncrypted = secretBox.encrypt(String(value), secretBox.aadFor(shopId, group, fullKey));
        secretHint = secretBox.hintFor(String(value));
      } else {
        valueText = stringify(def.type, value);
      }
    }

    const now = new Date().toISOString();
    await db.run(
      `INSERT INTO app_settings (
         id, shop_id, setting_group, setting_key, value_type, value_text, value_encrypted,
         is_secret, secret_hint, updated_by_user_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         value_type = VALUES(value_type),
         value_text = VALUES(value_text),
         value_encrypted = VALUES(value_encrypted),
         is_secret = VALUES(is_secret),
         secret_hint = VALUES(secret_hint),
         updated_by_user_id = VALUES(updated_by_user_id),
         updated_at = VALUES(updated_at)`,
      randomUUID(),
      shopId,
      group,
      fullKey,
      def.type,
      valueText,
      valueEncrypted,
      def.secret ? 1 : 0,
      secretHint,
      actorUserId,
      now,
      now,
    );

    await writeAuditLog(db, {
      shopId,
      userId: actorUserId,
      action: value === null ? 'INTEGRATION_SETTING_CLEARED' : 'INTEGRATION_SETTING_SET',
      entityType: 'app_setting',
      entityId: fullKey,
      metadata: { group, key, isSecret: def.secret === true },
    });
  }

  invalidateCache(shopId, group);
}

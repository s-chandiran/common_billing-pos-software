/**
 * Whitelist of every key that may be stored in `app_settings`. An unregistered key is
 * rejected on write, so a typo cannot quietly create a setting nothing ever reads.
 *
 * Mirrors the `UPDATABLE_COLUMNS` idiom already used elsewhere in this codebase, and
 * the reference implementation in D:\projects\Hotel (server/config/settingsRegistry.js).
 *
 * NOTE, and this is load-bearing: there is deliberately **no `envFallback`** on any
 * credential key. The Hotel reference has one; copying it here would create a global
 * WhatsApp credential shared by every pharmacy on the database, which is exactly the
 * multi-tenancy invariant this feature must not break. Credentials come from
 * `app_settings` scoped to one `shop_id`, or the channel does not send.
 */

import { DEFAULT_GRAPH_VERSION } from '../notifications/channels/whatsapp-meta-cloud.js';

export type SettingType = 'string' | 'int' | 'bool' | 'json';

export interface SettingDef {
  type: SettingType;
  default?: unknown;
  /** Stored encrypted; never returned by any route, in any shape. */
  secret?: boolean;
  enum?: string[];
}

export const SETTING_DEFS: Record<string, SettingDef> = {
  'whatsapp.enabled': { type: 'bool', default: false },
  'whatsapp.provider': { type: 'string', default: 'meta_cloud', enum: ['meta_cloud'] },
  'whatsapp.phone_number_id': { type: 'string' },
  'whatsapp.access_token': { type: 'string', secret: true },
  'whatsapp.template_name': { type: 'string' },
  'whatsapp.template_lang': { type: 'string', default: 'en' },
  'whatsapp.attach_pdf': { type: 'bool', default: true },
  // Approved Meta template for the monthly refill reminder. Body {{1}} shop name,
  // {{2}} customer name, {{3}} medicine list. The invoice template is never reused.
  'whatsapp.refill_template_name': { type: 'string' },

  // Meta deprecates Graph versions on roughly a two-year cycle. Keeping this as
  // configuration rather than a buried constant makes a version bump an ops action
  // instead of a code release. See docs/ARCHITECTURE.md § WhatsApp notifications.
  'whatsapp.graph_version': { type: 'string', default: DEFAULT_GRAPH_VERSION },

  // There is deliberately no `whatsapp.default_country_code`. Resolving it would pull
  // integration configuration into createSaleAtomic(), and nothing inside the sale
  // transaction may read or decrypt app_settings. The country code is a constant in
  // infrastructure/notifications/phone.ts.

  'notifications.on_sale_completed': { type: 'bool', default: true },
  'notifications.min_total_paise': { type: 'int', default: 0 },

  // Monthly refill reminder (independent of the bill notification above). Send day is
  // 1-28 so it exists in every month; hour is shop-local (Asia/Kolkata).
  'notifications.refill_enabled': { type: 'bool', default: false },
  'notifications.refill_send_day': { type: 'int', default: 25 },
  'notifications.refill_send_hour': { type: 'int', default: 10 },

  // Daily sales email to the pharmacy's MD. Credentials are per shop, same rule as
  // WhatsApp: no environment fallback. `smtp_verified` and `md_verified` are written
  // only by the test-connection and test-email routes — they are not in the client
  // patch schema, so a caller cannot mark an address verified without a real send.
  'email.report_enabled': { type: 'bool', default: false },
  'email.report_hour': { type: 'int', default: 21 },
  'email.smtp_host': { type: 'string' },
  'email.smtp_port': { type: 'int', default: 587 },
  'email.smtp_secure': { type: 'bool', default: false },
  'email.smtp_user': { type: 'string' },
  'email.smtp_password': { type: 'string', secret: true },
  'email.from_address': { type: 'string' },
  'email.from_name': { type: 'string' },
  'email.md_recipient': { type: 'string' },
  'email.smtp_verified': { type: 'bool', default: false },
  'email.md_verified': { type: 'bool', default: false },
};

export const GROUPS = ['whatsapp', 'notifications', 'email'] as const;
export type SettingGroup = (typeof GROUPS)[number];

export function isGroup(value: string): value is SettingGroup {
  return (GROUPS as readonly string[]).includes(value);
}

export function keysForGroup(group: string): string[] {
  const prefix = `${group}.`;
  return Object.keys(SETTING_DEFS).filter((key) => key.startsWith(prefix));
}

export function defFor(key: string): SettingDef | null {
  return SETTING_DEFS[key] ?? null;
}

/** `whatsapp.access_token` -> `access_token`. */
export function subKey(fullKey: string, group: string): string {
  return fullKey.slice(group.length + 1);
}

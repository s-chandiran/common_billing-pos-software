import { randomBytes, randomUUID } from 'node:crypto';
import { AppError } from '../shared/errors/app-error.js';
import type { DbClient } from '../infrastructure/database/connection.js';

const TENANT_ADMIN_ROLE_ID = 'role-super-admin';
const DEFAULT_TERMINAL_NAME = 'Counter 1';

export interface LicensePlanRow {
  code: string;
  display_name: string;
  duration_days: number;
  price_paise: number;
  is_active: number;
}

export function generateLicenseKey(): string {
  return randomBytes(16).toString('hex');
}

export async function getPlanRow(db: DbClient, planCode: string): Promise<LicensePlanRow | null> {
  const row = await db.get<LicensePlanRow>(
    'SELECT code, display_name, duration_days, price_paise, is_active FROM license_plans WHERE code = ? AND is_active = 1',
    planCode,
  );
  return row ?? null;
}

export interface ProvisionTenantInput {
  tenantCode: string;
  displayName: string;
  contactName?: string | null | undefined;
  contactPhone?: string | null | undefined;
  contactEmail?: string | null | undefined;
  adminUsername: string;
  /** Login identifiers for the admin user. Globally unique when set; the
   *  vendor-admin path leaves them null, self-service signup sets both. */
  adminEmail?: string | null | undefined;
  adminPhone?: string | null | undefined;
  /** Already hashed by the caller — argon2 is deliberately CPU-bound and must
   *  not run while a database transaction is held open. */
  passwordHash: string;
}

export interface ProvisionedTenant {
  tenantId: string;
  shopId: string;
  terminalId: string;
  userId: string;
  licenseId: string;
  tenantCode: string;
  displayName: string;
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
}

/** Creates a tenant and everything it needs to be usable: its first shop, a
 *  default terminal, its first admin user, and a TRIAL licence.
 *
 *  Transaction-neutral by design: it takes the caller's transaction-bound
 *  DbClient and issues no BEGIN/COMMIT/ROLLBACK of its own. The caller owns the
 *  boundary, so self-service signup can commit provisioning *and* the new
 *  pharmacy's first session together — if this opened its own transaction, a
 *  failure after it returned would leave a committed pharmacy whose signup
 *  reported failure.
 *
 *  The first licence is always TRIAL, computed server-side from `license_plans`
 *  — never a client-supplied expiry — so every tenant gets exactly the current
 *  trial terms and TRIAL can never be granted twice. */
export async function provisionTenant(
  db: DbClient,
  input: ProvisionTenantInput,
): Promise<ProvisionedTenant> {
  const normalizedCode = input.tenantCode.trim().toUpperCase();

  const tenantId = randomUUID();
  const shopId = randomUUID();
  const terminalId = randomUUID();
  const userId = randomUUID();
  const licenseId = randomUUID();

  const now = new Date().toISOString();

  const existing = await db.get<{ id: string }>(
    'SELECT id FROM tenants WHERE tenant_code = ?',
    normalizedCode,
  );
  if (existing) {
    throw AppError.conflict(
      `A pharmacy is already registered with the code "${normalizedCode}". Please choose a different Pharmacy Code.`,
    );
  }

  await db.run(
    `INSERT INTO tenants (id, tenant_code, display_name, contact_name, contact_phone, contact_email, is_active, is_system_tenant, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?, ?)`,
    tenantId,
    normalizedCode,
    input.displayName,
    input.contactName ?? null,
    input.contactPhone ?? null,
    input.contactEmail ?? null,
    now,
    now,
  );

  await db.run(
    `INSERT INTO shops (id, tenant_id, name, business_type, tax_config_json, invoice_prefix, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    shopId,
    tenantId,
    input.displayName,
    'PHARMACY',
    JSON.stringify({ defaultTaxPercent: 0 }),
    'INV',
    now,
    now,
  );

  await db.run(
    `INSERT INTO terminals (id, shop_id, name, is_active, created_at)
     VALUES (?, ?, ?, 1, ?)`,
    terminalId,
    shopId,
    DEFAULT_TERMINAL_NAME,
    now,
  );

  await db.run(
    `INSERT INTO users (id, shop_id, username, email, phone, password_hash, display_name, role_id, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    userId,
    shopId,
    input.adminUsername,
    input.adminEmail ?? null,
    input.adminPhone ?? null,
    input.passwordHash,
    `${input.displayName} Admin`,
    TENANT_ADMIN_ROLE_ID,
    now,
    now,
  );

  const trialPlan = await getPlanRow(db, 'TRIAL');
  if (!trialPlan) {
    throw AppError.internal('TRIAL license plan is not configured');
  }
  const trialExpiresAt = new Date(
    Date.now() + trialPlan.duration_days * 24 * 60 * 60 * 1000,
  ).toISOString();

  await db.run(
    `INSERT INTO licenses (id, tenant_id, license_key, issued_at, expires_at, status, plan_code, price_paise, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?)`,
    licenseId,
    tenantId,
    generateLicenseKey(),
    now,
    trialExpiresAt,
    trialPlan.code,
    trialPlan.price_paise,
    now,
    now,
  );

  return {
    tenantId,
    shopId,
    terminalId,
    userId,
    licenseId,
    tenantCode: normalizedCode,
    displayName: input.displayName,
    contactName: input.contactName ?? null,
    contactPhone: input.contactPhone ?? null,
    contactEmail: input.contactEmail ?? null,
  };
}

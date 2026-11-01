import { randomUUID } from 'node:crypto';
import { hashPassword } from '../infrastructure/auth/password.js';
import {
  generateLicenseKey,
  getPlanRow,
  provisionTenant,
  type LicensePlanRow,
} from './tenant-provisioning.service.js';
import { AppError } from '../shared/errors/app-error.js';
import type { DbClient } from '../infrastructure/database/connection.js';
import { runInTransaction } from '../infrastructure/database/connection.js';
import type { Pool } from 'mysql2/promise';

export interface TenantSummary {
  id: string;
  tenantCode: string;
  displayName: string;
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  isActive: boolean;
  isSystemTenant: boolean;
  currentLicense: {
    id: string;
    expiresAt: string;
    status: 'ACTIVE' | 'REVOKED';
    planCode: string | null;
    pricePaise: number | null;
    paymentNote: string | null;
  } | null;
}

export interface LicensePlanSummary {
  code: string;
  displayName: string;
  durationDays: number;
  pricePaise: number;
  renewable: boolean;
}

interface TenantRow {
  id: string;
  tenant_code: string;
  display_name: string;
  contact_name: string | null;
  contact_phone: string | null;
  contact_email: string | null;
  is_active: number;
  is_system_tenant: number;
}

interface LicenseRow {
  id: string;
  expires_at: string;
  status: 'ACTIVE' | 'REVOKED';
  plan_code: string | null;
  price_paise: number | null;
  payment_note: string | null;
}

async function getCurrentLicenseRow(db: DbClient, tenantId: string): Promise<LicenseRow | null> {
  const row = await db.get<LicenseRow>(
    `SELECT id, expires_at, status, plan_code, price_paise, payment_note FROM licenses
     WHERE tenant_id = ?
     ORDER BY issued_at DESC, created_at DESC, id DESC
     LIMIT 1`,
    tenantId,
  );
  return row ?? null;
}

function toSummary(row: TenantRow, license: LicenseRow | null): TenantSummary {
  return {
    id: row.id,
    tenantCode: row.tenant_code,
    displayName: row.display_name,
    contactName: row.contact_name,
    contactPhone: row.contact_phone,
    contactEmail: row.contact_email,
    isActive: row.is_active === 1,
    isSystemTenant: row.is_system_tenant === 1,
    currentLicense: license
      ? {
          id: license.id,
          expiresAt: license.expires_at,
          status: license.status,
          planCode: license.plan_code,
          pricePaise: license.price_paise,
          paymentNote: license.payment_note,
        }
      : null,
  };
}

export async function listTenants(db: DbClient): Promise<TenantSummary[]> {
  const rows = await db.all<TenantRow>(
    `SELECT id, tenant_code, display_name, contact_name, contact_phone, contact_email, is_active, is_system_tenant
     FROM tenants ORDER BY created_at DESC`,
  );
  const summaries: TenantSummary[] = [];
  for (const row of rows) {
    const license = await getCurrentLicenseRow(db, row.id);
    summaries.push(toSummary(row, license));
  }
  return summaries;
}

export async function getTenantDetail(db: DbClient, tenantId: string): Promise<TenantSummary | null> {
  const row = await db.get<TenantRow>(
    `SELECT id, tenant_code, display_name, contact_name, contact_phone, contact_email, is_active, is_system_tenant
     FROM tenants WHERE id = ?`,
    tenantId,
  );
  if (!row) return null;
  const license = await getCurrentLicenseRow(db, row.id);
  return toSummary(row, license);
}

/** Confirms tenantId exists (404 otherwise) — no system-tenant restriction. Shared by
 *  tenant-admin-ops.service.ts's user/sales/activity queries, which are all read/write
 *  operations that make sense for the SYSTEM tenant too (it has its own vendor-admin user). */
export async function assertTenantExists(db: DbClient, tenantId: string): Promise<void> {
  const row = await db.get<{ id: string }>('SELECT id FROM tenants WHERE id = ?', tenantId);
  if (!row) {
    throw AppError.notFound('Tenant not found');
  }
}

async function assertNotSystemTenant(db: DbClient, tenantId: string, action: string): Promise<void> {
  const row = await db.get<{ is_system_tenant: number }>(
    'SELECT is_system_tenant FROM tenants WHERE id = ?',
    tenantId,
  );
  if (!row) {
    throw AppError.notFound('Tenant not found');
  }
  if (row.is_system_tenant === 1) {
    throw new AppError('SYSTEM_TENANT_PROTECTED', `The SYSTEM tenant cannot ${action}.`, 409);
  }
}

/** Creates a tenant, its first shop, a default terminal, its first admin
 *  user, and an initial license — all inside one transaction, since a
 *  partial failure would otherwise leave an orphaned, unusable tenant.
 *
 *  This function owns the transaction; the actual rows are written by
 *  provisionTenant(), which is transaction-neutral so self-service signup can
 *  reuse it inside a wider transaction of its own. */
export async function createTenant(
  pool: Pool,
  input: {
    tenantCode: string;
    displayName: string;
    contactName?: string | null | undefined;
    contactPhone?: string | null | undefined;
    contactEmail?: string | null | undefined;
    adminUsername: string;
    adminPassword: string;
  },
): Promise<TenantSummary> {
  const passwordHash = await hashPassword(input.adminPassword);

  return runInTransaction(pool, async (db) => {
    const provisioned = await provisionTenant(db, {
      tenantCode: input.tenantCode,
      displayName: input.displayName,
      contactName: input.contactName,
      contactPhone: input.contactPhone,
      contactEmail: input.contactEmail,
      adminUsername: input.adminUsername,
      passwordHash,
    });

    const license = await getCurrentLicenseRow(db, provisioned.tenantId);
    return toSummary(
      {
        id: provisioned.tenantId,
        tenant_code: provisioned.tenantCode,
        display_name: provisioned.displayName,
        contact_name: provisioned.contactName,
        contact_phone: provisioned.contactPhone,
        contact_email: provisioned.contactEmail,
        is_active: 1,
        is_system_tenant: 0,
      },
      license,
    );
  });
}

export async function setTenantActive(db: DbClient, tenantId: string, isActive: boolean): Promise<TenantSummary> {
  await assertNotSystemTenant(db, tenantId, 'be disabled or re-enabled');
  await db.run('UPDATE tenants SET is_active = ?, updated_at = ? WHERE id = ?', isActive ? 1 : 0, new Date().toISOString(), tenantId);
  const detail = await getTenantDetail(db, tenantId);
  if (!detail) throw AppError.notFound('Tenant not found');
  return detail;
}

/** Locks the target tenant row first (not the license row — there may be no
 *  prior license to lock), then reads the current license and inserts the
 *  new one, all inside one transaction. Serializes concurrent renewals even
 *  when this is the tenant's first license. */
export async function issueLicense(
  pool: Pool,
  tenantId: string,
  input: { expiresAt: string; notes?: string | null | undefined },
): Promise<TenantSummary> {
  return runInTransaction(pool, async (db) => {
    const tenant = await db.get<{ id: string; is_system_tenant: number }>(
      'SELECT id, is_system_tenant FROM tenants WHERE id = ? FOR UPDATE',
      tenantId,
    );
    if (!tenant) {
      throw AppError.notFound('Tenant not found');
    }
    if (tenant.is_system_tenant === 1) {
      throw new AppError('SYSTEM_TENANT_PROTECTED', 'The SYSTEM tenant cannot receive a license.', 409);
    }

    const now = new Date().toISOString();
    await db.run(
      `INSERT INTO licenses (id, tenant_id, license_key, issued_at, expires_at, status, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?)`,
      randomUUID(),
      tenantId,
      generateLicenseKey(),
      now,
      input.expiresAt,
      input.notes ?? null,
      now,
      now,
    );

    const detail = await getTenantDetail(db, tenantId);
    if (!detail) throw AppError.notFound('Tenant not found');
    return detail;
  });
}

export async function listActivePlans(db: DbClient): Promise<LicensePlanSummary[]> {
  const rows = await db.all<LicensePlanRow>(
    'SELECT code, display_name, duration_days, price_paise, is_active FROM license_plans WHERE is_active = 1 ORDER BY duration_days ASC',
  );
  return rows.map((row) => ({
    code: row.code,
    displayName: row.display_name,
    durationDays: row.duration_days,
    pricePaise: row.price_paise,
    renewable: row.code !== 'TRIAL',
  }));
}

/** Manual UPI/cash renewal — no payment gateway. Extends from
 *  max(now, currentExpiry) by the plan's duration, snapshotting the plan's
 *  current price onto the new license row so a later price change never
 *  rewrites what a historical license was actually charged. Append-only,
 *  same pattern as issueLicense() — never updates a prior license row. */
export async function renewLicense(
  pool: Pool,
  tenantId: string,
  input: { planCode: string; paymentNote?: string | null | undefined },
): Promise<TenantSummary> {
  return runInTransaction(pool, async (db) => {
    await extendLicenseWithin(db, tenantId, input);
    const detail = await getTenantDetail(db, tenantId);
    if (!detail) throw AppError.notFound('Tenant not found');
    return detail;
  });
}

/** The one place a paid license is extended. Transaction-neutral: runs on the caller's
 *  transaction so a renewal request can be approved atomically with the license it creates
 *  (renewal-requests.service.ts). Locks the tenant row, so callers needing several locks must
 *  take the tenant lock first. Returns the new license id. Callers invalidate the license cache
 *  after commit. */
export async function extendLicenseWithin(
  db: DbClient,
  tenantId: string,
  input: { planCode: string; paymentNote?: string | null | undefined },
): Promise<{ licenseId: string }> {
  if (input.planCode === 'TRIAL') {
    throw new AppError('TRIAL_NOT_RENEWABLE', 'The trial plan cannot be renewed.', 409);
  }

  const tenant = await db.get<{ id: string; is_system_tenant: number }>(
    'SELECT id, is_system_tenant FROM tenants WHERE id = ? FOR UPDATE',
    tenantId,
  );
  if (!tenant) {
    throw AppError.notFound('Tenant not found');
  }
  if (tenant.is_system_tenant === 1) {
    throw new AppError('SYSTEM_TENANT_PROTECTED', 'The SYSTEM tenant cannot receive a license.', 409);
  }

  const plan = await getPlanRow(db, input.planCode);
  if (!plan) {
    throw AppError.notFound(`License plan "${input.planCode}" not found or inactive`);
  }

  const now = new Date();
  const currentLicense = await getCurrentLicenseRow(db, tenantId);
  const currentExpiry = currentLicense ? new Date(currentLicense.expires_at) : now;
  const base = currentExpiry.getTime() > now.getTime() ? currentExpiry : now;
  const newExpiresAt = new Date(
    base.getTime() + plan.duration_days * 24 * 60 * 60 * 1000,
  ).toISOString();
  const nowIso = now.toISOString();
  const licenseId = randomUUID();

  await db.run(
    `INSERT INTO licenses (id, tenant_id, license_key, issued_at, expires_at, status, plan_code, price_paise, payment_note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?)`,
    licenseId,
    tenantId,
    generateLicenseKey(),
    nowIso,
    newExpiresAt,
    plan.code,
    plan.price_paise,
    input.paymentNote ?? null,
    nowIso,
    nowIso,
  );

  return { licenseId };
}

export async function revokeLicense(db: DbClient, tenantId: string, licenseId: string): Promise<TenantSummary> {
  await assertNotSystemTenant(db, tenantId, 'have a license revoked');

  const license = await db.get<{ id: string; tenant_id: string }>(
    'SELECT id, tenant_id FROM licenses WHERE id = ?',
    licenseId,
  );
  if (!license || license.tenant_id !== tenantId) {
    throw AppError.notFound('License not found for this tenant');
  }

  await db.run('UPDATE licenses SET status = ?, updated_at = ? WHERE id = ?', 'REVOKED', new Date().toISOString(), licenseId);

  const detail = await getTenantDetail(db, tenantId);
  if (!detail) throw AppError.notFound('Tenant not found');
  return detail;
}

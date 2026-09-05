import { randomBytes, randomUUID } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import { AppError } from '../shared/errors/app-error.js';
import type { DbClient } from '../infrastructure/database/connection.js';
import { runInTransaction } from '../infrastructure/database/connection.js';
import type { Pool } from 'mysql2/promise';

const TENANT_ADMIN_ROLE_ID = 'role-super-admin';
const DEFAULT_TERMINAL_NAME = 'Counter 1';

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
  } | null;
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
}

async function getCurrentLicenseRow(db: DbClient, tenantId: string): Promise<LicenseRow | null> {
  const row = await db.get<LicenseRow>(
    `SELECT id, expires_at, status FROM licenses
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
      ? { id: license.id, expiresAt: license.expires_at, status: license.status }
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

function generateLicenseKey(): string {
  return randomBytes(16).toString('hex');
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
 *  partial failure would otherwise leave an orphaned, unusable tenant. */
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
    licenseExpiresAt: string;
  },
): Promise<TenantSummary> {
  const normalizedCode = input.tenantCode.trim().toUpperCase();

  const tenantId = randomUUID();
  const shopId = randomUUID();
  const terminalId = randomUUID();
  const userId = randomUUID();
  const licenseId = randomUUID();

  const passwordHash = await hash(input.adminPassword, {
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });

  return runInTransaction(pool, async (db) => {
    const now = new Date().toISOString();

    const existing = await db.get<{ id: string }>(
      'SELECT id FROM tenants WHERE tenant_code = ?',
      normalizedCode,
    );
    if (existing) {
      throw AppError.conflict(`Pharmacy code "${normalizedCode}" is already in use`);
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
      `INSERT INTO users (id, shop_id, username, password_hash, display_name, role_id, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      userId,
      shopId,
      input.adminUsername,
      passwordHash,
      `${input.displayName} Admin`,
      TENANT_ADMIN_ROLE_ID,
      now,
      now,
    );

    await db.run(
      `INSERT INTO licenses (id, tenant_id, license_key, issued_at, expires_at, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
      licenseId,
      tenantId,
      generateLicenseKey(),
      now,
      input.licenseExpiresAt,
      now,
      now,
    );

    const license = await getCurrentLicenseRow(db, tenantId);
    return toSummary(
      {
        id: tenantId,
        tenant_code: normalizedCode,
        display_name: input.displayName,
        contact_name: input.contactName ?? null,
        contact_phone: input.contactPhone ?? null,
        contact_email: input.contactEmail ?? null,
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

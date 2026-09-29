import { randomUUID } from 'node:crypto';
import type { Pool } from 'mysql2/promise';
import { hashPassword } from '../infrastructure/auth/password.js';
import { AppError } from '../shared/errors/app-error.js';
import type { DbClient } from '../infrastructure/database/connection.js';
import { runInTransaction, isDuplicateKeyError } from '../infrastructure/database/connection.js';
import { assertTenantExists } from './tenant-admin.service.js';
import { ASSIGNABLE_SHOP_ROLE_IDS } from './assignable-roles.js';
import { includedUserSeats, usedSeatCountForTenant } from './user-seats.service.js';

export interface TenantUserSummary {
  id: string;
  shopId: string;
  shopName: string;
  username: string;
  displayName: string;
  roleId: string;
  roleName: string;
  isActive: boolean;
  email: string | null;
  phone: string | null;
  createdAt: string;
}

interface TenantUserRow {
  id: string;
  shop_id: string;
  shop_name: string;
  username: string;
  display_name: string;
  role_id: string;
  role_name: string;
  is_active: number;
  email: string | null;
  phone: string | null;
  created_at: string;
}

function toTenantUserSummary(row: TenantUserRow): TenantUserSummary {
  return {
    id: row.id,
    shopId: row.shop_id,
    shopName: row.shop_name,
    username: row.username,
    displayName: row.display_name,
    roleId: row.role_id,
    roleName: row.role_name,
    isActive: row.is_active === 1,
    email: row.email,
    phone: row.phone,
    createdAt: row.created_at,
  };
}

/** Lists every user across every shop belonging to this tenant. A tenant may have more than
 *  one shop, so this joins through shops.tenant_id rather than assuming a single shop_id —
 *  the same pattern SqliteUserRepository.findByUsernameInTenant already uses for login. */
export async function listTenantUsers(db: DbClient, tenantId: string): Promise<TenantUserSummary[]> {
  await assertTenantExists(db, tenantId);
  const rows = await db.all<TenantUserRow>(
    `SELECT u.id, u.shop_id, s.name AS shop_name, u.username, u.display_name,
            u.role_id, r.name AS role_name, u.is_active, u.email, u.phone, u.created_at
     FROM users u
     JOIN shops s ON s.id = u.shop_id
     JOIN roles r ON r.id = u.role_id
     WHERE s.tenant_id = ?
     ORDER BY s.name ASC, u.created_at ASC`,
    tenantId,
  );
  return rows.map(toTenantUserSummary);
}

export interface CreateTenantUserInput {
  shopId: string;
  username: string;
  displayName: string;
  password: string;
  roleId: string;
  email?: string | null | undefined;
  phone?: string | null | undefined;
}

/** Creates an additional login for one of the tenant's shops. Never lets the caller hand out
 *  role-super-admin or role-vendor-admin (see ASSIGNABLE_SHOP_ROLE_IDS), and verifies the
 *  target shopId actually belongs to tenantId before inserting — a shopId from the request
 *  body is never proof of ownership. Also enforces the tenant's paid user-seat entitlement
 *  (user-seats.service.ts) — the vendor portal can raise the entitlement via
 *  setExtraUserSeats(), but cannot bypass it here. */
export async function createTenantUser(
  pool: Pool,
  tenantId: string,
  input: CreateTenantUserInput,
): Promise<TenantUserSummary> {
  if (!ASSIGNABLE_SHOP_ROLE_IDS.has(input.roleId)) {
    throw AppError.validation('Role not assignable via this endpoint');
  }

  // argon2 is deliberately CPU-bound — must not run while a transaction holds a connection open.
  const passwordHash = await hashPassword(input.password);

  return runInTransaction(pool, async (tx) => {
    // FOR UPDATE serializes concurrent creates on the same tenant against the seat check
    // below, mirroring terminal.service.ts's lockTenant().
    const tenant = await tx.get<{ id: string }>('SELECT id FROM tenants WHERE id = ? FOR UPDATE', tenantId);
    if (!tenant) {
      throw AppError.notFound('Tenant not found');
    }

    const shop = await tx.get<{ id: string; name: string }>(
      'SELECT id, name FROM shops WHERE id = ? AND tenant_id = ?',
      input.shopId,
      tenantId,
    );
    if (!shop) {
      throw AppError.notFound('Shop not found for this tenant');
    }

    const total = await includedUserSeats(tx, tenantId);
    const tenantRow = await tx.get<{ extra_user_seats: number }>(
      'SELECT extra_user_seats FROM tenants WHERE id = ?',
      tenantId,
    );
    const entitlement = total + Number(tenantRow?.extra_user_seats ?? 0);
    if ((await usedSeatCountForTenant(tx, tenantId)) >= entitlement) {
      throw new AppError(
        'USER_SEAT_LIMIT_REACHED',
        `This pharmacy's plan includes ${entitlement} user${entitlement === 1 ? '' : 's'}. ` +
          'Grant an additional seat before creating another login.',
        409,
        { entitlement },
      );
    }

    const userId = randomUUID();
    const now = new Date().toISOString();

    try {
      await tx.run(
        `INSERT INTO users (id, shop_id, username, email, phone, password_hash, display_name, role_id, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        userId,
        input.shopId,
        input.username,
        input.email ?? null,
        input.phone ?? null,
        passwordHash,
        input.displayName,
        input.roleId,
        now,
        now,
      );
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw AppError.conflict('Username already exists in this pharmacy shop');
      }
      throw err;
    }

    const role = await tx.get<{ name: string }>('SELECT name FROM roles WHERE id = ?', input.roleId);

    return toTenantUserSummary({
      id: userId,
      shop_id: input.shopId,
      shop_name: shop.name,
      username: input.username,
      display_name: input.displayName,
      role_id: input.roleId,
      role_name: role?.name ?? input.roleId,
      is_active: 1,
      email: input.email ?? null,
      phone: input.phone ?? null,
      created_at: now,
    });
  });
}

/** Sets a user's password directly (no email/token flow — there is no email/SMS transport in
 *  this codebase). Verifies the user belongs to this tenant first, then revokes every active
 *  session for that user so the reset takes effect immediately rather than leaving an old
 *  access/refresh token valid until it naturally expires. */
export async function resetTenantUserPassword(
  db: DbClient,
  tenantId: string,
  userId: string,
  newPasswordHash: string,
): Promise<void> {
  const user = await db.get<{ id: string }>(
    `SELECT u.id FROM users u JOIN shops s ON s.id = u.shop_id WHERE u.id = ? AND s.tenant_id = ?`,
    userId,
    tenantId,
  );
  if (!user) {
    throw AppError.notFound('User not found for this tenant');
  }

  const now = new Date().toISOString();
  await db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', newPasswordHash, now, userId);
  await db.run(
    'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
    now,
    userId,
  );
}

export interface TenantSaleSummary {
  id: string;
  shopId: string;
  shopName: string;
  invoiceNumber: string;
  status: string;
  totalPaise: number;
  createdAt: string;
}

interface TenantSaleRow {
  id: string;
  shop_id: string;
  shop_name: string;
  invoice_number: string;
  status: string;
  total_paise: number;
  created_at: string;
}

export interface TenantListResult<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

/** Tenant-wide, paginated. A tenant may have multiple shops, so this joins shops.tenant_id
 *  rather than looping per shop_id — sales/purchase_invoices carry no tenant_id column of
 *  their own (shops.tenant_id is the only tenant-scoping column in the schema). Always
 *  paginated: pageSize is hard-capped at the Zod layer, never an unbounded list. */
export async function listTenantSales(
  db: DbClient,
  tenantId: string,
  page: number,
  pageSize: number,
): Promise<TenantListResult<TenantSaleSummary>> {
  await assertTenantExists(db, tenantId);
  const offset = (page - 1) * pageSize;

  const rows = await db.all<TenantSaleRow>(
    `SELECT sa.id, sa.shop_id, s.name AS shop_name, sa.invoice_number, sa.status, sa.total_paise, sa.created_at
     FROM sales sa
     JOIN shops s ON s.id = sa.shop_id
     WHERE s.tenant_id = ?
     ORDER BY sa.created_at DESC
     LIMIT ? OFFSET ?`,
    tenantId,
    pageSize,
    offset,
  );
  const countRow = await db.get<{ total: number }>(
    `SELECT COUNT(*) AS total FROM sales sa JOIN shops s ON s.id = sa.shop_id WHERE s.tenant_id = ?`,
    tenantId,
  );

  return {
    items: rows.map((row) => ({
      id: row.id,
      shopId: row.shop_id,
      shopName: row.shop_name,
      invoiceNumber: row.invoice_number,
      status: row.status,
      totalPaise: row.total_paise,
      createdAt: row.created_at,
    })),
    page,
    pageSize,
    total: countRow?.total ?? 0,
  };
}

export interface TenantPurchaseInvoiceSummary {
  id: string;
  shopId: string;
  shopName: string;
  billNo: string;
  billDate: string;
  supplierName: string;
  status: string;
  grandTotalPaise: number;
  createdAt: string;
}

interface TenantPurchaseInvoiceRow {
  id: string;
  shop_id: string;
  shop_name: string;
  bill_no: string;
  bill_date: string;
  supplier_name: string;
  status: string;
  grand_total_paise: number;
  created_at: string;
}

export async function listTenantPurchaseInvoices(
  db: DbClient,
  tenantId: string,
  page: number,
  pageSize: number,
): Promise<TenantListResult<TenantPurchaseInvoiceSummary>> {
  await assertTenantExists(db, tenantId);
  const offset = (page - 1) * pageSize;

  const rows = await db.all<TenantPurchaseInvoiceRow>(
    `SELECT pi.id, pi.shop_id, s.name AS shop_name, pi.bill_no, pi.bill_date, pi.supplier_name,
            pi.status, pi.grand_total_paise, pi.created_at
     FROM purchase_invoices pi
     JOIN shops s ON s.id = pi.shop_id
     WHERE s.tenant_id = ?
     ORDER BY pi.created_at DESC
     LIMIT ? OFFSET ?`,
    tenantId,
    pageSize,
    offset,
  );
  const countRow = await db.get<{ total: number }>(
    `SELECT COUNT(*) AS total FROM purchase_invoices pi JOIN shops s ON s.id = pi.shop_id WHERE s.tenant_id = ?`,
    tenantId,
  );

  return {
    items: rows.map((row) => ({
      id: row.id,
      shopId: row.shop_id,
      shopName: row.shop_name,
      billNo: row.bill_no,
      billDate: row.bill_date,
      supplierName: row.supplier_name,
      status: row.status,
      grandTotalPaise: row.grand_total_paise,
      createdAt: row.created_at,
    })),
    page,
    pageSize,
    total: countRow?.total ?? 0,
  };
}

export interface TenantActivityEntry {
  id: string;
  shopId: string;
  shopName: string;
  userId: string | null;
  userDisplayName: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  metadata: unknown | null;
  createdAt: string;
}

interface TenantActivityRow {
  id: string;
  shop_id: string;
  shop_name: string;
  user_id: string | null;
  user_display_name: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  metadata_json: string | null;
  created_at: string;
}

export async function listTenantActivity(
  db: DbClient,
  tenantId: string,
  page: number,
  pageSize: number,
): Promise<TenantListResult<TenantActivityEntry>> {
  await assertTenantExists(db, tenantId);
  const offset = (page - 1) * pageSize;

  const rows = await db.all<TenantActivityRow>(
    `SELECT al.id, al.shop_id, s.name AS shop_name, al.user_id, u.display_name AS user_display_name,
            al.action, al.entity_type, al.entity_id, al.metadata_json, al.created_at
     FROM audit_logs al
     JOIN shops s ON s.id = al.shop_id
     LEFT JOIN users u ON u.id = al.user_id
     WHERE s.tenant_id = ?
     ORDER BY al.created_at DESC
     LIMIT ? OFFSET ?`,
    tenantId,
    pageSize,
    offset,
  );
  const countRow = await db.get<{ total: number }>(
    `SELECT COUNT(*) AS total FROM audit_logs al JOIN shops s ON s.id = al.shop_id WHERE s.tenant_id = ?`,
    tenantId,
  );

  return {
    items: rows.map((row) => ({
      id: row.id,
      shopId: row.shop_id,
      shopName: row.shop_name,
      userId: row.user_id,
      userDisplayName: row.user_display_name,
      action: row.action,
      entityType: row.entity_type,
      entityId: row.entity_id,
      metadata: row.metadata_json ? JSON.parse(row.metadata_json) : null,
      createdAt: row.created_at,
    })),
    page,
    pageSize,
    total: countRow?.total ?? 0,
  };
}

import { randomUUID } from 'node:crypto';
import type { Pool } from 'mysql2/promise';
import type { DbClient } from '../infrastructure/database/connection.js';
import { isDuplicateKeyError, runInTransaction } from '../infrastructure/database/connection.js';
import { writeAuditLog } from '../infrastructure/database/audit-log.js';
import { AppError } from '../shared/errors/app-error.js';
import { extendLicenseWithin } from './tenant-admin.service.js';
import { getPlanRow } from './tenant-provisioning.service.js';

export type RenewalRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';

export interface RenewalRequestView {
  id: string;
  tenantId: string;
  tenantCode: string;
  tenantName: string;
  planCode: string;
  amountPaise: number;
  paymentReference: string;
  hasProof: boolean;
  status: RenewalRequestStatus;
  rejectReason: string | null;
  licenseId: string | null;
  createdAt: string;
  decidedAt: string | null;
}

interface RenewalRequestRow {
  id: string;
  tenant_id: string;
  shop_id: string;
  plan_code: string;
  amount_paise: number | string;
  payment_reference: string;
  proof_path: string | null;
  status: RenewalRequestStatus;
  requested_by: string | null;
  reject_reason: string | null;
  license_id: string | null;
  created_at: string;
  decided_at: string | null;
}

interface RenewalRequestJoinedRow extends RenewalRequestRow {
  tenant_code: string;
  display_name: string;
}

const SELECT_VIEW = `SELECT r.id, r.tenant_id, r.shop_id, r.plan_code, r.amount_paise, r.payment_reference, r.proof_path,
         r.status, r.requested_by, r.reject_reason, r.license_id, r.created_at, r.decided_at,
         t.tenant_code, t.display_name
  FROM license_renewal_requests r
  JOIN tenants t ON t.id = r.tenant_id`;

function toView(row: RenewalRequestJoinedRow): RenewalRequestView {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    tenantCode: row.tenant_code,
    tenantName: row.display_name,
    planCode: row.plan_code,
    // mysql2 returns BIGINT as a string when it exceeds safe range; paise here are small but be explicit.
    amountPaise: Number(row.amount_paise),
    paymentReference: row.payment_reference,
    hasProof: row.proof_path != null,
    status: row.status,
    rejectReason: row.reject_reason,
    licenseId: row.license_id,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
  };
}

/** Trim + upper-case, so the same UPI reference typed two ways is one payment. */
export function normalizePaymentReference(reference: string): string {
  return reference.trim().toUpperCase();
}

/** Vendor queue: every tenant's requests, newest first, optionally one status. */
export async function listRenewalRequests(
  db: DbClient,
  status?: RenewalRequestStatus,
): Promise<RenewalRequestView[]> {
  const rows = status
    ? await db.all<RenewalRequestJoinedRow>(`${SELECT_VIEW} WHERE r.status = ? ORDER BY r.created_at DESC LIMIT 200`, status)
    : await db.all<RenewalRequestJoinedRow>(`${SELECT_VIEW} ORDER BY r.created_at DESC LIMIT 200`);
  return rows.map(toView);
}

/** One tenant's own history. tenant_id is always supplied by the caller from the session. */
export async function listTenantRenewalRequests(db: DbClient, tenantId: string): Promise<RenewalRequestView[]> {
  const rows = await db.all<RenewalRequestJoinedRow>(
    `${SELECT_VIEW} WHERE r.tenant_id = ? ORDER BY r.created_at DESC LIMIT 50`,
    tenantId,
  );
  return rows.map(toView);
}

export async function countPendingRenewalRequests(db: DbClient): Promise<number> {
  const row = await db.get<{ n: number | string }>(
    "SELECT COUNT(*) AS n FROM license_renewal_requests WHERE status = 'PENDING'",
  );
  return Number(row?.n ?? 0);
}

export interface CreateRenewalRequestInput {
  tenantId: string;
  shopId: string;
  requestedBy: string;
  planCode: string;
  paymentReference: string;
  proofPath?: string | null | undefined;
}

/** The two uniqueness rules (one PENDING per tenant, one live request per payment reference) are
 *  database keys, so concurrent submissions cannot both succeed; the duplicate-key error is mapped
 *  to the matching 409 here. The tenant row is locked first only so the common case gets a clear
 *  message without relying on the error path. */
export async function createRenewalRequest(
  pool: Pool,
  input: CreateRenewalRequestInput,
): Promise<RenewalRequestView> {
  if (input.planCode === 'TRIAL') {
    throw new AppError('TRIAL_NOT_RENEWABLE', 'The trial plan cannot be renewed.', 409);
  }
  const reference = normalizePaymentReference(input.paymentReference);

  try {
    return await runInTransaction(pool, async (db) => {
      const tenant = await db.get<{ id: string; is_system_tenant: number }>(
        'SELECT id, is_system_tenant FROM tenants WHERE id = ? FOR UPDATE',
        input.tenantId,
      );
      if (!tenant) throw AppError.notFound('Tenant not found');
      if (tenant.is_system_tenant === 1) {
        throw new AppError('SYSTEM_TENANT_PROTECTED', 'The SYSTEM tenant cannot receive a license.', 409);
      }

      const shop = await db.get<{ id: string }>('SELECT id FROM shops WHERE id = ? AND tenant_id = ?', input.shopId, input.tenantId);
      if (!shop) throw AppError.notFound('Shop not found');

      const plan = await getPlanRow(db, input.planCode);
      if (!plan) throw AppError.notFound(`License plan "${input.planCode}" not found or inactive`);

      const open = await db.get<{ id: string }>(
        "SELECT id FROM license_renewal_requests WHERE tenant_id = ? AND status = 'PENDING'",
        input.tenantId,
      );
      if (open) {
        throw new AppError('RENEWAL_REQUEST_PENDING', 'A renewal request is already waiting for approval.', 409);
      }

      const id = randomUUID();
      const now = new Date().toISOString();
      await db.run(
        `INSERT INTO license_renewal_requests
           (id, tenant_id, shop_id, plan_code, amount_paise, payment_reference, proof_path, status, requested_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)`,
        id,
        input.tenantId,
        input.shopId,
        plan.code,
        plan.price_paise,
        reference,
        input.proofPath ?? null,
        input.requestedBy,
        now,
        now,
      );
      await writeAuditLog(db, {
        shopId: input.shopId,
        userId: input.requestedBy,
        action: 'RENEWAL_REQUESTED',
        entityType: 'license_renewal_request',
        entityId: id,
        metadata: { planCode: plan.code, amountPaise: plan.price_paise },
      });

      const row = await db.get<RenewalRequestJoinedRow>(`${SELECT_VIEW} WHERE r.id = ?`, id);
      return toView(row!);
    });
  } catch (err) {
    if (isDuplicateKeyError(err, 'uq_renewal_requests_ref')) {
      throw new AppError('PAYMENT_REFERENCE_IN_USE', 'This payment reference has already been submitted.', 409);
    }
    if (isDuplicateKeyError(err, 'uq_renewal_requests_open')) {
      throw new AppError('RENEWAL_REQUEST_PENDING', 'A renewal request is already waiting for approval.', 409);
    }
    throw err;
  }
}

/** Pharmacy withdraws its own PENDING request. tenant_id is part of the lookup, so another
 *  tenant's id is a 404, never a cancel. */
export async function cancelRenewalRequest(
  pool: Pool,
  tenantId: string,
  requestId: string,
  userId: string,
): Promise<void> {
  await runInTransaction(pool, async (db) => {
    const row = await db.get<RenewalRequestRow>(
      'SELECT * FROM license_renewal_requests WHERE id = ? AND tenant_id = ? FOR UPDATE',
      requestId,
      tenantId,
    );
    if (!row) throw AppError.notFound('Renewal request not found');
    if (row.status !== 'PENDING') {
      throw new AppError('RENEWAL_REQUEST_NOT_PENDING', 'Only a pending request can be cancelled.', 409);
    }
    const now = new Date().toISOString();
    await db.run(
      "UPDATE license_renewal_requests SET status = 'CANCELLED', updated_at = ? WHERE id = ?",
      now,
      requestId,
    );
    await writeAuditLog(db, {
      shopId: row.shop_id,
      userId,
      action: 'RENEWAL_CANCELLED',
      entityType: 'license_renewal_request',
      entityId: requestId,
    });
  });
}

/** Lock order is tenant, then request, everywhere: createRenewalRequest locks the tenant before
 *  inserting, so taking the request lock first here could deadlock against it. The request is read
 *  unlocked once only to learn which tenant to lock, then re-read under lock and re-checked. */
async function lockPendingRequest(db: DbClient, requestId: string): Promise<RenewalRequestRow> {
  const peek = await db.get<{ tenant_id: string }>(
    'SELECT tenant_id FROM license_renewal_requests WHERE id = ?',
    requestId,
  );
  if (!peek) throw AppError.notFound('Renewal request not found');
  await db.get('SELECT id FROM tenants WHERE id = ? FOR UPDATE', peek.tenant_id);
  const row = await db.get<RenewalRequestRow>(
    'SELECT * FROM license_renewal_requests WHERE id = ? FOR UPDATE',
    requestId,
  );
  if (!row) throw AppError.notFound('Renewal request not found');
  if (row.status !== 'PENDING') {
    throw new AppError('RENEWAL_REQUEST_NOT_PENDING', `This request was already ${row.status.toLowerCase()}.`, 409);
  }
  return row;
}

/** Vendor confirms the money arrived. Extends the license and closes the request in ONE
 *  transaction, so there is never an approved request without a license or the reverse. The caller
 *  invalidates the license cache after this resolves (post-commit). */
export async function approveRenewalRequest(
  pool: Pool,
  requestId: string,
  adminUserId: string,
): Promise<{ tenantId: string; licenseId: string }> {
  return runInTransaction(pool, async (db) => {
    const row = await lockPendingRequest(db, requestId);
    const { licenseId } = await extendLicenseWithin(db, row.tenant_id, {
      planCode: row.plan_code,
      paymentNote: `UPI: ${row.payment_reference}`,
    });
    const now = new Date().toISOString();
    await db.run(
      `UPDATE license_renewal_requests
          SET status = 'APPROVED', license_id = ?, decided_by = ?, decided_at = ?, updated_at = ?
        WHERE id = ?`,
      licenseId,
      adminUserId,
      now,
      now,
      requestId,
    );
    await writeAuditLog(db, {
      shopId: row.shop_id,
      userId: adminUserId,
      action: 'LICENSE_RENEWED',
      entityType: 'license_renewal_request',
      entityId: requestId,
      metadata: { planCode: row.plan_code, amountPaise: Number(row.amount_paise), licenseId },
    });
    return { tenantId: row.tenant_id, licenseId };
  });
}

/** Vendor declines. The license is untouched and the payment reference is released (the
 *  generated ref_key goes NULL), so a corrected resubmission is possible. */
export async function rejectRenewalRequest(
  pool: Pool,
  requestId: string,
  adminUserId: string,
  reason: string,
): Promise<{ tenantId: string }> {
  return runInTransaction(pool, async (db) => {
    const row = await lockPendingRequest(db, requestId);
    const now = new Date().toISOString();
    await db.run(
      `UPDATE license_renewal_requests
          SET status = 'REJECTED', reject_reason = ?, decided_by = ?, decided_at = ?, updated_at = ?
        WHERE id = ?`,
      reason,
      adminUserId,
      now,
      now,
      requestId,
    );
    await writeAuditLog(db, {
      shopId: row.shop_id,
      userId: adminUserId,
      action: 'RENEWAL_REJECTED',
      entityType: 'license_renewal_request',
      entityId: requestId,
      metadata: { reason },
    });
    return { tenantId: row.tenant_id };
  });
}

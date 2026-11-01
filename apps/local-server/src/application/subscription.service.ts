import type { DbClient } from '../infrastructure/database/connection.js';
import { AppError } from '../shared/errors/app-error.js';
import { listActivePlans, type LicensePlanSummary } from './tenant-admin.service.js';
import { listTenantRenewalRequests, type RenewalRequestView } from './renewal-requests.service.js';

export interface SubscriptionView {
  tenant: { id: string; code: string; displayName: string };
  license: {
    planCode: string | null;
    expiresAt: string;
    status: 'ACTIVE' | 'REVOKED';
    expired: boolean;
    daysRemaining: number;
  } | null;
  plans: LicensePlanSummary[];
  /** Where to pay. Null until the vendor sets SUBSCRIPTION_UPI_*; the screen then says to contact support. */
  upi: { vpa: string; payeeName: string } | null;
  openRequest: RenewalRequestView | null;
  history: RenewalRequestView[];
}

/** Who is asking, resolved by the subscription auth middleware from either a normal access token
 *  or a renewal-only token. */
export interface SubscriptionCaller {
  userId: string;
  tenantId: string;
  shopId: string;
  renewalOnly: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The caller's user and pharmacy must still be live and the licence not revoked. A renewal-only
 *  token outlives a vendor's decision for up to 30 minutes, so this is checked per request rather
 *  than trusted from the token. Revoked is the vendor's deliberate block, not something a payment
 *  request may route around. */
export async function assertCallerCanRenew(db: DbClient, caller: SubscriptionCaller): Promise<void> {
  const row = await db.get<{ user_active: number; tenant_active: number; is_system_tenant: number }>(
    `SELECT u.is_active AS user_active, t.is_active AS tenant_active, t.is_system_tenant
       FROM users u
       JOIN shops s ON s.id = u.shop_id
       JOIN tenants t ON t.id = s.tenant_id
      WHERE u.id = ? AND s.id = ? AND t.id = ?`,
    caller.userId,
    caller.shopId,
    caller.tenantId,
  );
  if (!row || row.user_active !== 1) throw new AppError('UNAUTHORIZED', 'Account is not active', 401);
  if (row.tenant_active !== 1) throw new AppError('TENANT_DISABLED', 'This pharmacy account has been disabled. Contact support.', 403);
  if (row.is_system_tenant === 1) throw new AppError('SYSTEM_TENANT_PROTECTED', 'The SYSTEM tenant has no subscription.', 409);

  const license = await db.get<{ status: 'ACTIVE' | 'REVOKED' }>(
    'SELECT status FROM licenses WHERE tenant_id = ? ORDER BY issued_at DESC, created_at DESC, id DESC LIMIT 1',
    caller.tenantId,
  );
  if (license?.status === 'REVOKED') {
    throw new AppError('LICENSE_REVOKED', "This pharmacy's license has been revoked. Contact support.", 403);
  }
}

export async function getSubscriptionView(
  db: DbClient,
  tenantId: string,
  upi: SubscriptionView['upi'],
): Promise<SubscriptionView> {
  const tenant = await db.get<{ id: string; tenant_code: string; display_name: string }>(
    'SELECT id, tenant_code, display_name FROM tenants WHERE id = ?',
    tenantId,
  );
  if (!tenant) throw AppError.notFound('Tenant not found');

  const license = await db.get<{ plan_code: string | null; expires_at: string; status: 'ACTIVE' | 'REVOKED' }>(
    'SELECT plan_code, expires_at, status FROM licenses WHERE tenant_id = ? ORDER BY issued_at DESC, created_at DESC, id DESC LIMIT 1',
    tenantId,
  );
  const now = Date.now();
  const expiresMs = license ? new Date(license.expires_at).getTime() : NaN;

  const [plans, history] = await Promise.all([listActivePlans(db), listTenantRenewalRequests(db, tenantId)]);

  return {
    tenant: { id: tenant.id, code: tenant.tenant_code, displayName: tenant.display_name },
    license: license
      ? {
          planCode: license.plan_code,
          expiresAt: license.expires_at,
          status: license.status,
          expired: !(expiresMs >= now),
          daysRemaining: Number.isNaN(expiresMs) ? 0 : Math.ceil((expiresMs - now) / DAY_MS),
        }
      : null,
    plans: plans.filter((p) => p.renewable),
    upi,
    openRequest: history.find((r) => r.status === 'PENDING') ?? null,
    history,
  };
}

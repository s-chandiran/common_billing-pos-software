import { randomUUID } from 'node:crypto';
import type { Pool } from 'mysql2/promise';
import { runInTransaction, isDuplicateKeyError, type DbClient } from '../infrastructure/database/connection.js';
import { hashPassword } from '../infrastructure/auth/password.js';
import { writeAuditLog } from '../infrastructure/database/audit-log.js';
import { forgetSessionTouch } from '../infrastructure/database/repositories/auth.repository.js';
import { AppError } from '../shared/errors/app-error.js';
import { ASSIGNABLE_SHOP_ROLE_IDS } from './assignable-roles.js';

/**
 * Paid user-seat licensing — mirrors POS terminal licensing (terminal.service.ts) exactly,
 * against `users` instead of `terminals`.
 *
 *   entitlement = license_plans.included_user_seats + tenants.extra_user_seats   (computed, never stored)
 *   INVARIANT:    active users (across the tenant's shops)  <=  entitlement
 *
 * The subscription's included seat is consumed by whichever user occupies it first — in
 * practice the SUPER_ADMIN created at signup. There is no special-casing of that role in
 * the count: "used" is every active user row for the tenant, exactly as usedCount() in
 * terminal.service.ts counts every active/pending terminal regardless of who registered it.
 * User seats and POS terminal seats are independent entitlements — extending one must never
 * touch the other.
 */

const DEFAULT_INCLUDED_USER_SEATS = 1;

export interface UserSeatEntitlement {
  included: number;
  extra: number;
  total: number;
}

export interface ShopUserView {
  id: string;
  shopId: string;
  username: string;
  displayName: string;
  roleId: string;
  roleName: string;
  isActive: boolean;
  email: string | null;
  phone: string | null;
  createdAt: string;
}

export interface UserSeatOverview {
  entitlement: UserSeatEntitlement;
  used: number;
  users: ShopUserView[];
}

interface UserRow {
  id: string;
  shop_id: string;
  username: string;
  display_name: string;
  role_id: string;
  role_name: string;
  is_active: number;
  email: string | null;
  phone: string | null;
  created_at: string;
}

const USER_COLUMNS =
  'u.id, u.shop_id, u.username, u.display_name, u.role_id, r.name AS role_name, u.is_active, u.email, u.phone, u.created_at';

function toView(row: UserRow): ShopUserView {
  return {
    id: row.id,
    shopId: row.shop_id,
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

function userSeatLimitError(total: number): AppError {
  return new AppError(
    'USER_SEAT_LIMIT_REACHED',
    `Your plan includes ${total} user${total === 1 ? '' : 's'}. ` +
      'Purchase an additional user seat to create another login.',
    409,
    { entitlement: total },
  );
}

async function tenantIdForShop(db: DbClient, shopId: string): Promise<string> {
  const row = await db.get<{ tenant_id: string }>('SELECT tenant_id FROM shops WHERE id = ?', shopId);
  if (!row) throw AppError.notFound('Shop not found');
  return row.tenant_id;
}

/** Lock the tenant row so concurrent creates serialize on the seat count check. */
async function lockTenant(db: DbClient, tenantId: string): Promise<{ extra: number }> {
  const row = await db.get<{ extra_user_seats: number }>(
    'SELECT extra_user_seats FROM tenants WHERE id = ? FOR UPDATE',
    tenantId,
  );
  if (!row) throw AppError.notFound('Tenant not found');
  return { extra: Number(row.extra_user_seats) };
}

export async function includedUserSeats(db: DbClient, tenantId: string): Promise<number> {
  const row = await db.get<{ included_user_seats: number }>(
    `SELECT lp.included_user_seats
     FROM licenses l JOIN license_plans lp ON lp.code = l.plan_code
     WHERE l.tenant_id = ?
     ORDER BY l.issued_at DESC
     LIMIT 1`,
    tenantId,
  );
  return row ? Number(row.included_user_seats) : DEFAULT_INCLUDED_USER_SEATS;
}

export async function usedSeatCountForTenant(db: DbClient, tenantId: string): Promise<number> {
  const row = await db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM users u JOIN shops s ON s.id = u.shop_id
     WHERE s.tenant_id = ? AND u.is_active = 1`,
    tenantId,
  );
  return Number(row?.n ?? 0);
}

async function overviewForTenant(db: DbClient, tenantId: string, shopId?: string): Promise<UserSeatOverview> {
  const tenant = await db.get<{ extra_user_seats: number }>(
    'SELECT extra_user_seats FROM tenants WHERE id = ?',
    tenantId,
  );
  if (!tenant) throw AppError.notFound('Tenant not found');
  const included = await includedUserSeats(db, tenantId);
  const extra = Number(tenant.extra_user_seats);
  const rows = await db.all<UserRow>(
    `SELECT ${USER_COLUMNS} FROM users u
     JOIN shops s ON s.id = u.shop_id
     JOIN roles r ON r.id = u.role_id
     WHERE s.tenant_id = ? ${shopId ? 'AND u.shop_id = ?' : ''}
     ORDER BY u.created_at, u.id`,
    ...(shopId ? [tenantId, shopId] : [tenantId]),
  );
  return {
    entitlement: { included, extra, total: included + extra },
    used: await usedSeatCountForTenant(db, tenantId),
    users: rows.map(toView),
  };
}

/** Pharmacy admin view — the caller's shop only. */
export async function listShopUsers(db: DbClient, shopId: string): Promise<UserSeatOverview> {
  return overviewForTenant(db, await tenantIdForShop(db, shopId), shopId);
}

/** Vendor-admin view — every shop under the tenant. */
export async function getTenantUserSeats(db: DbClient, tenantId: string): Promise<UserSeatOverview> {
  return overviewForTenant(db, tenantId);
}

/**
 * Names which unique key a failed `INSERT INTO users` hit. `users.email` is unique across every pharmacy
 * (`uq_users_email`) and the username only within a shop (`uq_users_shop_username`), so they need different
 * messages — reporting every duplicate as a taken username told people to change the wrong field.
 * Returns null for any other error so unrelated failures are never relabelled.
 */
export function duplicateUserError(err: unknown): AppError | null {
  if (isDuplicateKeyError(err, 'uq_users_email')) {
    return AppError.conflict('This email address is already registered.');
  }
  if (isDuplicateKeyError(err, 'uq_users_shop_username')) {
    return AppError.conflict('This username is already in use.');
  }
  return null;
}

export interface CreateShopUserInput {
  username: string;
  displayName: string;
  password: string;
  roleId: string;
  email?: string | null | undefined;
  phone?: string | null | undefined;
}

/** Creates a login for `shopId`, enforcing the tenant's user-seat entitlement. Never lets
 *  the caller hand out role-super-admin/role-vendor-admin (ASSIGNABLE_SHOP_ROLE_IDS). */
export async function createShopUser(
  pool: Pool,
  shopId: string,
  input: CreateShopUserInput,
): Promise<ShopUserView> {
  if (!ASSIGNABLE_SHOP_ROLE_IDS.has(input.roleId)) {
    throw AppError.validation('Role not assignable via this endpoint');
  }

  // argon2 is deliberately CPU-bound — must not run while a transaction holds a connection open.
  const passwordHash = await hashPassword(input.password);

  return runInTransaction(pool, async (tx) => {
    const tenantId = await tenantIdForShop(tx, shopId);
    const { extra } = await lockTenant(tx, tenantId);
    const total = (await includedUserSeats(tx, tenantId)) + extra;
    if ((await usedSeatCountForTenant(tx, tenantId)) >= total) {
      throw userSeatLimitError(total);
    }

    const userId = randomUUID();
    const now = new Date().toISOString();

    try {
      await tx.run(
        `INSERT INTO users (id, shop_id, username, email, phone, password_hash, display_name, role_id, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        userId,
        shopId,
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
      throw duplicateUserError(err) ?? err;
    }

    const role = await tx.get<{ name: string }>('SELECT name FROM roles WHERE id = ?', input.roleId);

    return toView({
      id: userId,
      shop_id: shopId,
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

/** Resets a user's password directly (no email/token flow). Verifies the user belongs to
 *  this shop first, then revokes every active session so the reset takes effect
 *  immediately. */
export async function resetShopUserPassword(
  db: DbClient,
  shopId: string,
  userId: string,
  newPasswordHash: string,
): Promise<void> {
  const user = await db.get<{ id: string }>(
    'SELECT id FROM users WHERE id = ? AND shop_id = ?',
    userId,
    shopId,
  );
  if (!user) {
    throw AppError.notFound('User not found for this shop');
  }

  const now = new Date().toISOString();
  await db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', newPasswordHash, now, userId);
  await db.run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', now, userId);
}

/**
 * Ends every live session of one user in the caller's own shop — the recovery path when a
 * till crashed or a tab was closed without Log out and the one-active-login rule (409
 * ALREADY_LOGGED_IN) now refuses that user. The target must belong to `shopId` (a foreign id
 * is 404, never another pharmacy's user). An admin cannot force-logout themselves here: that
 * would end the very session making the request; they use the normal Log out.
 * Revocation and the audit row commit together.
 */
export async function forceLogoutShopUser(
  pool: Pool,
  shopId: string,
  actorUserId: string,
  targetUserId: string,
): Promise<{ revokedSessions: number }> {
  if (actorUserId === targetUserId) {
    throw AppError.conflict('You cannot force-logout your own account. Use Log out instead.');
  }
  const revokedIds: string[] = [];
  const result = await runInTransaction(pool, async (db) => {
    const user = await db.get<{ id: string }>(
      'SELECT id FROM users WHERE id = ? AND shop_id = ? FOR UPDATE',
      targetUserId,
      shopId,
    );
    if (!user) throw AppError.notFound('User not found for this shop');

    const now = new Date().toISOString();
    const live = await db.all<{ id: string }>(
      'SELECT id FROM sessions WHERE user_id = ? AND revoked_at IS NULL',
      targetUserId,
    );
    await db.run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', now, targetUserId);
    revokedIds.push(...live.map((s) => s.id));

    await writeAuditLog(db, {
      shopId,
      userId: actorUserId,
      action: 'USER_FORCE_LOGOUT',
      entityType: 'user',
      entityId: targetUserId,
      metadata: { revokedSessions: live.length, at: now },
    });
    return { revokedSessions: live.length };
  });
  for (const id of revokedIds) forgetSessionTouch(id);
  return result;
}

export interface UpdateShopUserInput {
  displayName?: string | undefined;
  username?: string | undefined;
  /** `null` removes the email; `undefined` leaves it alone. */
  email?: string | null | undefined;
  roleId?: string | undefined;
}

interface LockedUser {
  id: string;
  username: string;
  display_name: string;
  email: string | null;
  role_id: string;
  is_active: number;
}

/** Locks a user of THIS shop and refuses the pharmacy admin account: editing or deactivating it here could
 *  lock the whole pharmacy out, and `role-super-admin` is never handed out through these screens. */
async function lockManagedUser(db: DbClient, shopId: string, userId: string): Promise<LockedUser> {
  const user = await db.get<LockedUser>(
    `SELECT id, username, display_name, email, role_id, is_active
     FROM users WHERE id = ? AND shop_id = ? FOR UPDATE`,
    userId,
    shopId,
  );
  if (!user) throw AppError.notFound('User not found for this shop');
  if (!ASSIGNABLE_SHOP_ROLE_IDS.has(user.role_id)) {
    throw AppError.conflict('The pharmacy admin account cannot be changed from this screen.');
  }
  return user;
}

async function revokeUserSessions(db: DbClient, userId: string, now: string): Promise<string[]> {
  const live = await db.all<{ id: string }>('SELECT id FROM sessions WHERE user_id = ? AND revoked_at IS NULL', userId);
  await db.run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', now, userId);
  return live.map((s) => s.id);
}

async function readUserView(db: DbClient, shopId: string, userId: string): Promise<ShopUserView> {
  const row = await db.get<UserRow>(
    `SELECT ${USER_COLUMNS} FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ? AND u.shop_id = ?`,
    userId,
    shopId,
  );
  if (!row) throw AppError.notFound('User not found for this shop');
  return toView(row);
}

/**
 * Edits a staff user of the caller's own shop: display name, username, email, role (Cashier / Inventory
 * Manager only). Changing the username, email or role also ends the user's live sessions, so the new login
 * details and access apply immediately; a display-name change does not. The change and its audit row commit
 * together. Taken usernames/emails are reported by `duplicateUserError`.
 */
export async function updateShopUser(
  pool: Pool,
  shopId: string,
  actorUserId: string,
  targetUserId: string,
  input: UpdateShopUserInput,
): Promise<{ user: ShopUserView; sessionsEnded: number }> {
  if (input.roleId !== undefined && !ASSIGNABLE_SHOP_ROLE_IDS.has(input.roleId)) {
    throw AppError.validation('Role not assignable via this endpoint');
  }
  if (actorUserId === targetUserId) {
    throw AppError.conflict('You cannot edit your own account from this screen.');
  }
  const revokedIds: string[] = [];
  const result = await runInTransaction(pool, async (db) => {
    const current = await lockManagedUser(db, shopId, targetUserId);
    const sets: string[] = [];
    const values: unknown[] = [];
    const changed: string[] = [];
    let needsSignOut = false;

    if (input.displayName !== undefined && input.displayName !== current.display_name) {
      sets.push('display_name = ?');
      values.push(input.displayName);
      changed.push('displayName');
    }
    if (input.username !== undefined && input.username !== current.username) {
      sets.push('username = ?');
      values.push(input.username);
      changed.push('username');
      needsSignOut = true;
    }
    if (input.email !== undefined && (input.email ?? null) !== current.email) {
      sets.push('email = ?');
      values.push(input.email ?? null);
      changed.push('email');
      needsSignOut = true;
    }
    if (input.roleId !== undefined && input.roleId !== current.role_id) {
      sets.push('role_id = ?');
      values.push(input.roleId);
      changed.push('role');
      needsSignOut = true;
    }

    if (sets.length > 0) {
      const now = new Date().toISOString();
      try {
        await db.run(
          `UPDATE users SET ${sets.join(', ')}, updated_at = ? WHERE id = ? AND shop_id = ?`,
          ...values,
          now,
          targetUserId,
          shopId,
        );
      } catch (err) {
        throw duplicateUserError(err) ?? err;
      }
      if (needsSignOut) revokedIds.push(...(await revokeUserSessions(db, targetUserId, now)));
      await writeAuditLog(db, {
        shopId,
        userId: actorUserId,
        action: 'USER_UPDATED',
        entityType: 'user',
        entityId: targetUserId,
        // Field names only — never the new email/username/password values.
        metadata: { fields: changed, sessionsEnded: revokedIds.length, at: now },
      });
    }
    return { user: await readUserView(db, shopId, targetUserId), sessionsEnded: revokedIds.length };
  });
  for (const id of revokedIds) forgetSessionTouch(id);
  return result;
}

/**
 * Deactivates (active=false) or reactivates a staff user of the caller's own shop. Nothing is erased —
 * bills, audit history and reports keep pointing at the user. Deactivating ends every live session and frees
 * the seat; reactivating takes a seat again and is refused when none is free. Idempotent. The pharmacy admin
 * and the caller themselves can never be deactivated here.
 */
export async function setShopUserActive(
  pool: Pool,
  shopId: string,
  actorUserId: string,
  targetUserId: string,
  active: boolean,
): Promise<{ user: ShopUserView; sessionsEnded: number }> {
  if (actorUserId === targetUserId) {
    throw AppError.conflict('You cannot deactivate your own account.');
  }
  const revokedIds: string[] = [];
  const result = await runInTransaction(pool, async (db) => {
    // Same lock order as createShopUser (tenant, then user) so a reactivate cannot race a create past the limit.
    const tenantId = await tenantIdForShop(db, shopId);
    const { extra } = await lockTenant(db, tenantId);
    const current = await lockManagedUser(db, shopId, targetUserId);
    const isActive = current.is_active === 1;

    if (active !== isActive) {
      const now = new Date().toISOString();
      if (active) {
        const total = (await includedUserSeats(db, tenantId)) + extra;
        if ((await usedSeatCountForTenant(db, tenantId)) >= total) throw userSeatLimitError(total);
      }
      await db.run(
        'UPDATE users SET is_active = ?, updated_at = ? WHERE id = ? AND shop_id = ?',
        active ? 1 : 0,
        now,
        targetUserId,
        shopId,
      );
      if (!active) revokedIds.push(...(await revokeUserSessions(db, targetUserId, now)));
      await writeAuditLog(db, {
        shopId,
        userId: actorUserId,
        action: active ? 'USER_REACTIVATED' : 'USER_DEACTIVATED',
        entityType: 'user',
        entityId: targetUserId,
        metadata: { sessionsEnded: revokedIds.length, at: now },
      });
    }
    return { user: await readUserView(db, shopId, targetUserId), sessionsEnded: revokedIds.length };
  });
  for (const id of revokedIds) forgetSessionTouch(id);
  return result;
}

/** Vendor-only. Raises or lowers the tenant's extra_user_seats, refusing to drop the
 *  entitlement below the tenant's current active user count — mirrors setExtraTerminals. */
export async function setExtraUserSeats(pool: Pool, tenantId: string, extraUserSeats: number): Promise<UserSeatOverview> {
  return runInTransaction(pool, async (db) => {
    const tenant = await db.get<{ id: string; is_system_tenant: number }>(
      'SELECT id, is_system_tenant FROM tenants WHERE id = ? FOR UPDATE',
      tenantId,
    );
    if (!tenant) throw AppError.notFound('Tenant not found');
    if (tenant.is_system_tenant === 1) {
      throw new AppError('SYSTEM_TENANT_PROTECTED', 'The SYSTEM tenant has no billable user seats.', 409);
    }
    const total = (await includedUserSeats(db, tenantId)) + extraUserSeats;
    const used = await usedSeatCountForTenant(db, tenantId);
    if (total < used) {
      throw new AppError(
        'USER_SEAT_ENTITLEMENT_BELOW_USAGE',
        `${used} users are active; deactivate some before lowering the entitlement to ${total}.`,
        409,
        { used, total },
      );
    }
    await db.run(
      'UPDATE tenants SET extra_user_seats = ?, updated_at = ? WHERE id = ?',
      extraUserSeats,
      new Date().toISOString(),
      tenantId,
    );
    return overviewForTenant(db, tenantId);
  });
}

export { userSeatLimitError };

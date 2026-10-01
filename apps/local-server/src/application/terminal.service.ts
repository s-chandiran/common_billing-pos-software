import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { Pool } from 'mysql2/promise';
import { runInTransaction, type DbClient } from '../infrastructure/database/connection.js';
import { writeAuditLog } from '../infrastructure/database/audit-log.js';
import { AppError } from '../shared/errors/app-error.js';

/**
 * POS terminal licensing.
 *
 *   entitlement = license_plans.included_terminals + tenants.extra_terminals   (computed, never stored)
 *   INVARIANT:    active + unexpired PENDING  <=  entitlement    (counted across the tenant's shops)
 *
 * A terminal is a registered browser/device installation, not hardware DRM. Its credential
 * is a random device key sent as `X-Terminal-Key`; only SHA-256(key) is stored. A pairing
 * code is a separate single-use 15-minute value that can never authenticate a request — it
 * is exchanged for a NEW device key on claim.
 */

export const PAIRING_TTL_MS = 15 * 60 * 1000;
const DEFAULT_INCLUDED_TERMINALS = 1;
const PAIRING_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L

export interface TerminalView {
  id: string;
  shopId: string;
  name: string;
  status: 'PENDING' | 'ACTIVE' | 'REVOKED';
  keyPrefix: string | null;
  pairingCode: string | null;
  pairingExpiresAt: string | null;
  registeredAt: string | null;
  lastSeenAt: string | null;
}

export interface TerminalOverview {
  entitlement: { included: number; extra: number; total: number };
  used: number;
  terminals: TerminalView[];
}

export interface RegisteredTerminal {
  terminal: TerminalView;
  /** Plaintext device key — returned exactly once, never stored. */
  deviceKey: string;
}

interface TerminalRow {
  id: string;
  shop_id: string;
  name: string;
  status: 'PENDING' | 'ACTIVE' | 'REVOKED';
  key_prefix: string | null;
  pairing_code: string | null;
  pairing_expires_at: string | null;
  registered_at: string | null;
  last_seen_at: string | null;
}

const TERMINAL_COLUMNS =
  't.id, t.shop_id, t.name, t.status, t.key_prefix, t.pairing_code, t.pairing_expires_at, t.registered_at, t.last_seen_at';

export function hashDeviceKey(rawKey: string): string {
  return createHash('sha256').update(rawKey, 'utf8').digest('hex');
}

function newDeviceKey(): string {
  return `pos_${randomBytes(32).toString('hex')}`;
}

function newPairingCode(): string {
  const pick = (n: number) =>
    Array.from({ length: n }, () => PAIRING_ALPHABET[randomInt(PAIRING_ALPHABET.length)]).join('');
  return `${pick(4)}-${pick(4)}`;
}

function normalizePairingCode(code: string): string {
  const compact = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return compact.length === 8 ? `${compact.slice(0, 4)}-${compact.slice(4)}` : compact;
}

function toView(row: TerminalRow): TerminalView {
  return {
    id: row.id,
    shopId: row.shop_id,
    name: row.name,
    status: row.status,
    keyPrefix: row.key_prefix,
    // The code is only meaningful (and only shown) while it can still be claimed.
    pairingCode: row.status === 'PENDING' ? row.pairing_code : null,
    pairingExpiresAt: row.status === 'PENDING' ? row.pairing_expires_at : null,
    registeredAt: row.registered_at,
    lastSeenAt: row.last_seen_at,
  };
}

async function tenantIdForShop(db: DbClient, shopId: string): Promise<string> {
  const row = await db.get<{ tenant_id: string }>('SELECT tenant_id FROM shops WHERE id = ?', shopId);
  if (!row) throw AppError.notFound('Shop not found');
  return row.tenant_id;
}

/** Lock the tenant row so concurrent registrations serialize on the count check. */
async function lockTenant(db: DbClient, tenantId: string): Promise<{ extra: number }> {
  const row = await db.get<{ extra_terminals: number }>(
    'SELECT extra_terminals FROM tenants WHERE id = ? FOR UPDATE',
    tenantId,
  );
  if (!row) throw AppError.notFound('Tenant not found');
  return { extra: Number(row.extra_terminals) };
}

async function includedTerminals(db: DbClient, tenantId: string): Promise<number> {
  const row = await db.get<{ included_terminals: number }>(
    `SELECT lp.included_terminals
     FROM licenses l JOIN license_plans lp ON lp.code = l.plan_code
     WHERE l.tenant_id = ?
     ORDER BY l.issued_at DESC
     LIMIT 1`,
    tenantId,
  );
  return row ? Number(row.included_terminals) : DEFAULT_INCLUDED_TERMINALS;
}

/** Expired pairings never count and are deleted on the next write. */
async function sweepExpiredPairings(db: DbClient, tenantId: string): Promise<void> {
  await db.run(
    `DELETE t FROM terminals t JOIN shops s ON s.id = t.shop_id
     WHERE s.tenant_id = ? AND t.status = 'PENDING' AND t.pairing_expires_at < ?`,
    tenantId,
    new Date().toISOString(),
  );
}

async function usedCount(db: DbClient, tenantId: string): Promise<number> {
  const row = await db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM terminals t JOIN shops s ON s.id = t.shop_id
     WHERE s.tenant_id = ?
       AND (t.status = 'ACTIVE' OR (t.status = 'PENDING' AND t.pairing_expires_at >= ?))`,
    tenantId,
    new Date().toISOString(),
  );
  return Number(row?.n ?? 0);
}

async function overviewForTenant(db: DbClient, tenantId: string, shopId?: string): Promise<TerminalOverview> {
  const tenant = await db.get<{ extra_terminals: number }>(
    'SELECT extra_terminals FROM tenants WHERE id = ?',
    tenantId,
  );
  if (!tenant) throw AppError.notFound('Tenant not found');
  const included = await includedTerminals(db, tenantId);
  const extra = Number(tenant.extra_terminals);
  const now = new Date().toISOString();
  const rows = await db.all<TerminalRow>(
    `SELECT ${TERMINAL_COLUMNS} FROM terminals t JOIN shops s ON s.id = t.shop_id
     WHERE s.tenant_id = ? ${shopId ? 'AND t.shop_id = ?' : ''}
       AND (t.status = 'ACTIVE'
            OR (t.status = 'PENDING' AND t.pairing_expires_at >= ?)
            OR (t.status = 'REVOKED' AND t.registered_at IS NOT NULL))
     ORDER BY t.created_at, t.id`,
    ...(shopId ? [tenantId, shopId, now] : [tenantId, now]),
  );
  return {
    entitlement: { included, extra, total: included + extra },
    used: await usedCount(db, tenantId),
    terminals: rows.map(toView),
  };
}

/** Pharmacy admin view — the caller's shop only. */
export async function listTerminals(db: DbClient, shopId: string): Promise<TerminalOverview> {
  return overviewForTenant(db, await tenantIdForShop(db, shopId), shopId);
}

function limitError(total: number): AppError {
  return new AppError(
    'TERMINAL_LIMIT_REACHED',
    `Your plan includes ${total} POS terminal${total === 1 ? '' : 's'}. ` +
      'Purchase an additional POS license to register another computer.',
    409,
    { entitlement: total },
  );
}

async function nextTerminalName(db: DbClient, tenantId: string): Promise<string> {
  const row = await db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM terminals t JOIN shops s ON s.id = t.shop_id
     WHERE s.tenant_id = ? AND t.registered_at IS NOT NULL`,
    tenantId,
  );
  return `POS-${String(Number(row?.n ?? 0) + 1).padStart(2, '0')}`;
}

async function loadView(db: DbClient, terminalId: string): Promise<TerminalView> {
  const row = await db.get<TerminalRow>(`SELECT ${TERMINAL_COLUMNS} FROM terminals t WHERE t.id = ?`, terminalId);
  if (!row) throw AppError.notFound('Terminal not found');
  return toView(row);
}

/** Registers the calling device. Without a pairing code this consumes a free slot directly;
 *  with one it claims the PENDING row (already counted) created by Add POS. */
export async function registerTerminal(
  pool: Pool,
  input: { shopId: string; userId: string | null; name?: string | undefined; pairingCode?: string | undefined },
): Promise<RegisteredTerminal> {
  return runInTransaction(pool, async (db) => {
    const tenantId = await tenantIdForShop(db, input.shopId);
    const { extra } = await lockTenant(db, tenantId);
    await sweepExpiredPairings(db, tenantId);

    const deviceKey = newDeviceKey();
    const now = new Date().toISOString();
    let terminalId: string;

    if (input.pairingCode) {
      const code = normalizePairingCode(input.pairingCode);
      // Same shop only: a code from another pharmacy is indistinguishable from a wrong one.
      const pending = await db.get<{ id: string }>(
        `SELECT id FROM terminals
         WHERE shop_id = ? AND pairing_code = ? AND status = 'PENDING' AND pairing_expires_at >= ?
         FOR UPDATE`,
        input.shopId,
        code,
        now,
      );
      if (!pending) {
        throw new AppError('INVALID_PAIRING_CODE', 'Pairing code is invalid, already used, or expired.', 400);
      }
      terminalId = pending.id;
      await db.run(
        `UPDATE terminals
         SET status = 'ACTIVE', is_active = 1, device_key_hash = ?, key_prefix = ?,
             pairing_code = NULL, pairing_expires_at = NULL, registered_at = ?, last_seen_at = ?
         WHERE id = ? AND shop_id = ?`,
        hashDeviceKey(deviceKey),
        deviceKey.slice(0, 8),
        now,
        now,
        terminalId,
        input.shopId,
      );
    } else {
      const total = (await includedTerminals(db, tenantId)) + extra;
      if ((await usedCount(db, tenantId)) >= total) throw limitError(total);
      terminalId = randomUUID();
      const name = input.name?.trim() || (await nextTerminalName(db, tenantId));
      await db.run(
        `INSERT INTO terminals (id, shop_id, name, is_active, status, device_key_hash, key_prefix, registered_at, last_seen_at, created_at)
         VALUES (?, ?, ?, 1, 'ACTIVE', ?, ?, ?, ?, ?)`,
        terminalId,
        input.shopId,
        name,
        hashDeviceKey(deviceKey),
        deviceKey.slice(0, 8),
        now,
        now,
        now,
      );
    }

    await writeAuditLog(db, {
      shopId: input.shopId,
      userId: input.userId,
      action: 'TERMINAL_REGISTERED',
      entityType: 'terminal',
      entityId: terminalId,
      metadata: { viaPairing: Boolean(input.pairingCode) },
    });
    return { terminal: await loadView(db, terminalId), deviceKey };
  });
}

/** "Add POS": reserves a slot as PENDING with a 15-minute single-use pairing code. */
export async function createPairing(
  pool: Pool,
  input: { shopId: string; userId: string | null },
): Promise<TerminalView> {
  return runInTransaction(pool, async (db) => {
    const tenantId = await tenantIdForShop(db, input.shopId);
    const { extra } = await lockTenant(db, tenantId);
    await sweepExpiredPairings(db, tenantId);

    const total = (await includedTerminals(db, tenantId)) + extra;
    if ((await usedCount(db, tenantId)) >= total) throw limitError(total);

    const id = randomUUID();
    const now = new Date();
    await db.run(
      `INSERT INTO terminals (id, shop_id, name, is_active, status, pairing_code, pairing_expires_at, created_at)
       VALUES (?, ?, ?, 0, 'PENDING', ?, ?, ?)`,
      id,
      input.shopId,
      await nextTerminalName(db, tenantId),
      newPairingCode(),
      new Date(now.getTime() + PAIRING_TTL_MS).toISOString(),
      now.toISOString(),
    );
    await writeAuditLog(db, {
      shopId: input.shopId,
      userId: input.userId,
      action: 'TERMINAL_PAIRING_CREATED',
      entityType: 'terminal',
      entityId: id,
    });
    return loadView(db, id);
  });
}

/** Shop-scoped: a terminal id from another pharmacy is a 404. Revoking frees the slot at once. */
export async function revokeTerminal(
  pool: Pool,
  input: { shopId: string; terminalId: string; userId: string | null },
): Promise<TerminalView> {
  return runInTransaction(pool, async (db) => {
    const row = await db.get<{ id: string }>(
      'SELECT id FROM terminals WHERE id = ? AND shop_id = ? FOR UPDATE',
      input.terminalId,
      input.shopId,
    );
    if (!row) throw AppError.notFound('Terminal not found');
    await applyRevoke(db, input.terminalId, input.shopId);
    await writeAuditLog(db, {
      shopId: input.shopId,
      userId: input.userId,
      action: 'TERMINAL_REVOKED',
      entityType: 'terminal',
      entityId: input.terminalId,
    });
    return loadView(db, input.terminalId);
  });
}

async function applyRevoke(db: DbClient, terminalId: string, shopId: string): Promise<void> {
  await db.run(
    `UPDATE terminals
     SET status = 'REVOKED', is_active = 0, pairing_code = NULL, pairing_expires_at = NULL
     WHERE id = ? AND shop_id = ?`,
    terminalId,
    shopId,
  );
}

/** Resolves a raw X-Terminal-Key to its terminal — only if ACTIVE and in the caller's shop. */
export async function resolveTerminalByKey(
  db: DbClient,
  shopId: string,
  rawKey: string,
): Promise<{ id: string; name: string } | null> {
  const row = await db.get<{ id: string; name: string; last_seen_at: string | null }>(
    `SELECT id, name, last_seen_at FROM terminals
     WHERE device_key_hash = ? AND shop_id = ? AND status = 'ACTIVE'`,
    hashDeviceKey(rawKey),
    shopId,
  );
  if (!row) return null;
  const now = Date.now();
  if (!row.last_seen_at || now - new Date(row.last_seen_at).getTime() > 60_000) {
    await db.run(
      'UPDATE terminals SET last_seen_at = ? WHERE id = ? AND shop_id = ?',
      new Date(now).toISOString(),
      row.id,
      shopId,
    );
  }
  return { id: row.id, name: row.name };
}

// --- Vendor-admin (platform) operations — reached only via /v1/admin/* (tenant.manage) ---

export async function getTenantTerminals(db: DbClient, tenantId: string): Promise<TerminalOverview> {
  return overviewForTenant(db, tenantId);
}

export async function setExtraTerminals(
  pool: Pool,
  tenantId: string,
  extraTerminals: number,
): Promise<TerminalOverview> {
  return runInTransaction(pool, async (db) => {
    const tenant = await db.get<{ id: string; is_system_tenant: number }>(
      'SELECT id, is_system_tenant FROM tenants WHERE id = ? FOR UPDATE',
      tenantId,
    );
    if (!tenant) throw AppError.notFound('Tenant not found');
    if (tenant.is_system_tenant === 1) {
      throw new AppError('SYSTEM_TENANT_PROTECTED', 'The SYSTEM tenant has no POS terminals.', 409);
    }
    await sweepExpiredPairings(db, tenantId);
    const total = (await includedTerminals(db, tenantId)) + extraTerminals;
    const used = await usedCount(db, tenantId);
    if (total < used) {
      throw new AppError(
        'TERMINAL_ENTITLEMENT_BELOW_USAGE',
        `${used} terminals are in use; revoke some before lowering the entitlement to ${total}.`,
        409,
        { used, total },
      );
    }
    await db.run('UPDATE tenants SET extra_terminals = ?, updated_at = ? WHERE id = ?', extraTerminals, new Date().toISOString(), tenantId);
    return overviewForTenant(db, tenantId);
  });
}

export async function revokeTenantTerminal(
  pool: Pool,
  tenantId: string,
  terminalId: string,
): Promise<TerminalOverview> {
  return runInTransaction(pool, async (db) => {
    // Ownership check: the terminal must sit in a shop of THIS tenant.
    const row = await db.get<{ id: string; shop_id: string }>(
      `SELECT t.id, t.shop_id FROM terminals t JOIN shops s ON s.id = t.shop_id
       WHERE t.id = ? AND s.tenant_id = ? FOR UPDATE`,
      terminalId,
      tenantId,
    );
    if (!row) throw AppError.notFound('Terminal not found');
    await applyRevoke(db, row.id, row.shop_id);
    await writeAuditLog(db, {
      shopId: row.shop_id,
      userId: null,
      action: 'TERMINAL_REVOKED',
      entityType: 'terminal',
      entityId: row.id,
      metadata: { by: 'vendor-admin' },
    });
    return overviewForTenant(db, tenantId);
  });
}

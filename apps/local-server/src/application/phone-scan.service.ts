import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Pool } from 'mysql2/promise';
import { CatalogService, compactProductQrCode } from '@retail-pos/domain-core';
import { runInTransaction, type DbClient } from '../infrastructure/database/connection.js';
import type { SqliteCatalogRepository } from '../infrastructure/database/repositories/catalog.repository.js';
import { writeAuditLog } from '../infrastructure/database/audit-log.js';
import { AppError } from '../shared/errors/app-error.js';

/**
 * Phone Scanner pairing/relay. See migration 037_phone_scan_sessions.sql for the schema
 * and the lifecycle this module drives: PENDING -> ACTIVE -> CLOSED | EXPIRED.
 *
 * Ten minutes is long enough to complete one bill and short enough that a QR left on
 * screen (e.g. photographed) isn't a standing attack surface — shorter than the 15-minute
 * terminal pairing TTL on purpose, since this token is shown to a customer-facing screen.
 */
export const SCAN_SESSION_TTL_MS = 10 * 60 * 1000;

export interface ScanSessionCreated {
  id: string;
  token: string;
  expiresAt: string;
}

export interface PhoneScanInfo {
  shopId: string;
  shopName: string;
  status: 'ACTIVE';
  expiresAt: string;
}

export interface ScanEvent {
  id: number;
  code: string;
  matched: boolean;
  createdAt: string;
}

interface SessionRow {
  id: string;
  shop_id: string;
  status: 'PENDING' | 'ACTIVE' | 'CLOSED' | 'EXPIRED';
  token_hash: string;
  expires_at: string;
  paired_at: string | null;
}

function hashToken(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

function newToken(): string {
  return randomBytes(24).toString('base64url');
}

/** Wrong id, wrong token, expired, or already closed are all the same 404 to the phone —
 *  never distinguish them, or an attacker can tell a guessed id from a guessed token. */
async function loadLiveSession(db: DbClient, id: string, token: string): Promise<SessionRow> {
  const row = await db.get<SessionRow>(
    `SELECT id, shop_id, status, token_hash, expires_at, paired_at
     FROM phone_scan_sessions WHERE id = ?`,
    id,
  );
  const expired = row && new Date(row.expires_at).getTime() < Date.now();
  if (!row || row.token_hash !== hashToken(token) || row.status === 'CLOSED' || row.status === 'EXPIRED' || expired) {
    if (row && row.status !== 'CLOSED' && row.status !== 'EXPIRED' && expired) {
      await db.run(`UPDATE phone_scan_sessions SET status = 'EXPIRED' WHERE id = ?`, row.id);
    }
    throw new AppError(
      'NOT_FOUND',
      'This scan session has ended. Open Phone Scanner again on the till and rescan the QR.',
      404,
    );
  }
  return row;
}

/** Called from the desktop, inside the same "sales.create" gate as POS Checkout itself —
 *  no separate permission, this is part of building a bill, not a standing feature. */
export async function createScanSession(
  pool: Pool,
  input: { shopId: string; terminalId: string | null; userId: string | null },
): Promise<ScanSessionCreated> {
  return runInTransaction(pool, async (db) => {
    // Expired rows never matter again; sweeping here (like sweepExpiredPairings() for
    // terminals) keeps the table from growing unbounded without a separate cron.
    await db.run(
      `DELETE FROM phone_scan_sessions WHERE shop_id = ? AND status IN ('PENDING','ACTIVE','EXPIRED') AND expires_at < ?`,
      input.shopId,
      new Date().toISOString(),
    );

    const id = randomUUID();
    const token = newToken();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SCAN_SESSION_TTL_MS).toISOString();
    await db.run(
      `INSERT INTO phone_scan_sessions
         (id, shop_id, terminal_id, created_by_user_id, token_hash, status, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?)`,
      id,
      input.shopId,
      input.terminalId,
      input.userId,
      hashToken(token),
      expiresAt,
      now.toISOString(),
    );
    await writeAuditLog(db, {
      shopId: input.shopId,
      userId: input.userId,
      action: 'PHONE_SCAN_SESSION_CREATED',
      entityType: 'phone_scan_session',
      entityId: id,
    });
    return { id, token, expiresAt };
  });
}

/** Public (token-authenticated, no JWT) — the phone's first call on loading /scan/:id.
 *  Flips PENDING -> ACTIVE exactly once so the desktop's poll can show "LIVE". */
export async function touchSessionForPhone(
  db: DbClient,
  input: { id: string; token: string },
): Promise<PhoneScanInfo> {
  const row = await loadLiveSession(db, input.id, input.token);
  const shop = await db.get<{ name: string }>('SELECT name FROM shops WHERE id = ?', row.shop_id);
  if (row.status === 'PENDING') {
    await db.run(
      `UPDATE phone_scan_sessions SET status = 'ACTIVE', paired_at = ? WHERE id = ?`,
      new Date().toISOString(),
      row.id,
    );
  }
  return {
    shopId: row.shop_id,
    shopName: shop?.name ?? 'Pharmacy',
    status: 'ACTIVE',
    expiresAt: row.expires_at,
  };
}

/** Public (token-authenticated) — every code the phone decodes or types manually.
 *  `shopId` always comes from the session row, never the request, so a forged/guessed
 *  session id can only ever resolve within whatever shop actually owns it (and a wrong
 *  token already 404s before this point). */
export async function recordScan(
  pool: Pool,
  catalogRepo: SqliteCatalogRepository,
  input: { id: string; token: string; code: string },
): Promise<{ accepted: true; matched: boolean; productName: string | null }> {
  // A product-QR link carries a ~290-char token; keep only its compact path (<= the 255-char column).
  const code = compactProductQrCode(input.code.trim());
  if (!code) throw AppError.validation('code is required');
  if (code.length > 255) throw AppError.validation('code is too long');

  return runInTransaction(pool, async (db) => {
    const row = await loadLiveSession(db, input.id, input.token);
    // Same resolver as the desktop's barcode search, so a product QR matches here too.
    const { products } = await new CatalogService({ catalogRepo }).searchProducts(row.shop_id, {
      barcode: code,
      limit: 1,
    });
    const matched = products.length > 0;
    await db.run(
      `INSERT INTO phone_scan_events (session_id, code, matched, created_at) VALUES (?, ?, ?, ?)`,
      row.id,
      code,
      matched ? 1 : 0,
      new Date().toISOString(),
    );
    await db.run(
      `UPDATE phone_scan_sessions SET last_scan_at = ? WHERE id = ?`,
      new Date().toISOString(),
      row.id,
    );
    return { accepted: true, matched, productName: matched ? products[0]!.name : null };
  });
}

/** Desktop poll — shop-scoped so a session id from another pharmacy 404s like everywhere
 *  else in this codebase (see the shop-scoping rule in .claude/CLAUDE.md). */
export async function pollEvents(
  db: DbClient,
  input: { id: string; shopId: string; afterId: number },
): Promise<{ status: string; paired: boolean; events: ScanEvent[] }> {
  const row = await db.get<SessionRow>(
    `SELECT id, shop_id, status, token_hash, expires_at, paired_at
     FROM phone_scan_sessions WHERE id = ? AND shop_id = ?`,
    input.id,
    input.shopId,
  );
  if (!row) throw AppError.notFound('Scan session not found');

  const events = await db.all<{ id: number; code: string; matched: number; created_at: string }>(
    `SELECT id, code, matched, created_at FROM phone_scan_events
     WHERE session_id = ? AND id > ? ORDER BY id`,
    row.id,
    input.afterId,
  );
  return {
    status: row.status,
    paired: row.paired_at != null,
    events: events.map((e) => ({
      id: e.id,
      code: e.code,
      matched: e.matched === 1,
      createdAt: e.created_at,
    })),
  };
}

export async function closeSession(db: DbClient, input: { id: string; shopId: string }): Promise<void> {
  await db.run(
    `UPDATE phone_scan_sessions SET status = 'CLOSED' WHERE id = ? AND shop_id = ? AND status != 'CLOSED'`,
    input.id,
    input.shopId,
  );
}

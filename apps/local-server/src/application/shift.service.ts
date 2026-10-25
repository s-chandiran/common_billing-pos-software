import { randomUUID } from 'node:crypto';
import type { Pool } from 'mysql2/promise';
import { runInTransaction, type DbClient } from '../infrastructure/database/connection.js';
import { writeAuditLog } from '../infrastructure/database/audit-log.js';
import { AppError } from '../shared/errors/app-error.js';

/**
 * Per-terminal cash drawer. Opening a shift is optional and never gates a sale.
 * One OPEN shift per terminal is a lock-and-check on `terminals` (MySQL has no
 * partial unique index). Expected cash is recomputed from payments, movements,
 * and in-window returns/voids — it is never stored on `shifts`.
 */

export interface ShiftView {
  id: string;
  shopId: string;
  terminalId: string;
  status: 'OPEN' | 'CLOSED';
  openingFloatPaise: number;
  openedBy: string | null;
  openedAt: string;
  countedCashPaise: number | null;
  closingNote: string | null;
  closedBy: string | null;
  closedAt: string | null;
  createdAt: string;
}

export interface ShiftMovementView {
  id: string;
  shiftId: string;
  type: 'CASH_IN' | 'CASH_OUT';
  amountPaise: number;
  reason: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface PaymentMethodTotal {
  method: string;
  totalPaise: number;
  txCount: number;
}

export interface ShiftSummaryView extends ShiftView {
  movements: ShiftMovementView[];
  payments: PaymentMethodTotal[];
  cashSalesPaise: number;
  cashRefundsPaise: number;
  expectedCashPaise: number;
  variancePaise: number | null;
}

export interface ShiftHistoryPage {
  items: ShiftView[];
  page: number;
  pageSize: number;
  total: number;
}

interface ShiftRow {
  id: string;
  shop_id: string;
  terminal_id: string;
  status: 'OPEN' | 'CLOSED';
  opening_float_paise: number | string;
  opened_by: string | null;
  opened_at: string;
  counted_cash_paise: number | string | null;
  closing_note: string | null;
  closed_by: string | null;
  closed_at: string | null;
  created_at: string;
}

interface MovementRow {
  id: string;
  shift_id: string;
  type: 'CASH_IN' | 'CASH_OUT';
  amount_paise: number | string;
  reason: string | null;
  created_by: string | null;
  created_at: string;
}

const SHIFT_COLUMNS =
  'id, shop_id, terminal_id, status, opening_float_paise, opened_by, opened_at, counted_cash_paise, closing_note, closed_by, closed_at, created_at';

function sqlInt(value: unknown): number {
  if (value == null) return 0;
  const n = typeof value === 'bigint' ? Number(value) : Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function sqlIntOrNull(value: unknown): number | null {
  if (value == null) return null;
  return sqlInt(value);
}

function toView(row: ShiftRow): ShiftView {
  return {
    id: row.id,
    shopId: row.shop_id,
    terminalId: row.terminal_id,
    status: row.status,
    openingFloatPaise: sqlInt(row.opening_float_paise),
    openedBy: row.opened_by,
    openedAt: row.opened_at,
    countedCashPaise: sqlIntOrNull(row.counted_cash_paise),
    closingNote: row.closing_note,
    closedBy: row.closed_by,
    closedAt: row.closed_at,
    createdAt: row.created_at,
  };
}

function toMovementView(row: MovementRow): ShiftMovementView {
  return {
    id: row.id,
    shiftId: row.shift_id,
    type: row.type,
    amountPaise: sqlInt(row.amount_paise),
    reason: row.reason,
    createdBy: row.created_by,
    createdAt: row.created_at,
  };
}

/** Cash portion of a refund. A full refund uses the cash tender exactly so rounding cannot drift. */
function cashShare(refundPaise: number, cashPaid: number, saleTotal: number): number {
  if (refundPaise <= 0 || cashPaid <= 0 || saleTotal <= 0) return 0;
  if (refundPaise >= saleTotal) return cashPaid;
  const share = Number((BigInt(refundPaise) * BigInt(cashPaid)) / BigInt(saleTotal));
  return Math.min(cashPaid, share);
}

async function lockTerminal(db: DbClient, shopId: string, terminalId: string): Promise<void> {
  const row = await db.get<{ id: string }>(
    'SELECT id FROM terminals WHERE id = ? AND shop_id = ? FOR UPDATE',
    terminalId,
    shopId,
  );
  if (!row) throw AppError.notFound('Terminal not found');
}

async function loadOpenShiftForUpdate(
  db: DbClient,
  shopId: string,
  terminalId: string,
): Promise<ShiftRow> {
  const row = await db.get<ShiftRow>(
    `SELECT ${SHIFT_COLUMNS} FROM shifts
     WHERE shop_id = ? AND terminal_id = ? AND status = 'OPEN'
     FOR UPDATE`,
    shopId,
    terminalId,
  );
  if (!row) throw AppError.conflict('NO_OPEN_SHIFT');
  return row;
}

interface TenderRow {
  method: string;
  tx_count: number | string;
  total_paise: number | string;
}

interface ReturnRow {
  sale_id: string;
  total_refund_paise: number | string;
  sale_total_paise: number | string;
  sale_created_at: string;
  sale_status: string;
  cash_paid_paise: number | string;
  voided_before_end: number | string;
  cancelled_before_end: number | string;
}

interface PreWindowVoidRow {
  cash_paid_paise: number | string;
}

/**
 * Expected drawer cash for [openedAt, windowEnd).
 * Gross tenders include sales created in the window. A sale fully reversed inside
 * the window (void, or full return that set CANCELLED) is omitted — its net is zero.
 * A reversal after windowEnd stays in the gross figure, so closing a shift freezes it.
 * Cash refunds are the cash share of partial returns in the window, plus returns of
 * sales rung before the shift, plus cash from voids of those earlier sales.
 */
async function computeExpectedCash(
  db: DbClient,
  shift: ShiftRow,
  windowEnd: string,
): Promise<{
  payments: PaymentMethodTotal[];
  cashSalesPaise: number;
  cashRefundsPaise: number;
  expectedCashPaise: number;
}> {
  const openedAt = shift.opened_at;
  const tenderRows = await db.all<TenderRow>(
    `SELECT sp.method,
            COUNT(DISTINCT sp.sale_id) AS tx_count,
            COALESCE(SUM(sp.amount_paise), 0) AS total_paise
     FROM payments sp
     JOIN sales s ON s.id = sp.sale_id
     WHERE s.shop_id = ? AND s.terminal_id = ?
       AND s.created_at >= ? AND s.created_at < ?
       AND s.status IN ('COMPLETED', 'VOID', 'CANCELLED')
       AND NOT EXISTS (
         SELECT 1 FROM sale_voids v
         WHERE v.sale_id = s.id AND v.created_at < ?
       )
       AND NOT (
         s.status = 'CANCELLED'
         AND EXISTS (
           SELECT 1 FROM sale_returns r
           WHERE r.sale_id = s.id AND r.created_at < ?
         )
       )
     GROUP BY sp.method
     ORDER BY sp.method`,
    shift.shop_id,
    shift.terminal_id,
    openedAt,
    windowEnd,
    windowEnd,
    windowEnd,
  );

  const payments: PaymentMethodTotal[] = tenderRows.map((row) => ({
    method: row.method,
    totalPaise: sqlInt(row.total_paise),
    txCount: sqlInt(row.tx_count),
  }));
  const grossCash = payments.find((row) => row.method === 'CASH')?.totalPaise ?? 0;

  const returns = await db.all<ReturnRow>(
    `SELECT r.sale_id,
            r.total_refund_paise,
            s.total_paise AS sale_total_paise,
            s.created_at AS sale_created_at,
            s.status AS sale_status,
            COALESCE((
              SELECT SUM(p.amount_paise) FROM payments p
              WHERE p.sale_id = s.id AND p.method = 'CASH'
            ), 0) AS cash_paid_paise,
            EXISTS (
              SELECT 1 FROM sale_voids v
              WHERE v.sale_id = s.id AND v.created_at < ?
            ) AS voided_before_end,
            (s.status = 'CANCELLED' AND EXISTS (
              SELECT 1 FROM sale_returns r2
              WHERE r2.sale_id = s.id AND r2.created_at < ?
            )) AS cancelled_before_end
     FROM sale_returns r
     JOIN sales s ON s.id = r.sale_id
     WHERE s.shop_id = ? AND s.terminal_id = ?
       AND r.created_at >= ? AND r.created_at < ?
     ORDER BY r.created_at, r.id`,
    windowEnd,
    windowEnd,
    shift.shop_id,
    shift.terminal_id,
    openedAt,
    windowEnd,
  );

  const refundedCashBySale = new Map<string, number>();
  let cashRefundsPaise = 0;
  for (const row of returns) {
    const inWindow = row.sale_created_at >= openedAt && row.sale_created_at < windowEnd;
    const fullyReversed =
      sqlInt(row.voided_before_end) === 1 || sqlInt(row.cancelled_before_end) === 1;
    // In-window full reversal is already omitted from gross. Don't subtract it again.
    if (inWindow && fullyReversed) continue;

    const cashPaid = sqlInt(row.cash_paid_paise);
    const already = refundedCashBySale.get(row.sale_id) ?? 0;
    const remaining = Math.max(0, cashPaid - already);
    const share = Math.min(
      remaining,
      cashShare(sqlInt(row.total_refund_paise), cashPaid, sqlInt(row.sale_total_paise)),
    );
    refundedCashBySale.set(row.sale_id, already + share);
    cashRefundsPaise += share;
  }

  // Voids of sales rung before this shift: the original cash is not in gross, so subtract it.
  // A void of a sale rung inside the window is already omitted from gross.
  const priorVoids = await db.all<PreWindowVoidRow>(
    `SELECT COALESCE((
              SELECT SUM(p.amount_paise) FROM payments p
              WHERE p.sale_id = s.id AND p.method = 'CASH'
            ), 0) AS cash_paid_paise
     FROM sale_voids v
     JOIN sales s ON s.id = v.sale_id
     WHERE s.shop_id = ? AND s.terminal_id = ?
       AND v.created_at >= ? AND v.created_at < ?
       AND NOT (s.created_at >= ? AND s.created_at < ?)`,
    shift.shop_id,
    shift.terminal_id,
    openedAt,
    windowEnd,
    openedAt,
    windowEnd,
  );
  for (const row of priorVoids) {
    cashRefundsPaise += sqlInt(row.cash_paid_paise);
  }

  const movementRows = await db.all<{ type: 'CASH_IN' | 'CASH_OUT'; total_paise: number | string }>(
    `SELECT type, COALESCE(SUM(amount_paise), 0) AS total_paise
     FROM shift_movements WHERE shift_id = ? GROUP BY type`,
    shift.id,
  );
  let cashIn = 0;
  let cashOut = 0;
  for (const row of movementRows) {
    if (row.type === 'CASH_IN') cashIn += sqlInt(row.total_paise);
    if (row.type === 'CASH_OUT') cashOut += sqlInt(row.total_paise);
  }

  const cashSalesPaise = grossCash - cashRefundsPaise;
  const expectedCashPaise = sqlInt(shift.opening_float_paise) + cashIn - cashOut + cashSalesPaise;
  return { payments, cashSalesPaise, cashRefundsPaise, expectedCashPaise };
}

async function loadMovements(db: DbClient, shiftId: string): Promise<ShiftMovementView[]> {
  const rows = await db.all<MovementRow>(
    `SELECT id, shift_id, type, amount_paise, reason, created_by, created_at
     FROM shift_movements WHERE shift_id = ? ORDER BY created_at, id`,
    shiftId,
  );
  return rows.map(toMovementView);
}

async function toSummary(db: DbClient, row: ShiftRow, windowEnd: string): Promise<ShiftSummaryView> {
  const cash = await computeExpectedCash(db, row, windowEnd);
  const counted = sqlIntOrNull(row.counted_cash_paise);
  return {
    ...toView(row),
    movements: await loadMovements(db, row.id),
    payments: cash.payments,
    cashSalesPaise: cash.cashSalesPaise,
    cashRefundsPaise: cash.cashRefundsPaise,
    expectedCashPaise: cash.expectedCashPaise,
    variancePaise: counted == null ? null : counted - cash.expectedCashPaise,
  };
}

export async function openShift(
  pool: Pool,
  input: { shopId: string; terminalId: string; userId: string; openingFloatPaise: number },
): Promise<ShiftView> {
  return runInTransaction(pool, async (db) => {
    await lockTerminal(db, input.shopId, input.terminalId);
    const existing = await db.get<{ id: string }>(
      `SELECT id FROM shifts WHERE terminal_id = ? AND status = 'OPEN' FOR UPDATE`,
      input.terminalId,
    );
    if (existing) throw AppError.conflict('This terminal already has an open shift');

    const now = new Date().toISOString();
    const id = randomUUID();
    await db.run(
      `INSERT INTO shifts (
        id, shop_id, terminal_id, status, opening_float_paise, opened_by, opened_at, created_at
      ) VALUES (?, ?, ?, 'OPEN', ?, ?, ?, ?)`,
      id,
      input.shopId,
      input.terminalId,
      input.openingFloatPaise,
      input.userId,
      now,
      now,
    );
    await writeAuditLog(db, {
      shopId: input.shopId,
      userId: input.userId,
      action: 'SHIFT_OPENED',
      entityType: 'shift',
      entityId: id,
      metadata: { terminalId: input.terminalId, openingFloatPaise: input.openingFloatPaise },
    });
    const row = await db.get<ShiftRow>(`SELECT ${SHIFT_COLUMNS} FROM shifts WHERE id = ?`, id);
    if (!row) throw AppError.internal('Shift was not saved');
    return toView(row);
  });
}

export async function recordShiftMovement(
  pool: Pool,
  input: {
    shopId: string;
    terminalId: string;
    userId: string;
    type: 'CASH_IN' | 'CASH_OUT';
    amountPaise: number;
    reason: string;
  },
): Promise<ShiftMovementView> {
  return runInTransaction(pool, async (db) => {
    await lockTerminal(db, input.shopId, input.terminalId);
    const shift = await loadOpenShiftForUpdate(db, input.shopId, input.terminalId);
    const now = new Date().toISOString();
    const id = randomUUID();
    await db.run(
      `INSERT INTO shift_movements (id, shift_id, type, amount_paise, reason, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      shift.id,
      input.type,
      input.amountPaise,
      input.reason,
      input.userId,
      now,
    );
    await writeAuditLog(db, {
      shopId: input.shopId,
      userId: input.userId,
      action: 'SHIFT_CASH_MOVEMENT',
      entityType: 'shift_movement',
      entityId: id,
      metadata: { shiftId: shift.id, type: input.type, amountPaise: input.amountPaise, reason: input.reason },
    });
    return {
      id,
      shiftId: shift.id,
      type: input.type,
      amountPaise: input.amountPaise,
      reason: input.reason,
      createdBy: input.userId,
      createdAt: now,
    };
  });
}

async function closeLockedShift(
  db: DbClient,
  input: {
    shopId: string;
    userId: string;
    shift: ShiftRow;
    countedCashPaise: number | null;
    closingNote: string | null;
    action: 'SHIFT_CLOSED' | 'SHIFT_FORCE_CLOSED';
    by?: 'admin-force-close';
  },
): Promise<ShiftSummaryView> {
  const closedAt = new Date().toISOString();
  const cash = await computeExpectedCash(db, input.shift, closedAt);
  const variancePaise =
    input.countedCashPaise == null ? null : input.countedCashPaise - cash.expectedCashPaise;
  const updated = await db.run(
    `UPDATE shifts
     SET status = 'CLOSED', counted_cash_paise = ?, closing_note = ?, closed_by = ?, closed_at = ?
     WHERE id = ? AND shop_id = ? AND status = 'OPEN'`,
    input.countedCashPaise,
    input.closingNote,
    input.userId,
    closedAt,
    input.shift.id,
    input.shopId,
  );
  if (updated.changes !== 1) throw AppError.conflict('Shift is not open');

  await writeAuditLog(db, {
    shopId: input.shopId,
    userId: input.userId,
    action: input.action,
    entityType: 'shift',
    entityId: input.shift.id,
    metadata: {
      ...(input.by ? { by: input.by } : {}),
      expectedCashPaise: cash.expectedCashPaise,
      countedCashPaise: input.countedCashPaise,
      variancePaise,
    },
  });

  const row = await db.get<ShiftRow>(
    `SELECT ${SHIFT_COLUMNS} FROM shifts WHERE id = ? AND shop_id = ?`,
    input.shift.id,
    input.shopId,
  );
  if (!row) throw AppError.internal('Shift was not saved');
  return toSummary(db, row, closedAt);
}

export async function closeShift(
  pool: Pool,
  input: {
    shopId: string;
    terminalId: string;
    userId: string;
    countedCashPaise: number;
    closingNote?: string;
  },
): Promise<ShiftSummaryView> {
  return runInTransaction(pool, async (db) => {
    await lockTerminal(db, input.shopId, input.terminalId);
    const shift = await loadOpenShiftForUpdate(db, input.shopId, input.terminalId);
    return closeLockedShift(db, {
      shopId: input.shopId,
      userId: input.userId,
      shift,
      countedCashPaise: input.countedCashPaise,
      closingNote: input.closingNote ?? null,
      action: 'SHIFT_CLOSED',
    });
  });
}

export async function getCurrentShift(
  db: DbClient,
  input: { shopId: string; terminalId: string },
): Promise<ShiftSummaryView | null> {
  const row = await db.get<ShiftRow>(
    `SELECT ${SHIFT_COLUMNS} FROM shifts
     WHERE shop_id = ? AND terminal_id = ? AND status = 'OPEN'`,
    input.shopId,
    input.terminalId,
  );
  if (!row) return null;
  return toSummary(db, row, new Date().toISOString());
}

export async function getShiftById(
  db: DbClient,
  input: { shopId: string; shiftId: string; userId: string; canViewAll: boolean },
): Promise<ShiftSummaryView> {
  const row = await db.get<ShiftRow>(
    `SELECT ${SHIFT_COLUMNS} FROM shifts WHERE id = ? AND shop_id = ?`,
    input.shiftId,
    input.shopId,
  );
  if (!row || (!input.canViewAll && row.opened_by !== input.userId)) {
    throw AppError.notFound('Shift not found');
  }
  const windowEnd = row.status === 'CLOSED' && row.closed_at ? row.closed_at : new Date().toISOString();
  return toSummary(db, row, windowEnd);
}

export async function listShiftHistory(
  db: DbClient,
  input: {
    shopId: string;
    userId: string;
    canViewAll: boolean;
    mine?: boolean;
    terminalId?: string;
    from?: string;
    to?: string;
    page: number;
    pageSize: number;
  },
): Promise<ShiftHistoryPage> {
  const page = Math.max(1, input.page);
  const pageSize = Math.min(100, Math.max(1, input.pageSize));
  const filters: string[] = ['shop_id = ?'];
  const params: unknown[] = [input.shopId];
  const ownOnly = !input.canViewAll || input.mine;
  if (ownOnly) {
    filters.push('opened_by = ?');
    params.push(input.userId);
  } else {
    if (input.terminalId) {
      filters.push('terminal_id = ?');
      params.push(input.terminalId);
    }
    if (input.from) {
      filters.push('opened_at >= ?');
      params.push(input.from);
    }
    if (input.to) {
      filters.push('opened_at < ?');
      params.push(input.to);
    }
  }
  const where = filters.join(' AND ');
  const totalRow = await db.get<{ total: number | string }>(
    `SELECT COUNT(*) AS total FROM shifts WHERE ${where}`,
    ...params,
  );
  const rows = await db.all<ShiftRow>(
    `SELECT ${SHIFT_COLUMNS} FROM shifts WHERE ${where}
     ORDER BY opened_at DESC, id DESC
     LIMIT ? OFFSET ?`,
    ...params,
    pageSize,
    (page - 1) * pageSize,
  );
  return {
    items: rows.map(toView),
    page,
    pageSize,
    total: sqlInt(totalRow?.total),
  };
}

export async function forceCloseShift(
  pool: Pool,
  input: {
    shopId: string;
    shiftId: string;
    adminUserId: string;
    countedCashPaise?: number;
    closingNote?: string;
  },
): Promise<ShiftSummaryView> {
  return runInTransaction(pool, async (db) => {
    // Peek without a lock so the terminal row is locked first — the same order as
    // open/close/movement. Locking the shift first deadlocks against those paths.
    const peek = await db.get<{ terminal_id: string }>(
      'SELECT terminal_id FROM shifts WHERE id = ? AND shop_id = ?',
      input.shiftId,
      input.shopId,
    );
    if (!peek) throw AppError.notFound('Shift not found');
    await lockTerminal(db, input.shopId, peek.terminal_id);
    const shift = await db.get<ShiftRow>(
      `SELECT ${SHIFT_COLUMNS} FROM shifts WHERE id = ? AND shop_id = ? FOR UPDATE`,
      input.shiftId,
      input.shopId,
    );
    if (!shift) throw AppError.notFound('Shift not found');
    if (shift.status !== 'OPEN') throw AppError.conflict('Shift is not open');
    return closeLockedShift(db, {
      shopId: input.shopId,
      userId: input.adminUserId,
      shift,
      countedCashPaise: input.countedCashPaise ?? null,
      closingNote: input.closingNote ?? null,
      action: 'SHIFT_FORCE_CLOSED',
      by: 'admin-force-close',
    });
  });
}

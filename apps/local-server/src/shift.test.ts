import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { provisionTenant } from './application/tenant-provisioning.service.js';
import { hashPassword } from './infrastructure/auth/password.js';

/** DB-backed drawer reconciliation. Needs DB_* against a scratch database (pos_test).
 *  buildApp() applies pending migrations, including 052 — do not point this at pos_hospital. */
const dbConfigured = Boolean(process.env.DB_USER && process.env.DB_PASSWORD && process.env.DB_NAME);

describe.skipIf(!dbConfigured)('shift and cash drawer', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let db: Awaited<ReturnType<typeof buildApp>>['db'];
  let accessToken: string;
  let userId: string;
  let shopId: string;
  let tenantId: string;
  let terminalKey: string;
  let terminalId: string;

  beforeAll(async () => {
    process.env.JWT_SECRET = 'test-jwt-secret-min-16-chars';
    process.env.SEED_ADMIN_PASSWORD = 'admin123';

    const built = await buildApp();
    app = built.app;
    db = built.db;
    await app.ready();

    const first = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { username: 'admin', password: 'admin123' },
    });
    expect(first.statusCode).toBe(200);
    const seeded = first.json().data;
    shopId = seeded.shop.id;
    tenantId = seeded.tenant.id;
    userId = seeded.user.id;

    const reg = await app.inject({
      method: 'POST',
      url: '/v1/terminals/register',
      headers: { authorization: `Bearer ${seeded.accessToken}` },
      payload: {},
    });
    expect(reg.statusCode).toBe(201);
    terminalKey = reg.json().data.deviceKey;
    terminalId = reg.json().data.terminal.id;

    // Login ran before this terminal existed, so that JWT has no terminalId.
    await db.db.run('DELETE FROM sessions');
    const login = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { username: 'admin', password: 'admin123' },
    });
    expect(login.statusCode).toBe(200);
    accessToken = login.json().data.accessToken;
    expect(login.json().data.terminal.id).toBe(terminalId);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await db.db.run('DELETE FROM shift_movements');
    await db.db.run('DELETE FROM shifts');
  });

  const headers = (token = accessToken, key = terminalKey) => ({
    authorization: `Bearer ${token}`,
    'x-terminal-key': key,
  });

  async function sell(
    payments: Array<{ method: 'CASH' | 'CARD' | 'UPI'; amountPaise: number }>,
    options?: { key?: string; quantity?: number; pricePaise?: number },
  ) {
    const quantity = options?.quantity ?? 1;
    const pricePaise = options?.pricePaise ?? payments.reduce((sum, payment) => sum + payment.amountPaise, 0) / quantity;
    const product = await app.inject({
      method: 'POST',
      url: '/v1/products',
      headers: headers(),
      payload: {
        name: `Shift ${randomUUID().slice(0, 8)}`,
        sellingPricePaise: pricePaise,
      },
    });
    expect(product.statusCode).toBe(201);
    const productId = product.json().data.id as string;
    const stock = await app.inject({
      method: 'POST',
      url: '/v1/inventory/opening-stock',
      headers: headers(),
      payload: { productId, quantity: 20 },
    });
    expect(stock.statusCode).toBeLessThan(300);
    const sale = await app.inject({
      method: 'POST',
      url: '/v1/sales',
      headers: headers(accessToken, options?.key ?? terminalKey),
      payload: {
        clientTransactionId: randomUUID(),
        items: [{ productId, quantity }],
        payments,
      },
    });
    expect(sale.statusCode).toBe(201);
    const body = sale.json().data;
    return { saleId: body.id as string, saleItemId: body.items[0].id as string, totalPaise: body.totalPaise as number };
  }

  async function open(float = 0, token = accessToken) {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/shifts/open',
      headers: headers(token),
      payload: { openingFloatPaise: float },
    });
    return res;
  }

  async function current() {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/shifts/current',
      headers: headers(),
    });
    expect(res.statusCode).toBe(200);
    return res.json().data;
  }

  async function returnQty(saleId: string, saleItemId: string, quantity: number) {
    const res = await app.inject({
      method: 'POST',
      url: `/v1/sales/${saleId}/returns`,
      headers: headers(),
      payload: {
        clientTransactionId: randomUUID(),
        items: [{ saleItemId, quantity }],
        reason: 'shift test',
      },
    });
    expect(res.statusCode).toBe(201);
    return res;
  }

  it('rejects a second open shift on the same terminal', async () => {
    expect((await open(1000)).statusCode).toBe(201);
    const second = await open(500);
    expect(second.statusCode).toBe(409);
    expect(second.json().error.code).toBe('CONFLICT');
  });

  it('lets a sale complete when no shift was ever opened', async () => {
    const sale = await sell([{ method: 'CASH', amountPaise: 1000 }]);
    expect(sale.totalPaise).toBe(1000);
    expect(await current()).toBeNull();
  });

  it('counts cash sales and cash-out, and shows UPI without putting it in the drawer', async () => {
    expect((await open(50_000)).statusCode).toBe(201);
    await sell([
      { method: 'CASH', amountPaise: 40_000 },
      { method: 'UPI', amountPaise: 60_000 },
    ]);
    const movement = await app.inject({
      method: 'POST',
      url: '/v1/shifts/current/movements',
      headers: headers(),
      payload: { type: 'CASH_OUT', amountPaise: 20_000, reason: 'To the safe' },
    });
    expect(movement.statusCode).toBe(201);

    const summary = await current();
    expect(summary.cashSalesPaise).toBe(40_000);
    expect(summary.cashRefundsPaise).toBe(0);
    expect(summary.expectedCashPaise).toBe(50_000 - 20_000 + 40_000);
    const methods = summary.payments.map((row: { method: string }) => row.method).sort();
    expect(methods).toEqual(['CASH', 'UPI']);
    expect(summary.payments.find((row: { method: string }) => row.method === 'UPI').totalPaise).toBe(60_000);
  });

  it('closes short and over, and records the signed variance', async () => {
    expect((await open(0)).statusCode).toBe(201);
    await sell([{ method: 'CASH', amountPaise: 10_000 }]);

    const short = await app.inject({
      method: 'POST',
      url: '/v1/shifts/current/close',
      headers: headers(),
      payload: { countedCashPaise: 7_000, closingNote: 'short' },
    });
    expect(short.statusCode).toBe(200);
    expect(short.json().data.expectedCashPaise).toBe(10_000);
    expect(short.json().data.variancePaise).toBe(-3_000);
    expect(short.json().data.status).toBe('CLOSED');

    expect((await open(0)).statusCode).toBe(201);
    await sell([{ method: 'CASH', amountPaise: 10_000 }]);
    const over = await app.inject({
      method: 'POST',
      url: '/v1/shifts/current/close',
      headers: headers(),
      payload: { countedCashPaise: 12_500 },
    });
    expect(over.statusCode).toBe(200);
    expect(over.json().data.variancePaise).toBe(2_500);
  });

  it('ignores a sale on another terminal and a sale from before the shift', async () => {
    await db.db.run('UPDATE tenants SET extra_terminals = extra_terminals + 1 WHERE id = ?', tenantId);
    const second = await app.inject({
      method: 'POST',
      url: '/v1/terminals/register',
      headers: headers(),
      payload: { name: 'Other counter' },
    });
    expect(second.statusCode).toBe(201);
    const otherKey = second.json().data.deviceKey as string;

    await sell([{ method: 'CASH', amountPaise: 8_000 }]);
    expect((await open(1_000)).statusCode).toBe(201);
    await sell([{ method: 'CASH', amountPaise: 3_000 }], { key: otherKey });
    await sell([{ method: 'CASH', amountPaise: 4_000 }]);

    const summary = await current();
    expect(summary.cashSalesPaise).toBe(4_000);
    expect(summary.expectedCashPaise).toBe(5_000);
  });

  it('refuses a movement and a close when nothing is open', async () => {
    const movement = await app.inject({
      method: 'POST',
      url: '/v1/shifts/current/movements',
      headers: headers(),
      payload: { type: 'CASH_IN', amountPaise: 100, reason: 'float' },
    });
    expect(movement.statusCode).toBe(409);
    expect(movement.json().error.message).toBe('NO_OPEN_SHIFT');

    const close = await app.inject({
      method: 'POST',
      url: '/v1/shifts/current/close',
      headers: headers(),
      payload: { countedCashPaise: 0 },
    });
    expect(close.statusCode).toBe(409);
    expect(close.json().error.message).toBe('NO_OPEN_SHIFT');
  });

  it('hides another pharmacy\'s shift', async () => {
    const opened = await open(0);
    expect(opened.statusCode).toBe(201);
    const shiftId = opened.json().data.id as string;

    const code = `SH${randomUUID().slice(0, 6).toUpperCase()}`;
    await provisionTenant(db.db, {
      tenantCode: code,
      displayName: 'Shift other shop',
      adminUsername: 'owner',
      passwordHash: await hashPassword('isolation-test-pw-1'),
    });
    const login = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { tenantCode: code, username: 'owner', password: 'isolation-test-pw-1' },
    });
    expect(login.statusCode).toBe(200);
    const foreign = await app.inject({
      method: 'GET',
      url: `/v1/shifts/${shiftId}`,
      headers: { authorization: `Bearer ${login.json().data.accessToken}` },
    });
    expect(foreign.statusCode).toBe(404);
  });

  it('lets a cashier see only their own shift, and lets shifts.view force-close', async () => {
    const adminShift = await open(100);
    expect(adminShift.statusCode).toBe(201);
    const adminShiftId = adminShift.json().data.id as string;

    const username = `cashier-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    await db.db.run(
      `INSERT INTO users (id, shop_id, username, password_hash, display_name, role_id, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'role-cashier', 1, ?, ?)`,
      randomUUID(),
      shopId,
      username,
      await hashPassword('cashier123'),
      'Shift cashier',
      now,
      now,
    );
    await db.db.run('DELETE FROM sessions');
    const login = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { username, password: 'cashier123' },
    });
    expect(login.statusCode).toBe(200);
    const cashierToken = login.json().data.accessToken as string;
    const cashierId = login.json().data.user.id as string;

    const hidden = await app.inject({
      method: 'GET',
      url: `/v1/shifts/${adminShiftId}`,
      headers: headers(cashierToken),
    });
    expect(hidden.statusCode).toBe(404);

    const denied = await app.inject({
      method: 'POST',
      url: `/v1/shifts/${adminShiftId}/force-close`,
      headers: headers(cashierToken),
      payload: {},
    });
    expect(denied.statusCode).toBe(403);

    const cashierHistory = await app.inject({
      method: 'GET',
      url: `/v1/shifts/history?terminalId=${terminalId}`,
      headers: headers(cashierToken),
    });
    expect(cashierHistory.statusCode).toBe(200);
    expect(cashierHistory.json().data.items).toEqual([]);

    const forced = await app.inject({
      method: 'POST',
      url: `/v1/shifts/${adminShiftId}/force-close`,
      headers: headers(),
      payload: {},
    });
    expect(forced.statusCode).toBe(200);
    expect(forced.json().data.variancePaise).toBeNull();
    expect(forced.json().data.countedCashPaise).toBeNull();
    expect(forced.json().data.expectedCashPaise).toBe(100);

    const own = await open(250, cashierToken);
    expect(own.statusCode).toBe(201);
    const ownId = own.json().data.id as string;

    const ownHistory = await app.inject({
      method: 'GET',
      url: '/v1/shifts/history?terminalId=not-a-real-terminal',
      headers: headers(cashierToken),
    });
    expect(ownHistory.json().data.items.map((row: { id: string }) => row.id)).toEqual([ownId]);
    expect(ownHistory.json().data.items[0].openedBy).toBe(cashierId);

    const mine = await app.inject({
      method: 'GET',
      url: '/v1/shifts/history?mine=1',
      headers: headers(),
    });
    expect(mine.json().data.items.map((row: { id: string }) => row.id)).toEqual([adminShiftId]);

    const adminHistory = await app.inject({
      method: 'GET',
      url: `/v1/shifts/history?terminalId=${terminalId}`,
      headers: headers(),
    });
    const adminIds = adminHistory.json().data.items.map((row: { id: string }) => row.id);
    expect(adminIds).toEqual(expect.arrayContaining([adminShiftId, ownId]));
  });

  it('writes an audit row for open, movement, close, and force-close', async () => {
    const opened = await open(500);
    const shiftId = opened.json().data.id as string;
    const movement = await app.inject({
      method: 'POST',
      url: '/v1/shifts/current/movements',
      headers: headers(),
      payload: { type: 'CASH_IN', amountPaise: 100, reason: 'Change fund' },
    });
    const movementId = movement.json().data.id as string;
    await app.inject({
      method: 'POST',
      url: '/v1/shifts/current/close',
      headers: headers(),
      payload: { countedCashPaise: 600 },
    });

    const again = await open(0);
    const forcedId = again.json().data.id as string;
    await app.inject({
      method: 'POST',
      url: `/v1/shifts/${forcedId}/force-close`,
      headers: headers(),
      payload: {},
    });

    const rows = await db.db.all<{ action: string; entity_id: string; metadata_json: string | null }>(
      `SELECT action, entity_id, metadata_json FROM audit_logs
       WHERE entity_id IN (?, ?, ?) ORDER BY created_at`,
      shiftId,
      movementId,
      forcedId,
    );
    expect(rows.map((row) => row.action)).toEqual([
      'SHIFT_OPENED',
      'SHIFT_CASH_MOVEMENT',
      'SHIFT_CLOSED',
      'SHIFT_OPENED',
      'SHIFT_FORCE_CLOSED',
    ]);
    const closed = rows.find((row) => row.action === 'SHIFT_CLOSED');
    expect(JSON.parse(closed!.metadata_json!)).toMatchObject({
      expectedCashPaise: 600,
      countedCashPaise: 600,
      variancePaise: 0,
    });
    const forced = rows.find((row) => row.action === 'SHIFT_FORCE_CLOSED');
    expect(JSON.parse(forced!.metadata_json!)).toMatchObject({
      by: 'admin-force-close',
      countedCashPaise: null,
      variancePaise: null,
    });
  });

  it('serializes two opens of the same terminal so only one succeeds', async () => {
    const [first, second] = await Promise.all([open(100), open(200)]);
    const statuses = [first.statusCode, second.statusCode].sort();
    expect(statuses).toEqual([201, 409]);
    const openRows = await db.db.get<{ total: number | string }>(
      `SELECT COUNT(*) AS total FROM shifts WHERE terminal_id = ? AND status = 'OPEN'`,
      terminalId,
    );
    expect(Number(openRows?.total)).toBe(1);
  });

  it('reduces expected cash by a partial cash refund and ignores a UPI refund', async () => {
    expect((await open(0)).statusCode).toBe(201);
    const cash = await sell([{ method: 'CASH', amountPaise: 2_000 }], { quantity: 2, pricePaise: 1_000 });
    await returnQty(cash.saleId, cash.saleItemId, 1);
    let summary = await current();
    expect(summary.cashRefundsPaise).toBe(1_000);
    expect(summary.cashSalesPaise).toBe(1_000);
    expect(summary.expectedCashPaise).toBe(1_000);

    await app.inject({
      method: 'POST',
      url: '/v1/shifts/current/close',
      headers: headers(),
      payload: { countedCashPaise: 1_000 },
    });
    expect((await open(0)).statusCode).toBe(201);
    const upi = await sell([{ method: 'UPI', amountPaise: 2_000 }], { quantity: 2, pricePaise: 1_000 });
    await returnQty(upi.saleId, upi.saleItemId, 1);
    summary = await current();
    expect(summary.cashRefundsPaise).toBe(0);
    expect(summary.cashSalesPaise).toBe(0);
    expect(summary.payments.find((row: { method: string }) => row.method === 'UPI').totalPaise).toBe(2_000);
  });

  it('subtracts only the cash share of a split-tender refund', async () => {
    expect((await open(0)).statusCode).toBe(201);
    const sale = await sell(
      [
        { method: 'CASH', amountPaise: 1_000 },
        { method: 'UPI', amountPaise: 1_000 },
      ],
      { quantity: 2, pricePaise: 1_000 },
    );
    await returnQty(sale.saleId, sale.saleItemId, 1);
    const summary = await current();
    expect(summary.cashRefundsPaise).toBe(500);
    expect(summary.cashSalesPaise).toBe(500);
    expect(summary.payments.find((row: { method: string }) => row.method === 'CASH').totalPaise).toBe(1_000);
  });

  it('nets an in-window void and an in-window full return to zero cash', async () => {
    expect((await open(0)).statusCode).toBe(201);
    const voided = await sell([{ method: 'CASH', amountPaise: 1_500 }]);
    const voidRes = await app.inject({
      method: 'POST',
      url: `/v1/sales/${voided.saleId}/void`,
      headers: headers(),
      payload: { clientTransactionId: randomUUID(), reason: 'wrong bill' },
    });
    expect(voidRes.statusCode).toBe(201);

    const returned = await sell([{ method: 'CASH', amountPaise: 2_500 }]);
    await returnQty(returned.saleId, returned.saleItemId, 1);

    const kept = await sell([{ method: 'CASH', amountPaise: 800 }]);
    const summary = await current();
    expect(summary.cashSalesPaise).toBe(kept.totalPaise);
    expect(summary.payments.find((row: { method: string }) => row.method === 'CASH').totalPaise).toBe(800);
  });

  it('does not rewrite a closed shift when the sale is voided afterwards', async () => {
    expect((await open(0)).statusCode).toBe(201);
    const sale = await sell([{ method: 'CASH', amountPaise: 4_200 }]);
    const closed = await app.inject({
      method: 'POST',
      url: '/v1/shifts/current/close',
      headers: headers(),
      payload: { countedCashPaise: 4_200 },
    });
    expect(closed.statusCode).toBe(200);
    const shiftId = closed.json().data.id as string;

    const voidRes = await app.inject({
      method: 'POST',
      url: `/v1/sales/${sale.saleId}/void`,
      headers: headers(),
      payload: { clientTransactionId: randomUUID(), reason: 'after close' },
    });
    expect(voidRes.statusCode).toBe(201);

    const detail = await app.inject({
      method: 'GET',
      url: `/v1/shifts/${shiftId}`,
      headers: headers(),
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().data.expectedCashPaise).toBe(4_200);
    expect(detail.json().data.variancePaise).toBe(0);
    expect(detail.json().data.cashSalesPaise).toBe(4_200);
  });

  it('subtracts a refund of a cash sale that was rung before the shift', async () => {
    const sale = await sell([{ method: 'CASH', amountPaise: 6_000 }]);
    expect((await open(2_000)).statusCode).toBe(201);
    await returnQty(sale.saleId, sale.saleItemId, 1);
    const summary = await current();
    expect(summary.cashRefundsPaise).toBe(6_000);
    expect(summary.cashSalesPaise).toBe(-6_000);
    expect(summary.expectedCashPaise).toBe(2_000 - 6_000);
    expect(summary.payments).toEqual([]);
  });
});

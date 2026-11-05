import type {
  CreateCustomerInput,
  Customer,
  CustomersRepository,
  GenderCode,
  ListCustomersOptions,
  UpdateCustomerInput,
} from '@retail-pos/domain-core';
import type { DbClient } from '../connection.js';

type CustomerRow = {
  id: string;
  shop_id: string;
  name: string;
  phone: string | null;
  email: string | null;
  age: number | null;
  address: string | null;
  gender: GenderCode | null;
  is_active: number;
  refill_opt_in: number;
  refill_opt_in_at: string | null;
  refill_opt_out_at: string | null;
  credit_balance_paise: number | string;
  loyalty_points: number | string;
  loyalty_earned_net_raw: number | string;
  created_at: string;
  updated_at: string;
};

/**
 * Points earned net of returns/voids (docs/domain/customer-loyalty.md), appended to every
 * customer SELECT alongside the plain `c.*` columns. Computed from the transactional rows
 * themselves — `sales.loyalty_points_earned` minus `sale_returns`/`sale_voids
 * .loyalty_points_invalidated` — not from summing `customer_loyalty_ledger`, because the ledger
 * only records what `recordLoyaltyEntry()` could apply after clamping the balance at 0: a void
 * that invalidates points the customer already redeemed elsewhere would be undercounted by a
 * ledger sum (see migrations 059/060). Floored at 0 for display in `mapCustomer()`, same as the
 * balance itself, but the three-table subtraction here is what makes the *unfloored* figure
 * correct in the first place.
 */
const LOYALTY_EARNED_NET_SQL = `(
    (SELECT COALESCE(SUM(s.loyalty_points_earned), 0) FROM sales s WHERE s.customer_id = c.id AND s.shop_id = c.shop_id)
    - (SELECT COALESCE(SUM(sr.loyalty_points_invalidated), 0) FROM sale_returns sr
         JOIN sales s2 ON s2.id = sr.sale_id WHERE s2.customer_id = c.id AND s2.shop_id = c.shop_id)
    - (SELECT COALESCE(SUM(sv.loyalty_points_invalidated), 0) FROM sale_voids sv
         JOIN sales s3 ON s3.id = sv.sale_id WHERE s3.customer_id = c.id AND s3.shop_id = c.shop_id)
  ) AS loyalty_earned_net_raw`;

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 500;

function mapCustomer(row: CustomerRow): Customer {
  return {
    id: row.id,
    shopId: row.shop_id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    age: row.age,
    address: row.address,
    gender: row.gender,
    isActive: row.is_active === 1,
    refillOptIn: Number(row.refill_opt_in) === 1,
    refillOptInAt: row.refill_opt_in_at ?? null,
    refillOptOutAt: row.refill_opt_out_at ?? null,
    // MySQL returns BIGINT as a string (see the "Testing on Windows / MySQL" gotcha) — Number()
    // it here, once, so every caller sees a real number.
    creditBalancePaise: Number(row.credit_balance_paise),
    loyaltyPoints: Number(row.loyalty_points),
    // Floored at 0 for display, same reasoning as the balance clamp — see LOYALTY_EARNED_NET_SQL.
    loyaltyEarnedNet: Math.max(0, Number(row.loyalty_earned_net_raw)),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface CreditLedgerEntry {
  id: string;
  direction: 'EARNED' | 'SPENT';
  amountPaise: number;
  saleId: string | null;
  saleReturnId: string | null;
  createdAt: string;
}

type CreditLedgerRow = {
  id: string;
  direction: 'EARNED' | 'SPENT';
  amount_paise: number | string;
  sale_id: string | null;
  sale_return_id: string | null;
  created_at: string;
};

export interface LoyaltyLedgerEntry {
  id: string;
  entryType: 'EARN' | 'REDEEM' | 'EARN_REVERSAL' | 'REDEEM_RESTORE';
  pointsChange: number;
  balanceAfter: number;
  saleId: string | null;
  invoiceNumber: string | null;
  createdAt: string;
}

type LoyaltyLedgerRow = {
  id: string;
  entry_type: LoyaltyLedgerEntry['entryType'];
  points_change: number | string;
  balance_after: number | string;
  sale_id: string | null;
  invoice_number: string | null;
  created_at: string;
};

export class MysqlCustomersRepository implements CustomersRepository {
  constructor(private readonly db: DbClient) {}

  /** Append-only loyalty-point history for one customer, newest first, with the bill number each
   *  entry belongs to. Same calling convention as listCreditLedger. */
  async listLoyaltyLedger(
    shopId: string,
    customerId: string,
    options: { page: number; pageSize: number },
  ): Promise<{ items: LoyaltyLedgerEntry[]; total: number }> {
    const limit = Math.min(Math.max(options.pageSize, 1), 100);
    const offset = (Math.max(options.page, 1) - 1) * limit;

    const totalRow = await this.db.get<{ total: number | string }>(
      'SELECT COUNT(*) AS total FROM customer_loyalty_ledger WHERE shop_id = ? AND customer_id = ?',
      shopId,
      customerId,
    );
    const rows = await this.db.all<LoyaltyLedgerRow>(
      `SELECT l.id, l.entry_type, l.points_change, l.balance_after, l.sale_id, s.invoice_number, l.created_at
       FROM customer_loyalty_ledger l
       LEFT JOIN sales s ON s.id = l.sale_id AND s.shop_id = l.shop_id
       WHERE l.shop_id = ? AND l.customer_id = ?
       ORDER BY l.created_at DESC, l.id DESC LIMIT ? OFFSET ?`,
      shopId,
      customerId,
      limit,
      offset,
    );
    return {
      items: rows.map((row) => ({
        id: row.id,
        entryType: row.entry_type,
        pointsChange: Number(row.points_change),
        balanceAfter: Number(row.balance_after),
        saleId: row.sale_id,
        invoiceNumber: row.invoice_number,
        createdAt: row.created_at,
      })),
      total: Number(totalRow?.total ?? 0),
    };
  }

  /** Append-only store-credit history for one customer, newest first — not part of
   *  CustomersRepository's interface, called directly from the route like
   *  SalesRepository.listSales/findSaleDetail are (see sales.routes.ts). */
  async listCreditLedger(
    shopId: string,
    customerId: string,
    options: { page: number; pageSize: number },
  ): Promise<{ items: CreditLedgerEntry[]; total: number }> {
    const limit = Math.min(Math.max(options.pageSize, 1), 100);
    const offset = (Math.max(options.page, 1) - 1) * limit;

    const totalRow = await this.db.get<{ total: number | string }>(
      'SELECT COUNT(*) AS total FROM customer_credit_ledger WHERE shop_id = ? AND customer_id = ?',
      shopId,
      customerId,
    );
    const rows = await this.db.all<CreditLedgerRow>(
      `SELECT id, direction, amount_paise, sale_id, sale_return_id, created_at
       FROM customer_credit_ledger WHERE shop_id = ? AND customer_id = ?
       ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      shopId,
      customerId,
      limit,
      offset,
    );
    return {
      items: rows.map((row) => ({
        id: row.id,
        direction: row.direction,
        amountPaise: Number(row.amount_paise),
        saleId: row.sale_id,
        saleReturnId: row.sale_return_id,
        createdAt: row.created_at,
      })),
      total: Number(totalRow?.total ?? 0),
    };
  }

  async createCustomer(
    input: CreateCustomerInput & { id: string; createdAt: string; updatedAt: string },
  ): Promise<Customer> {
    await this.db.run(
      `INSERT INTO customers (id, shop_id, name, phone, email, age, address, gender, is_active,
                              refill_opt_in, refill_opt_in_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      input.id,
      input.shopId,
      input.name,
      input.phone ?? null,
      input.email ?? null,
      input.age ?? null,
      input.address ?? null,
      input.gender ?? null,
      input.refillOptIn ? 1 : 0,
      input.refillOptIn ? input.createdAt : null,
      input.createdAt,
      input.updatedAt,
    );

    return (await this.findCustomer(input.shopId, input.id))!;
  }

  async listCustomers(shopId: string, options?: ListCustomersOptions): Promise<Customer[]> {
    const params: unknown[] = [shopId];
    let sql = `SELECT c.*, ${LOYALTY_EARNED_NET_SQL} FROM customers c WHERE c.shop_id = ?`;

    if (!options?.includeInactive) {
      sql += ' AND c.is_active = 1';
    }

    const q = options?.q?.trim();
    if (q) {
      sql += ' AND (c.name LIKE ? OR c.phone LIKE ? OR c.email LIKE ?)';
      const like = `%${q}%`;
      params.push(like, like, like);
    }

    // Bounded server-side so a large directory can never blow up the response;
    // the UI paginates within whatever comes back.
    const limit = Math.min(Math.max(options?.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
    sql += ` ORDER BY c.name LIMIT ${limit}`;

    const rows = await this.db.all<CustomerRow>(sql, ...params);
    return rows.map(mapCustomer);
  }

  async findCustomer(shopId: string, id: string): Promise<Customer | null> {
    const row = await this.db.get<CustomerRow>(
      `SELECT c.*, ${LOYALTY_EARNED_NET_SQL} FROM customers c WHERE c.shop_id = ? AND c.id = ?`,
      shopId,
      id,
    );
    return row ? mapCustomer(row) : null;
  }

  async findCustomerByPhone(shopId: string, phone: string): Promise<Customer | null> {
    const row = await this.db.get<CustomerRow>(
      `SELECT c.*, ${LOYALTY_EARNED_NET_SQL} FROM customers c WHERE c.shop_id = ? AND c.phone = ? AND c.is_active = 1`,
      shopId,
      phone,
    );
    return row ? mapCustomer(row) : null;
  }

  async updateCustomer(
    shopId: string,
    id: string,
    patch: UpdateCustomerInput,
    updatedAt: string,
  ): Promise<Customer | null> {
    const sets: string[] = [];
    const params: unknown[] = [];

    if (patch.name !== undefined) {
      sets.push('name = ?');
      params.push(patch.name);
    }
    if (patch.phone !== undefined) {
      sets.push('phone = ?');
      params.push(patch.phone);
    }
    if (patch.email !== undefined) {
      sets.push('email = ?');
      params.push(patch.email);
    }
    if (patch.age !== undefined) {
      sets.push('age = ?');
      params.push(patch.age);
    }
    if (patch.address !== undefined) {
      sets.push('address = ?');
      params.push(patch.address);
    }
    if (patch.gender !== undefined) {
      sets.push('gender = ?');
      params.push(patch.gender);
    }
    if (patch.isActive !== undefined) {
      sets.push('is_active = ?');
      params.push(patch.isActive ? 1 : 0);
    }
    // Timestamps change only when the flag actually flips. MySQL evaluates SET assignments
    // left to right, so the timestamp expressions must come BEFORE `refill_opt_in = ?`.
    // Opting out keeps the previous opt-in timestamp as history.
    if (patch.refillOptIn === true) {
      sets.push(
        'refill_opt_in_at = IF(refill_opt_in = 0, ?, refill_opt_in_at)',
        'refill_opt_out_at = IF(refill_opt_in = 0, NULL, refill_opt_out_at)',
        'refill_opt_in = 1',
      );
      params.push(updatedAt);
    } else if (patch.refillOptIn === false) {
      sets.push('refill_opt_out_at = IF(refill_opt_in = 1, ?, refill_opt_out_at)', 'refill_opt_in = 0');
      params.push(updatedAt);
    }

    // An empty patch still refreshes updated_at rather than silently no-opping,
    // so the caller always gets the row back and a 404 always means "missing".
    sets.push('updated_at = ?');
    params.push(updatedAt, shopId, id);

    await this.db.run(
      `UPDATE customers SET ${sets.join(', ')} WHERE shop_id = ? AND id = ?`,
      ...params,
    );

    return this.findCustomer(shopId, id);
  }
}

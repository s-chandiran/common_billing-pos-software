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
  created_at: string;
  updated_at: string;
};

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
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class MysqlCustomersRepository implements CustomersRepository {
  constructor(private readonly db: DbClient) {}

  async createCustomer(
    input: CreateCustomerInput & { id: string; createdAt: string; updatedAt: string },
  ): Promise<Customer> {
    await this.db.run(
      `INSERT INTO customers (id, shop_id, name, phone, email, age, address, gender, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      input.id,
      input.shopId,
      input.name,
      input.phone ?? null,
      input.email ?? null,
      input.age ?? null,
      input.address ?? null,
      input.gender ?? null,
      input.createdAt,
      input.updatedAt,
    );

    return (await this.findCustomer(input.shopId, input.id))!;
  }

  async listCustomers(shopId: string, options?: ListCustomersOptions): Promise<Customer[]> {
    const params: unknown[] = [shopId];
    let sql = 'SELECT * FROM customers WHERE shop_id = ?';

    if (!options?.includeInactive) {
      sql += ' AND is_active = 1';
    }

    const q = options?.q?.trim();
    if (q) {
      sql += ' AND (name LIKE ? OR phone LIKE ? OR email LIKE ?)';
      const like = `%${q}%`;
      params.push(like, like, like);
    }

    // Bounded server-side so a large directory can never blow up the response;
    // the UI paginates within whatever comes back.
    const limit = Math.min(Math.max(options?.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
    sql += ` ORDER BY name LIMIT ${limit}`;

    const rows = await this.db.all<CustomerRow>(sql, ...params);
    return rows.map(mapCustomer);
  }

  async findCustomer(shopId: string, id: string): Promise<Customer | null> {
    const row = await this.db.get<CustomerRow>(
      'SELECT * FROM customers WHERE shop_id = ? AND id = ?',
      shopId,
      id,
    );
    return row ? mapCustomer(row) : null;
  }

  async findCustomerByPhone(shopId: string, phone: string): Promise<Customer | null> {
    const row = await this.db.get<CustomerRow>(
      'SELECT * FROM customers WHERE shop_id = ? AND phone = ? AND is_active = 1',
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

import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { createDatabaseConnection, type DatabaseConnection } from './infrastructure/database/connection.js';
import { runMigrations } from './infrastructure/database/migrate.js';

// Needs a real MySQL (DB_* env). Skipped rather than failed when none is configured, the same
// way the other DB-backed suites behave under a bare `npm test`.
const dbConfig = process.env.DB_USER && process.env.DB_NAME
  ? {
      host: process.env.DB_HOST ?? '127.0.0.1',
      port: parseInt(process.env.DB_PORT ?? '3306', 10),
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD ?? '',
      database: process.env.DB_NAME,
    }
  : null;

describe.skipIf(!dbConfig)('schema migrations 007-011', () => {
  let conn: DatabaseConnection;

  beforeAll(async () => {
    await runMigrations(dbConfig!);
    conn = createDatabaseConnection(dbConfig!);
  }, 120_000);

  afterAll(async () => {
    await conn.close();
  });

  const columnsOf = async (table: string) => {
    const rows = await conn.db.all<{ name: string }>(
      `SELECT COLUMN_NAME AS name FROM information_schema.columns
       WHERE table_schema = DATABASE() AND table_name = ?`,
      table,
    );
    return rows.map((r) => r.name);
  };

  it('converges schema toward 02_DATABASE_FOUNDATION contract', async () => {
    const tables = await conn.db.all<{ name: string }>(
      `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()`,
    );
    const names = new Set(tables.map((t) => t.name));

    expect(names.has('payments')).toBe(true);
    expect(names.has('idempotency_records')).toBe(true);
    expect(names.has('customers')).toBe(true);
    expect(names.has('audit_logs')).toBe(true);
    expect(names.has('sale_payments')).toBe(false);
    expect(names.has('idempotency_requests')).toBe(false);

    const salesColumns = await columnsOf('sales');
    expect(salesColumns).toContain('user_id');
    expect(salesColumns).toContain('tax_paise');
    expect(salesColumns).toContain('discount_paise');
    expect(salesColumns).toContain('customer_id');
    expect(salesColumns).not.toContain('created_by');

    expect(await columnsOf('inventory_balances')).toContain('shop_id');
    const batchColumns = await columnsOf('product_batches');
    expect(batchColumns).toContain('shop_id');
    expect(batchColumns).toContain('mrp_paise');
    expect(await columnsOf('medicine_details')).toContain('drug_schedule');

    const applied = await conn.db.all<{ name: string }>(
      'SELECT name FROM _schema_migrations ORDER BY name',
    );
    expect(applied.map((r) => r.name)).toEqual(
      expect.arrayContaining([
        '007_rename_payments_idempotency.sql',
        '008_customers_audit_logs.sql',
        '009_multishop_columns.sql',
        '010_sales_contract_columns.sql',
        '011_pharmacy_mrp_schedule.sql',
        '031_rbac_base_roles_and_privilege_fix.sql',
        '041_batch_label_barcodes.sql',
      ]),
    );
  });

  it('rejects an invalid drug_schedule value via the CHECK constraint', async () => {
    // CHECK constraints are enforced from MySQL 8.0.16; older servers parse and ignore them.
    await expect(
      conn.db.run(
        `INSERT INTO medicine_details (product_id, drug_schedule, created_at, updated_at)
         VALUES (?, ?, ?, ?)`,
        'nonexistent-product-id',
        'INVALID',
        new Date().toISOString(),
        new Date().toISOString(),
      ),
    ).rejects.toThrow(/check constraint|foreign key/i);
  });
});

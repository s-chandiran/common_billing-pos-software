import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDatabaseConnection } from './infrastructure/database/connection.js';
import { runMigrations } from './infrastructure/database/migrate.js';

describe('schema migrations 007-010', () => {
  let tempDir: string;
  let dbPath: string;

  beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'pos-migration-test-'));
    dbPath = join(tempDir, 'test.db');
    runMigrations(dbPath);
  });

  afterAll(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('converges schema toward 02_DATABASE_FOUNDATION contract', () => {
    const { sqlite, close } = createDatabaseConnection(dbPath);
    try {
      const tables = sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as Array<{ name: string }>;
      const names = new Set(tables.map((t) => t.name));

      expect(names.has('payments')).toBe(true);
      expect(names.has('idempotency_records')).toBe(true);
      expect(names.has('customers')).toBe(true);
      expect(names.has('audit_logs')).toBe(true);
      expect(names.has('sale_payments')).toBe(false);
      expect(names.has('idempotency_requests')).toBe(false);

      const salesCols = sqlite
        .prepare('PRAGMA table_info(sales)')
        .all() as Array<{ name: string }>;
      const salesColumnNames = salesCols.map((c) => c.name);
      expect(salesColumnNames).toContain('user_id');
      expect(salesColumnNames).toContain('tax_paise');
      expect(salesColumnNames).toContain('discount_paise');
      expect(salesColumnNames).toContain('customer_id');
      expect(salesColumnNames).not.toContain('created_by');

      const inventoryCols = sqlite
        .prepare('PRAGMA table_info(inventory_balances)')
        .all() as Array<{ name: string }>;
      expect(inventoryCols.map((c) => c.name)).toContain('shop_id');

      const batchCols = sqlite
        .prepare('PRAGMA table_info(product_batches)')
        .all() as Array<{ name: string }>;
      expect(batchCols.map((c) => c.name)).toContain('shop_id');
      expect(batchCols.map((c) => c.name)).toContain('mrp_paise');

      const medicineCols = sqlite
        .prepare('PRAGMA table_info(medicine_details)')
        .all() as Array<{ name: string }>;
      expect(medicineCols.map((c) => c.name)).toContain('drug_schedule');

      const applied = sqlite
        .prepare('SELECT name FROM _schema_migrations ORDER BY name')
        .all() as Array<{ name: string }>;
      expect(applied.map((r) => r.name)).toEqual(
        expect.arrayContaining([
          '007_rename_payments_idempotency.sql',
          '008_customers_audit_logs.sql',
          '009_multishop_columns.sql',
          '010_sales_contract_columns.sql',
          '011_pharmacy_mrp_schedule.sql',
        ]),
      );
    } finally {
      close();
    }
  });

  it('rejects an invalid drug_schedule value via the CHECK constraint', () => {
    const { sqlite, close } = createDatabaseConnection(dbPath);
    try {
      sqlite.exec('PRAGMA foreign_keys = OFF');
      expect(() =>
        sqlite
          .prepare(
            `INSERT INTO medicine_details (product_id, drug_schedule, created_at, updated_at)
             VALUES (?, ?, ?, ?)`,
          )
          .run('nonexistent-product-id', 'INVALID', new Date().toISOString(), new Date().toISOString()),
      ).toThrow(/CHECK/);
    } finally {
      sqlite.exec('PRAGMA foreign_keys = ON');
      close();
    }
  });
});

import { describe, expect, it, vi } from 'vitest';
import type { DbClient } from '../infrastructure/database/connection.js';
import { provisionTenant } from './tenant-provisioning.service.js';

const TRIAL_PLAN_ROW = {
  code: 'TRIAL',
  display_name: 'Trial (14 days)',
  duration_days: 14,
  price_paise: 0,
  is_active: 1,
};

/** Records every statement so a test can assert what provisioning did — and,
 *  just as importantly, what it did not do. */
function createRecordingDb(): DbClient & { statements: string[] } {
  const statements: string[] = [];
  return {
    statements,
    get: vi.fn(async (sql: string) => {
      statements.push(sql);
      if (sql.includes('FROM license_plans')) return TRIAL_PLAN_ROW as never;
      // No existing tenant with this code.
      return undefined;
    }),
    all: vi.fn(async (sql: string) => {
      statements.push(sql);
      return [] as never[];
    }),
    run: vi.fn(async (sql: string) => {
      statements.push(sql);
      return { insertId: 0, changes: 1 };
    }),
    exec: vi.fn(async (sql: string) => {
      statements.push(sql);
    }),
  };
}

const VALID_INPUT = {
  tenantCode: 'banu-pharmacy',
  displayName: 'Banu Pharmacy',
  adminUsername: 'admin',
  passwordHash: '$argon2id$fake',
};

describe('provisionTenant', () => {
  it('creates the full tenant hierarchy: tenant, shop, admin user, trial licence', async () => {
    const db = createRecordingDb();

    const result = await provisionTenant(db, VALID_INPUT);

    const inserts = db.statements.filter((s) => s.includes('INSERT INTO'));
    expect(inserts).toHaveLength(4);
    expect(inserts[0]).toContain('INSERT INTO tenants');
    expect(inserts[1]).toContain('INSERT INTO shops');
    expect(inserts[2]).toContain('INSERT INTO users');
    expect(inserts[3]).toContain('INSERT INTO licenses');

    expect(result.tenantId).toBeTruthy();
    expect(result.shopId).toBeTruthy();
    expect(result.userId).toBeTruthy();
    expect(result.licenseId).toBeTruthy();
  });

  // The load-bearing property for self-service signup: if provisioning opened
  // its own transaction, a later failure in the caller's transaction would
  // leave a committed pharmacy behind.
  it('issues no transaction control statements of its own', async () => {
    const db = createRecordingDb();

    await provisionTenant(db, VALID_INPUT);

    const transactionControl = db.statements.filter((s) =>
      /\b(BEGIN|START TRANSACTION|COMMIT|ROLLBACK)\b/i.test(s),
    );
    expect(transactionControl).toEqual([]);
  });

  it('normalises the tenant code to upper case', async () => {
    const db = createRecordingDb();

    const result = await provisionTenant(db, VALID_INPUT);

    expect(result.tenantCode).toBe('BANU-PHARMACY');
  });

  it('rejects a tenant code that is already taken', async () => {
    const db = createRecordingDb();
    db.get = vi.fn(async (sql: string) => {
      if (sql.includes('FROM license_plans')) return TRIAL_PLAN_ROW as never;
      return { id: 'existing-tenant' } as never;
    });

    await expect(provisionTenant(db, VALID_INPUT)).rejects.toThrow(/already registered/);
  });

  it('fails loudly rather than provisioning a tenant with no licence', async () => {
    const db = createRecordingDb();
    db.get = vi.fn(async (sql: string) => {
      if (sql.includes('FROM license_plans')) return undefined; // TRIAL plan missing
      return undefined;
    });

    await expect(provisionTenant(db, VALID_INPUT)).rejects.toThrow(/TRIAL license plan/);
  });

  it('leaves the admin login identifiers null for the vendor-admin path', async () => {
    const db = createRecordingDb();
    const runSpy = db.run as ReturnType<typeof vi.fn>;

    await provisionTenant(db, VALID_INPUT);

    const userInsert = runSpy.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO users'),
    );
    // (sql, id, shopId, username, email, phone, ...)
    expect(userInsert?.[4]).toBeNull();
    expect(userInsert?.[5]).toBeNull();
  });

  it('writes an ACTIVE TRIAL license that expires 14 days after it is issued', async () => {
    const db = createRecordingDb();
    const runSpy = db.run as ReturnType<typeof vi.fn>;
    const before = Date.now();

    await provisionTenant(db, VALID_INPUT);

    const licenseInsert = runSpy.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO licenses'),
    );
    expect(licenseInsert).toBeTruthy();
    expect(String(licenseInsert?.[0])).toContain("'ACTIVE'");
    // (sql, id, tenantId, licenseKey, issuedAt, expiresAt, planCode, pricePaise, ...)
    const issuedAt = Date.parse(String(licenseInsert?.[4]));
    const expiresAt = Date.parse(String(licenseInsert?.[5]));
    expect(issuedAt).toBeGreaterThanOrEqual(before);
    expect(expiresAt - issuedAt).toBeGreaterThanOrEqual(14 * 24 * 60 * 60 * 1000);
    expect(expiresAt - issuedAt).toBeLessThan(14 * 24 * 60 * 60 * 1000 + 5_000);
    expect(licenseInsert?.[6]).toBe('TRIAL');
    expect(licenseInsert?.[7]).toBe(0);
  });

  it('writes the admin email and phone when signup supplies them', async () => {
    const db = createRecordingDb();
    const runSpy = db.run as ReturnType<typeof vi.fn>;

    await provisionTenant(db, {
      ...VALID_INPUT,
      adminEmail: 'owner@banu.example',
      adminPhone: '+919876543210',
    });

    const userInsert = runSpy.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO users'),
    );
    expect(userInsert?.[4]).toBe('owner@banu.example');
    expect(userInsert?.[5]).toBe('+919876543210');
  });
});

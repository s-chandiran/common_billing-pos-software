import { describe, expect, it } from 'vitest';
import type { DbClient } from './connection.js';
import { seedWithDb, VENDOR_ONLY_PERMISSIONS } from './seed.js';

/**
 * In-memory stand-in for the RBAC tables.
 *
 * The existing `createRecordingDb()` in tenant-provisioning.service.test.ts records SQL
 * strings and always answers "not found", which cannot express the state that caused
 * the bug these tests guard: migration 028 having already inserted a role before the
 * seed runs. This fake actually stores rows, so the seed's existence checks see them.
 *
 * It understands only the statements seedWithDb issues; anything else is recorded and
 * answered with "not found", which is the correct answer for the shop/user lookups a
 * seed against an empty database makes.
 */
interface FakeDb extends DbClient {
  roles: { id: string; name: string }[];
  permissions: { id: string; code: string }[];
  grants: { role_id: string; permission_id: string }[];
}

function createFakeDb(seedRows?: { roles?: { id: string; name: string }[] }): FakeDb {
  const roles: { id: string; name: string }[] = [...(seedRows?.roles ?? [])];
  const permissions: { id: string; code: string }[] = [];
  const grants: { role_id: string; permission_id: string }[] = [];

  const db: FakeDb = {
    roles,
    permissions,
    grants,

    async get<T>(sql: string, ...params: unknown[]) {
      if (sql.includes('FROM permissions WHERE code')) {
        return permissions.find((p) => p.code === params[0]) as T | undefined;
      }
      if (sql.includes('FROM roles WHERE id')) {
        return roles.find((r) => r.id === params[0]) as T | undefined;
      }
      if (sql.includes('FROM role_permissions')) {
        return grants.find(
          (g) => g.role_id === params[0] && g.permission_id === params[1],
        ) as T | undefined;
      }
      // Shops and users: nothing exists, so the seed creates them.
      return undefined;
    },

    async all<T>() {
      return [] as T[];
    },

    async run(sql: string, ...params: unknown[]) {
      if (sql.includes('INSERT INTO permissions')) {
        permissions.push({ id: params[0] as string, code: params[1] as string });
      } else if (sql.includes('INSERT INTO roles')) {
        roles.push({ id: params[0] as string, name: params[1] as string });
      } else if (sql.includes('INSERT INTO role_permissions')) {
        grants.push({ role_id: params[0] as string, permission_id: params[1] as string });
      }
      return { insertId: 0, changes: 1 };
    },

    async exec() {
      /* no DDL in the seed */
    },
  };

  return db;
}

/** Permission codes granted to a role, sorted for stable comparison. */
function grantedCodes(db: FakeDb, roleId: string): string[] {
  const byId = new Map(db.permissions.map((p) => [p.id, p.code]));
  return db.grants
    .filter((g) => g.role_id === roleId)
    .map((g) => byId.get(g.permission_id))
    .filter((code): code is string => code !== undefined)
    .sort();
}

describe('seedWithDb — RBAC', () => {
  it('creates the base roles even when a migration already inserted one', async () => {
    // Exactly the state migration 028 leaves on a fresh database: one role row exists,
    // so the old `IF (SELECT COUNT(*) FROM roles) = 0` guard skipped everything and the
    // seeded admin was left pointing at a role that did not exist — a permanent 401.
    const db = createFakeDb({ roles: [{ id: 'role-vendor-admin', name: 'VENDOR_ADMIN' }] });

    await seedWithDb(db);

    expect(db.roles.map((r) => r.id).sort()).toEqual([
      'role-cashier',
      'role-inventory-manager',
      'role-super-admin',
      'role-vendor-admin',
    ]);
    expect(grantedCodes(db, 'role-super-admin').length).toBeGreaterThan(0);
    // The pre-existing role is reused, not duplicated.
    expect(db.roles.filter((r) => r.id === 'role-vendor-admin')).toHaveLength(1);
  });

  it('never grants a vendor-only permission to SUPER_ADMIN', async () => {
    const db = createFakeDb();

    await seedWithDb(db);

    const superAdmin = grantedCodes(db, 'role-super-admin');
    const everyCode = db.permissions.map((p) => p.code).sort();

    // Compare the whole set, not just probe for tenant.manage: SUPER_ADMIN must hold
    // everything a pharmacy may hold, and exactly the vendor-only codes must be absent.
    // The vendor-only set is the seed's own constant (tenant.manage, backups.create,
    // backups.restore) so this cannot drift again when a permission is made vendor-only.
    expect(superAdmin).toEqual(everyCode.filter((code) => !VENDOR_ONLY_PERMISSIONS.has(code)));
    for (const code of VENDOR_ONLY_PERMISSIONS) {
      expect(superAdmin).not.toContain(code);
    }

    // ...while the vendor portal still works.
    expect(grantedCodes(db, 'role-vendor-admin')).toContain('tenant.manage');
  });

  it('grants CASHIER and INVENTORY_MANAGER exactly their documented sets', async () => {
    const db = createFakeDb();

    await seedWithDb(db);

    // sales.return/sales.void were added to CASHIER by migration 051 and seed.ts together.
    expect(grantedCodes(db, 'role-cashier')).toEqual([
      'customers.create',
      'customers.view',
      'sales.create',
      'sales.return',
      'sales.view',
      'sales.void',
    ]);
    expect(grantedCodes(db, 'role-inventory-manager')).toEqual([
      'inventory.adjust',
      'inventory.view',
      'products.create',
      'products.update',
      'products.view',
      'purchases.create',
    ]);
  });

  it('is idempotent: a second run changes nothing, ids included', async () => {
    const db = createFakeDb();

    await seedWithDb(db);
    const afterFirst = {
      roles: JSON.stringify(db.roles),
      permissions: JSON.stringify(db.permissions),
      grants: JSON.stringify(db.grants),
    };

    await seedWithDb(db);

    // Exact equality, not just counts: a seed that re-inserted with fresh UUIDs or
    // duplicated a logical grant would pass a count check and fail here.
    expect(JSON.stringify(db.roles)).toBe(afterFirst.roles);
    expect(JSON.stringify(db.permissions)).toBe(afterFirst.permissions);
    expect(JSON.stringify(db.grants)).toBe(afterFirst.grants);
  });
});

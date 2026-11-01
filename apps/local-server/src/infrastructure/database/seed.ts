import { createHash, randomUUID } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import {
  DEV_DEFAULT_SEED_ADMIN_PASSWORD,
  DEV_DEFAULT_SEED_VENDOR_ADMIN_PASSWORD,
  resolveSeedPassword,
} from '../../config/index.js';
import {
  createDatabaseConnection,
  type DbClient,
  type MysqlConnectionConfig,
} from './connection.js';

const DEFAULT_SHOP_ID = 'default';
const DEFAULT_ADMIN_USERNAME = 'admin';
const DEFAULT_TENANT_ID = 'tenant-0';
const SYSTEM_SHOP_ID = 'shop-system';
const VENDOR_ADMIN_USERNAME = 'vendor-admin';

interface SeedRole {
  id: string;
  name: string;
  permissions: string[];
}

const ROLES: SeedRole[] = [
  {
    id: 'role-super-admin',
    name: 'SUPER_ADMIN',
    permissions: ['*'],
  },
  {
    id: 'role-cashier',
    name: 'CASHIER',
    permissions: [
      'sales.create',
      'sales.view',
      'sales.return',
      'sales.void',
      'customers.create',
      'customers.view',
    ],
  },
  {
    id: 'role-inventory-manager',
    name: 'INVENTORY_MANAGER',
    permissions: [
      'products.create',
      'products.update',
      'products.view',
      'inventory.adjust',
      'inventory.view',
      'purchases.create',
    ],
  },
  {
    id: 'role-vendor-admin',
    name: 'VENDOR_ADMIN',
    // Backups dump the whole multi-tenant database (see VENDOR_ONLY_PERMISSIONS below),
    // so they belong to the platform operator, not to a pharmacy.
    permissions: ['tenant.manage', 'backups.create', 'backups.restore'],
  },
];

const ALL_PERMISSIONS = [
  { code: 'sales.create', description: 'Create sales' },
  { code: 'sales.view', description: 'View sales' },
  { code: 'sales.return', description: 'Process a sale return' },
  { code: 'sales.void', description: 'Void a sale' },
  { code: 'customers.create', description: 'Create customers' },
  { code: 'customers.view', description: 'View customers' },
  { code: 'products.create', description: 'Create products' },
  { code: 'products.update', description: 'Update products' },
  { code: 'products.view', description: 'View products' },
  { code: 'inventory.adjust', description: 'Adjust inventory' },
  { code: 'inventory.view', description: 'View inventory' },
  { code: 'purchases.create', description: 'Create purchases' },
  { code: 'reports.view', description: 'View reports' },
  { code: 'settings.view', description: 'View shop settings' },
  { code: 'settings.update', description: 'Update shop settings' },
  {
    code: 'settings.integrations',
    description: 'View and edit integration configuration (WhatsApp)',
  },
  { code: 'terminals.manage', description: 'Register, pair and revoke POS terminals' },
  {
    code: 'shifts.view',
    description: 'View shift history across all terminals and force-close a stuck shift',
  },
  {
    code: 'users.manage',
    description: 'Create and manage additional logins for this shop, within the paid seat limit',
  },
  { code: 'subscription.manage', description: 'Request and track subscription renewals for this pharmacy' },
  { code: 'backups.create', description: 'Create backups (vendor only)' },
  { code: 'backups.restore', description: 'Restore backups (vendor only)' },
  { code: 'tenant.manage', description: 'Create/manage tenants and licenses (vendor only)' },
];

/**
 * Permissions that belong to the vendor, not to a pharmacy.
 *
 * `provisionTenant()` assigns `role-super-admin` to every tenant administrator.
 * Therefore any permission granted to SUPER_ADMIN is effectively available to every
 * pharmacy administrator. Vendor-only capabilities MUST NOT be added to SUPER_ADMIN.
 *
 * They stay in `ALL_PERMISSIONS` — VENDOR_ADMIN needs them, and `/v1/admin/*` gates on
 * `tenant.manage` via `authorizeExact()`, which tests literal membership rather than
 * the `'*'` wildcard. Removing the permission from the catalogue would break the vendor
 * portal; excluding it from SUPER_ADMIN's expansion is the fix.
 */
export const VENDOR_ONLY_PERMISSIONS = new Set([
  'tenant.manage',
  // BackupService.createBackup() runs `mysqldump <database>` — the whole database, which
  // holds every pharmacy on the platform. The per-shop `backups` rows and the shop id in
  // the filename made it look scoped; the dump never was. Since provisionTenant() gives
  // role-super-admin to every tenant admin, and public signup mints those freely, leaving
  // these on SUPER_ADMIN let any trial account dump the platform. Migration 034 revokes
  // the existing grants; the backup routes gate with authorizeExact() so '*' does not
  // re-open them.
  'backups.create',
  'backups.restore',
]);

/** What `'*'` expands to: everything a pharmacy may hold, and nothing vendor-only. */
const SUPER_ADMIN_PERMISSIONS = ALL_PERMISSIONS.filter(
  (permission) => !VENDOR_ONLY_PERMISSIONS.has(permission.code),
);

/**
 * Writes the RBAC catalogue row by row, inserting only what is missing.
 *
 * This deliberately replaces an `IF (SELECT COUNT(*) FROM roles) = 0` guard around the
 * whole block. That guard assumed seed.ts was the only writer of `roles`, which stopped
 * being true once migration 028 began backfilling `role-vendor-admin`: migrations run
 * first, the count was no longer zero, and a brand-new database silently ended up with
 * no SUPER_ADMIN role and no permissions at all — leaving the seeded admin pointing at a
 * role row that does not exist and unable to log in (`users.role_id` has no enforced
 * foreign key, so the damage only surfaces at login's INNER JOIN).
 *
 * Per-row guards make the seed re-runnable and immune to that whole class of breakage:
 * a future migration inserting one RBAC row can no longer switch the seed off wholesale.
 */
async function seedRbac(db: DbClient, now: string): Promise<void> {
  const permIdByCode = new Map<string, string>();

  for (const perm of ALL_PERMISSIONS) {
    const existing = await db.get<{ id: string }>(
      'SELECT id FROM permissions WHERE code = ?',
      perm.code,
    );
    if (existing) {
      permIdByCode.set(perm.code, existing.id);
      continue;
    }
    const permId = randomUUID();
    permIdByCode.set(perm.code, permId);
    await db.run(
      'INSERT INTO permissions (id, code, description, created_at) VALUES (?, ?, ?, ?)',
      permId,
      perm.code,
      perm.description,
      now,
    );
  }

  for (const role of ROLES) {
    const existingRole = await db.get<{ id: string }>(
      'SELECT id FROM roles WHERE id = ?',
      role.id,
    );
    if (!existingRole) {
      await db.run(
        'INSERT INTO roles (id, name, description, created_at) VALUES (?, ?, ?, ?)',
        role.id,
        role.name,
        `${role.name} role`,
        now,
      );
    }

    // `'*'` means "everything a pharmacy may hold" — never the vendor-only permissions.
    const codes =
      role.permissions[0] === '*'
        ? SUPER_ADMIN_PERMISSIONS.map((p) => p.code)
        : role.permissions;

    for (const code of codes) {
      const permId = permIdByCode.get(code);
      if (!permId) continue;
      const existingGrant = await db.get<{ role_id: string }>(
        'SELECT role_id FROM role_permissions WHERE role_id = ? AND permission_id = ?',
        role.id,
        permId,
      );
      if (!existingGrant) {
        await db.run(
          'INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)',
          role.id,
          permId,
        );
      }
    }
  }
}

/**
 * Seeds against an existing connection. Split out of `runSeed` so the RBAC invariants
 * above can be unit-tested — mirrors `provisionTenant(db, input)`.
 */
export async function seedWithDb(db: DbClient): Promise<void> {
  // Resolved first, before this function writes anything at all, and regardless of
  // whether the accounts already exist: in production a missing or still-default
  // SEED_*_PASSWORD must abort the boot rather than leave a publicly known credential
  // on the platform-wide vendor-admin account. See resolveSeedPassword() in
  // config/index.ts — it cannot fix an account an earlier boot already created.
  const adminPassword = resolveSeedPassword(
    'SEED_ADMIN_PASSWORD',
    DEV_DEFAULT_SEED_ADMIN_PASSWORD,
  );
  const vendorPassword = resolveSeedPassword(
    'SEED_VENDOR_ADMIN_PASSWORD',
    DEV_DEFAULT_SEED_VENDOR_ADMIN_PASSWORD,
  );

  const now = new Date().toISOString();

  const shopExists = await db.get<{ id: string }>(
    'SELECT id FROM shops WHERE id = ?',
    DEFAULT_SHOP_ID,
  );

  if (!shopExists) {
    await db.run(
      `INSERT INTO shops (id, tenant_id, name, business_type, tax_config_json, invoice_prefix, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      DEFAULT_SHOP_ID,
      DEFAULT_TENANT_ID,
      'Default Pharmacy',
      'PHARMACY',
      JSON.stringify({ defaultTaxPercent: 0 }),
      'INV',
      now,
      now,
    );
  }

  await seedRbac(db, now);

  const adminExists = await db.get<{ id: string }>(
    'SELECT id FROM users WHERE username = ? AND shop_id = ?',
    DEFAULT_ADMIN_USERNAME,
    DEFAULT_SHOP_ID,
  );

  if (!adminExists) {
    const passwordHash = await hash(adminPassword, {
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });

    await db.run(
      `INSERT INTO users (id, shop_id, username, password_hash, display_name, role_id, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      randomUUID(),
      DEFAULT_SHOP_ID,
      DEFAULT_ADMIN_USERNAME,
      passwordHash,
      'Super Admin',
      'role-super-admin',
      now,
      now,
    );
  }

  // Vendor-admin account, seeded against the SYSTEM tenant's shop (created
  // by migration 020) so its login is never subject to any customer
  // tenant's license/active state.
  const vendorAdminExists = await db.get<{ id: string }>(
    'SELECT id FROM users WHERE username = ? AND shop_id = ?',
    VENDOR_ADMIN_USERNAME,
    SYSTEM_SHOP_ID,
  );

  if (!vendorAdminExists) {
    const vendorPasswordHash = await hash(vendorPassword, {
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });

    await db.run(
      `INSERT INTO users (id, shop_id, username, password_hash, display_name, role_id, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      randomUUID(),
      SYSTEM_SHOP_ID,
      VENDOR_ADMIN_USERNAME,
      vendorPasswordHash,
      'Vendor Admin',
      'role-vendor-admin',
      now,
      now,
    );
  }
}

export async function runSeed(config: MysqlConnectionConfig): Promise<void> {
  const { db, close } = createDatabaseConnection(config);
  try {
    await seedWithDb(db);
  } finally {
    await close();
  }
}

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('seed.ts')) {
  const config: MysqlConnectionConfig = {
    host: process.env.DB_HOST ?? '127.0.0.1',
    port: parseInt(process.env.DB_PORT ?? '3306', 10),
    user: process.env.DB_USER ?? 'root',
    password: process.env.DB_PASSWORD ?? '',
    database: process.env.DB_NAME ?? 'pos',
  };
  runSeed(config)
    .then(() => console.log('Seed completed'))
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exit(1);
    });
}

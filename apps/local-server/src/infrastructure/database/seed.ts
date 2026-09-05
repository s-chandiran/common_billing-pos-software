import { createHash, randomUUID } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import { createDatabaseConnection, type MysqlConnectionConfig } from './connection.js';

const DEFAULT_SHOP_ID = 'default';
const DEFAULT_TERMINAL_ID = 'counter-1';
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
    permissions: ['sales.create', 'sales.view', 'customers.create', 'customers.view'],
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
    permissions: ['tenant.manage'],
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
  { code: 'backups.create', description: 'Create backups' },
  { code: 'backups.restore', description: 'Restore backups' },
  { code: 'tenant.manage', description: 'Create/manage tenants and licenses (vendor only)' },
];

export async function runSeed(config: MysqlConnectionConfig): Promise<void> {
  const { db, close } = createDatabaseConnection(config);
  const now = new Date().toISOString();

  try {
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

      await db.run(
        `INSERT INTO terminals (id, shop_id, name, is_active, created_at)
         VALUES (?, ?, ?, 1, ?)`,
        DEFAULT_TERMINAL_ID,
        DEFAULT_SHOP_ID,
        'Counter 1',
        now,
      );
    }

    const roleCount = await db.get<{ c: number }>('SELECT COUNT(*) as c FROM roles');
    if (roleCount!.c === 0) {
      const permIdByCode = new Map<string, string>();
      for (const perm of ALL_PERMISSIONS) {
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
        await db.run(
          'INSERT INTO roles (id, name, description, created_at) VALUES (?, ?, ?, ?)',
          role.id,
          role.name,
          `${role.name} role`,
          now,
        );
        const codes =
          role.permissions[0] === '*'
            ? ALL_PERMISSIONS.map((p) => p.code)
            : role.permissions;
        for (const code of codes) {
          const permId = permIdByCode.get(code);
          if (permId) {
            await db.run(
              'INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)',
              role.id,
              permId,
            );
          }
        }
      }
    }

    const adminExists = await db.get<{ id: string }>(
      'SELECT id FROM users WHERE username = ? AND shop_id = ?',
      DEFAULT_ADMIN_USERNAME,
      DEFAULT_SHOP_ID,
    );

    if (!adminExists) {
      const password = process.env.SEED_ADMIN_PASSWORD ?? 'admin123';
      const passwordHash = await hash(password, {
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
      const vendorPassword = process.env.SEED_VENDOR_ADMIN_PASSWORD ?? 'vendor123';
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

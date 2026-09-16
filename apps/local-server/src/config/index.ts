import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const NODE_ENVS = ['development', 'test', 'production'] as const;
export type NodeEnv = (typeof NODE_ENVS)[number];

export interface ServerConfig {
  port: number;
  host: string;
  db: {
    host: string;
    port: number;
    user: string;
    password: string;
    database: string;
  };
  backupDir: string;
  purchaseInvoiceDir: string;
  shopLogoDir: string;
  logLevel: string;
  nodeEnv: NodeEnv;
  jwtSecret: string;
  frontendOrigin: string | null;
}

// Ships in .env.example for local dev only — must never sign real tokens in production.
const DEV_DEFAULT_JWT_SECRET = 'dev-secret-change-in-production-min-16-chars';

export function loadConfig(): ServerConfig {
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret || jwtSecret.length < 16) {
    throw new Error('JWT_SECRET env var is required (min 16 characters)');
  }

  const rawNodeEnv = process.env.NODE_ENV ?? 'development';
  if (!NODE_ENVS.includes(rawNodeEnv as NodeEnv)) {
    throw new Error(
      `NODE_ENV must be one of ${NODE_ENVS.join(', ')} — got ${JSON.stringify(rawNodeEnv)}. ` +
        'An unrecognized value would otherwise fall through to production-unsafe defaults (e.g. permissive CORS).',
    );
  }
  const nodeEnv = rawNodeEnv as NodeEnv;

  if (nodeEnv === 'production' && jwtSecret === DEV_DEFAULT_JWT_SECRET) {
    throw new Error(
      'JWT_SECRET is still set to the shipped development default — set a unique secret before running in production',
    );
  }

  const dbUser = process.env.DB_USER;
  const dbPassword = process.env.DB_PASSWORD;
  const dbName = process.env.DB_NAME;
  if (!dbUser || !dbPassword || !dbName) {
    throw new Error('DB_USER, DB_PASSWORD and DB_NAME env vars are required');
  }

  const backupDir = resolve(process.env.BACKUP_DIR ?? './data/backups');
  mkdirSync(backupDir, { recursive: true });
  const purchaseInvoiceDir = resolve(
    process.env.PURCHASE_INVOICE_DIR ?? './data/purchase-invoices',
  );
  mkdirSync(purchaseInvoiceDir, { recursive: true });
  const shopLogoDir = resolve(process.env.SHOP_LOGO_DIR ?? './data/shop-logos');
  mkdirSync(shopLogoDir, { recursive: true });

  return {
    port: parseInt(process.env.PORT ?? '3000', 10),
    host: process.env.HOST ?? '0.0.0.0',
    db: {
      host: process.env.DB_HOST ?? '127.0.0.1',
      port: parseInt(process.env.DB_PORT ?? '3306', 10),
      user: dbUser,
      password: dbPassword,
      database: dbName,
    },
    backupDir,
    purchaseInvoiceDir,
    shopLogoDir,
    logLevel: process.env.LOG_LEVEL ?? 'info',
    nodeEnv,
    jwtSecret,
    frontendOrigin: process.env.FRONTEND_ORIGIN ?? null,
  };
}

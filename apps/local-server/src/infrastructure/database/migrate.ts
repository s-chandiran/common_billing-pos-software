import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import type { MysqlConnectionConfig } from './connection.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = [
  join(__dirname, 'migrations'),
  join(__dirname, '../../../src/infrastructure/database/migrations'),
].find((dir) => existsSync(dir)) ?? join(__dirname, 'migrations');

async function ensureMigrationsTable(connection: mysql.Connection): Promise<void> {
  await connection.query(`
    CREATE TABLE IF NOT EXISTS _schema_migrations (
      id INT PRIMARY KEY AUTO_INCREMENT,
      name VARCHAR(255) NOT NULL,
      applied_at VARCHAR(32) NOT NULL,
      UNIQUE KEY uq_schema_migrations_name (name)
    ) ENGINE=InnoDB;
  `);
}

async function getAppliedMigrations(connection: mysql.Connection): Promise<Set<string>> {
  const [rows] = await connection.query('SELECT name FROM _schema_migrations');
  return new Set((rows as Array<{ name: string }>).map((r) => r.name));
}

export async function runMigrations(config: MysqlConnectionConfig): Promise<string[]> {
  // multipleStatements is scoped to this dedicated migration connection only —
  // never enabled on the app's general query pool (avoids widening SQL-injection surface).
  const connection = await mysql.createConnection({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    multipleStatements: true,
  });

  const applied: string[] = [];

  try {
    await ensureMigrationsTable(connection);
    const alreadyApplied = await getAppliedMigrations(connection);

    let files: string[];
    try {
      files = readdirSync(MIGRATIONS_DIR)
        .filter((f) => f.endsWith('.sql'))
        .sort();
    } catch {
      return applied;
    }

    for (const file of files) {
      if (alreadyApplied.has(file)) continue;

      const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
      await connection.query(sql);
      await connection.query('INSERT INTO _schema_migrations (name, applied_at) VALUES (?, ?)', [
        file,
        new Date().toISOString(),
      ]);
      applied.push(file);
    }
  } finally {
    await connection.end();
  }

  return applied;
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('migrate.ts')) {
  const config: MysqlConnectionConfig = {
    host: process.env.DB_HOST ?? '127.0.0.1',
    port: parseInt(process.env.DB_PORT ?? '3306', 10),
    user: process.env.DB_USER ?? 'root',
    password: process.env.DB_PASSWORD ?? '',
    database: process.env.DB_NAME ?? 'pos',
  };
  const applied = await runMigrations(config);
  console.log(
    applied.length > 0
      ? `Applied migrations: ${applied.join(', ')}`
      : 'No pending migrations',
  );
}

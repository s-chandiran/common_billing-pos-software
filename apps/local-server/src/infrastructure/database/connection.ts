import mysql from 'mysql2/promise';

/** Thin async facade mirroring node:sqlite's prepare().get/.all/.run() shape,
 *  so repository call sites only need `this.sqlite.prepare(sql).get(a, b)` renamed
 *  to `await this.db.get(sql, a, b)` rather than a full rewrite. */
export interface DbClient {
  get<T = unknown>(sql: string, ...params: unknown[]): Promise<T | undefined>;
  all<T = unknown>(sql: string, ...params: unknown[]): Promise<T[]>;
  run(sql: string, ...params: unknown[]): Promise<{ insertId: number; changes: number }>;
  exec(sql: string): Promise<void>;
}

type Queryable = Pick<mysql.Pool, 'query'>;

function createDbClient(queryable: Queryable): DbClient {
  return {
    async get<T>(sql: string, ...params: unknown[]) {
      const [rows] = await queryable.query(sql, params);
      return (rows as T[])[0];
    },
    async all<T>(sql: string, ...params: unknown[]) {
      const [rows] = await queryable.query(sql, params);
      return rows as T[];
    },
    async run(sql: string, ...params: unknown[]) {
      const [result] = await queryable.query(sql, params);
      const header = result as mysql.ResultSetHeader;
      return { insertId: header.insertId, changes: header.affectedRows };
    },
    async exec(sql: string) {
      await queryable.query(sql);
    },
  };
}

export interface MysqlConnectionConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

export interface DatabaseConnection {
  db: DbClient;
  pool: mysql.Pool;
  close(): Promise<void>;
  healthCheck(): Promise<{ readable: boolean; writable: boolean }>;
}

export function createDatabaseConnection(config: MysqlConnectionConfig): DatabaseConnection {
  const pool = mysql.createPool({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    waitForConnections: true,
    connectionLimit: 10,
  });

  return {
    db: createDbClient(pool),
    pool,
    async close() {
      await pool.end();
    },
    async healthCheck() {
      try {
        await pool.query('SELECT 1');
        return { readable: true, writable: true };
      } catch {
        return { readable: false, writable: false };
      }
    },
  };
}

/** Runs fn inside a dedicated MySQL transaction (own connection, not the shared pool). */
export async function runInTransaction<T>(
  pool: mysql.Pool,
  fn: (db: DbClient) => Promise<T>,
): Promise<T> {
  const connection = await pool.getConnection();
  const txDb = createDbClient(connection);
  try {
    await connection.beginTransaction();
    const result = await fn(txDb);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * Serializes work on a key that may have NO row yet (so `FOR UPDATE` has nothing to lock):
 * takes MySQL's named lock `GET_LOCK(lockName)` on one dedicated connection, runs fn in a
 * transaction on that same connection, then always releases the lock before the connection
 * goes back to the pool (named locks are per connection, and pooled connections outlive the
 * request). Returns `{ acquired: false }` when the lock was not obtained within timeoutSeconds.
 * `lockName` must be at most 64 characters.
 */
export async function withNamedLock<T>(
  pool: mysql.Pool,
  lockName: string,
  timeoutSeconds: number,
  fn: (db: DbClient) => Promise<T>,
): Promise<{ acquired: true; result: T } | { acquired: false }> {
  const connection = await pool.getConnection();
  const db = createDbClient(connection);
  try {
    const got = await db.get<{ got: number | string | null }>('SELECT GET_LOCK(?, ?) AS got', lockName, timeoutSeconds);
    if (Number(got?.got) !== 1) return { acquired: false };
    try {
      await connection.beginTransaction();
      try {
        const result = await fn(db);
        await connection.commit();
        return { acquired: true, result };
      } catch (error) {
        await connection.rollback();
        throw error;
      }
    } finally {
      await db.get('SELECT RELEASE_LOCK(?) AS released', lockName);
    }
  } finally {
    connection.release();
  }
}

export function isDuplicateKeyError(err: unknown, keyNameContains?: string): boolean {
  const e = err as { code?: string; sqlMessage?: string } | undefined;
  if (e?.code !== 'ER_DUP_ENTRY') return false;
  if (!keyNameContains) return true;
  return (e.sqlMessage ?? '').includes(keyNameContains);
}

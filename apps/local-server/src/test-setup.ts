import { beforeAll, beforeEach } from 'vitest';
import { createConnection } from 'mysql2/promise';

/** Vitest setup file (see vitest.config.ts).
 *
 *  Production allows one active login per account (AuthService.login → 409
 *  ALREADY_LOGGED_IN while a session was used in the last 15 minutes). The DB-backed
 *  suites all sign in as the seeded `admin` and none of them log out, so without this the
 *  second login in a file — or the first one in the next file — is refused.
 *
 *  Clearing `sessions` before every test gives each test a clean slate. Access tokens
 *  already issued keep working: authenticate() only rejects a session whose row is
 *  *revoked*, and a missing row is not revoked. No-op when no database is configured, so
 *  the pure unit tests are unaffected. Must only ever point at a scratch database
 *  (`pos_test`), never `pos_hospital` — see the testing gotcha in .claude/CLAUDE.md. */
async function resetState(opts: { terminals: boolean }): Promise<void> {
  const { DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME } = process.env;
  if (!DB_USER || !DB_PASSWORD || !DB_NAME) return;

  const connection = await createConnection({
    host: DB_HOST ?? '127.0.0.1',
    port: Number(DB_PORT ?? 3306),
    user: DB_USER,
    password: DB_PASSWORD,
    database: DB_NAME,
  });
  try {
    await connection.query('DELETE FROM sessions');
    // A pharmacy is licensed for one POS terminal, and every suite registers one for the
    // shared `default` shop. Deactivate leftovers once per FILE (never per test: the suite
    // keeps the device key it registered in its own beforeAll).
    if (opts.terminals) {
      await connection.query("UPDATE terminals SET status = 'REVOKED', is_active = 0");
    }
  } catch (error) {
    // The table does not exist until the first buildApp() has run migrations.
    if ((error as { code?: string }).code !== 'ER_NO_SUCH_TABLE') throw error;
  } finally {
    await connection.end();
  }
}

// beforeAll too: several suites sign in from their own beforeAll, which runs before any beforeEach.
beforeAll(() => resetState({ terminals: true }));
beforeEach(() => resetState({ terminals: false }));

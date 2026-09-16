import { describe, expect, it, vi } from 'vitest';
import type mysql from 'mysql2/promise';
import { MySqlTransactionRunner } from './transaction-runner.js';

/** Records every query and lifecycle call so a test can prove which connection
 *  a repository actually talked to. */
function createFakeConnection() {
  const queries: string[] = [];
  return {
    queries,
    beginTransaction: vi.fn(async () => {}),
    commit: vi.fn(async () => {}),
    rollback: vi.fn(async () => {}),
    release: vi.fn(() => {}),
    query: vi.fn(async (sql: string) => {
      queries.push(sql);
      return [[], []];
    }),
  };
}

function createFakePool(connection: ReturnType<typeof createFakeConnection>) {
  const poolQueries: string[] = [];
  const pool = {
    poolQueries,
    getConnection: vi.fn(async () => connection),
    query: vi.fn(async (sql: string) => {
      poolQueries.push(sql);
      return [[], []];
    }),
  };
  return pool;
}

describe('MySqlTransactionRunner', () => {
  it('commits and returns the callback result', async () => {
    const connection = createFakeConnection();
    const pool = createFakePool(connection);
    const runner = new MySqlTransactionRunner(pool as unknown as mysql.Pool);

    const result = await runner.run(async () => 'done');

    expect(result).toBe('done');
    expect(connection.beginTransaction).toHaveBeenCalledOnce();
    expect(connection.commit).toHaveBeenCalledOnce();
    expect(connection.rollback).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledOnce();
  });

  it('rolls back and rethrows when the callback fails', async () => {
    const connection = createFakeConnection();
    const pool = createFakePool(connection);
    const runner = new MySqlTransactionRunner(pool as unknown as mysql.Pool);

    await expect(
      runner.run(async () => {
        throw new Error('provisioning blew up');
      }),
    ).rejects.toThrow('provisioning blew up');

    expect(connection.rollback).toHaveBeenCalledOnce();
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledOnce();
  });

  it('rolls back work already done in the same unit of work when a later step fails', async () => {
    const connection = createFakeConnection();
    const pool = createFakePool(connection);
    const runner = new MySqlTransactionRunner(pool as unknown as mysql.Pool);

    await expect(
      runner.run(async (uow) => {
        await uow.sessions.revoke('session-1', '2026-01-01T00:00:00.000Z');
        throw new Error('session insert failed');
      }),
    ).rejects.toThrow('session insert failed');

    // The earlier write went through the transaction, so the rollback undoes it.
    expect(connection.queries.some((q) => q.includes('UPDATE sessions'))).toBe(true);
    expect(connection.rollback).toHaveBeenCalledOnce();
    expect(connection.commit).not.toHaveBeenCalled();
  });

  // The load-bearing guarantee: if any repository were constructed from the
  // pool-backed client instead, its writes would commit independently and a
  // rollback would silently leave them behind.
  it('gives every repository the transaction-bound client, never the pool', async () => {
    const connection = createFakeConnection();
    const pool = createFakePool(connection);
    const runner = new MySqlTransactionRunner(pool as unknown as mysql.Pool);

    await runner.run(async (uow) => {
      await uow.users.findById('user-1');
      await uow.sessions.findByTokenHash('hash-1');
      await uow.passwordResets.findByTokenHashForUpdate('hash-2');
    });

    expect(connection.queries.some((q) => q.includes('FROM users'))).toBe(true);
    expect(connection.queries.some((q) => q.includes('FROM sessions'))).toBe(true);
    expect(connection.queries.some((q) => q.includes('FROM password_reset_tokens'))).toBe(true);
    expect(pool.poolQueries).toEqual([]);
  });
});

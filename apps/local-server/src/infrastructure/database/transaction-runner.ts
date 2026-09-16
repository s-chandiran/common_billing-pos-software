import type { AuthUnitOfWork, TransactionRunner } from '@retail-pos/domain-core';
import type mysql from 'mysql2/promise';
import { runInTransaction } from './connection.js';
import { SqliteSessionRepository, SqliteUserRepository } from './repositories/auth.repository.js';
import { SqlPasswordResetTokenRepository } from './repositories/password-reset.repository.js';

/** MySQL implementation of the domain's TransactionRunner.
 *
 *  Every repository in the unit of work is constructed from the SAME
 *  transaction-bound DbClient that runInTransaction() hands us — never from the
 *  pool-backed client the rest of the app uses. That is the whole point: work
 *  done through this unit of work commits or rolls back together. Handing any
 *  repository a pool-backed client would silently split one logical operation
 *  across two transactions (e.g. a pharmacy provisioned and committed, whose
 *  session insert then fails and rolls back alone). */
export class MySqlTransactionRunner implements TransactionRunner {
  constructor(private readonly pool: mysql.Pool) {}

  run<T>(fn: (uow: AuthUnitOfWork) => Promise<T>): Promise<T> {
    return runInTransaction(this.pool, (db) =>
      fn({
        users: new SqliteUserRepository(db),
        sessions: new SqliteSessionRepository(db),
        passwordResets: new SqlPasswordResetTokenRepository(db),
      }),
    );
  }
}

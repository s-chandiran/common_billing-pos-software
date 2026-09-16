import type {
  CreatePasswordResetTokenInput,
  PasswordResetTokenRecord,
  PasswordResetTokenRepository,
} from '@retail-pos/domain-core';
import type { DbClient } from '../connection.js';

interface PasswordResetTokenRow {
  id: string;
  user_id: string;
  token_hash: string;
  expires_at: string;
  used_at: string | null;
  created_at: string;
}

/** Only ever sees the SHA-256 hash of a reset token — the raw token exists in
 *  memory at issue time and in the recipient's hands, never in this table. */
export class SqlPasswordResetTokenRepository implements PasswordResetTokenRepository {
  constructor(private readonly db: DbClient) {}

  async create(token: CreatePasswordResetTokenInput): Promise<void> {
    await this.db.run(
      `INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      token.id,
      token.userId,
      token.tokenHash,
      token.expiresAt,
      token.createdAt,
    );
  }

  /** FOR UPDATE: the row stays locked until the caller's transaction ends, so
   *  two concurrent redemptions of the same token serialize and the second one
   *  sees used_at set. Meaningless outside a transaction — call it through
   *  TransactionRunner.run(). */
  async findByTokenHashForUpdate(tokenHash: string): Promise<PasswordResetTokenRecord | null> {
    const row = await this.db.get<PasswordResetTokenRow>(
      `SELECT id, user_id, token_hash, expires_at, used_at, created_at
       FROM password_reset_tokens WHERE token_hash = ? FOR UPDATE`,
      tokenHash,
    );
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      tokenHash: row.token_hash,
      expiresAt: row.expires_at,
      usedAt: row.used_at,
      createdAt: row.created_at,
    };
  }

  async markUsed(id: string, usedAt: string): Promise<void> {
    await this.db.run(
      'UPDATE password_reset_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL',
      usedAt,
      id,
    );
  }

  async invalidateUnusedForUser(userId: string, usedAt: string): Promise<void> {
    await this.db.run(
      'UPDATE password_reset_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL',
      usedAt,
      userId,
    );
  }
}

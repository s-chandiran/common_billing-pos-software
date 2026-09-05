import { DomainError } from '@retail-pos/domain-core';
import type { DbClient } from '../connection.js';
import type { AuthUser, SessionRecord, SessionRepository, UserRepository } from '@retail-pos/domain-core';

export class SqliteUserRepository implements UserRepository {
  constructor(private readonly db: DbClient) {}

  async findByUsernameInTenant(tenantId: string, username: string): Promise<AuthUser | null> {
    const rows = await this.db.all<{
      id: string;
      shop_id: string;
      tenant_id: string;
      username: string;
      display_name: string;
      role_id: string;
      is_active: number;
      role_name: string;
    }>(
      `SELECT u.id, u.shop_id, s.tenant_id, u.username, u.display_name, u.role_id, u.is_active,
              r.name as role_name
       FROM users u
       JOIN shops s ON s.id = u.shop_id
       JOIN roles r ON r.id = u.role_id
       WHERE s.tenant_id = ? AND u.username = ?`,
      tenantId,
      username,
    );

    if (rows.length === 0) return null;
    if (rows.length > 1) {
      // Phase-1 constraint: a username must not be reused across shops
      // within one tenant (no shop-picker at login yet). This signals a
      // data-integrity problem, not a bad login attempt.
      throw new DomainError(
        'AMBIGUOUS_USER_SHOP',
        'Multiple users found for this username within the pharmacy. Contact support.',
      );
    }

    return this.toAuthUser(rows[0]!);
  }

  async findById(id: string): Promise<AuthUser | null> {
    const row = await this.db.get<{
      id: string;
      shop_id: string;
      tenant_id: string;
      username: string;
      display_name: string;
      role_id: string;
      is_active: number;
      role_name: string;
    }>(
      `SELECT u.id, u.shop_id, s.tenant_id, u.username, u.display_name, u.role_id, u.is_active,
              r.name as role_name
       FROM users u
       JOIN shops s ON s.id = u.shop_id
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ?`,
      id,
    );

    if (!row) return null;
    return this.toAuthUser(row);
  }

  async getPasswordHash(userId: string): Promise<string | null> {
    const row = await this.db.get<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = ?',
      userId,
    );
    return row?.password_hash ?? null;
  }

  private async toAuthUser(row: {
    id: string;
    shop_id: string;
    tenant_id: string;
    username: string;
    display_name: string;
    role_id: string;
    is_active: number;
    role_name: string;
  }): Promise<AuthUser> {
    const permissions = await this.db.all<{ code: string }>(
      `SELECT p.code FROM permissions p
       JOIN role_permissions rp ON rp.permission_id = p.id
       WHERE rp.role_id = ?`,
      row.role_id,
    );

    const codes = permissions.map((p) => p.code);
    const isSuperAdmin = row.role_name === 'SUPER_ADMIN';

    return {
      id: row.id,
      tenantId: row.tenant_id,
      shopId: row.shop_id,
      username: row.username,
      displayName: row.display_name,
      roleId: row.role_id,
      roleName: row.role_name,
      permissions: isSuperAdmin ? ['*'] : codes,
      isActive: row.is_active === 1,
    };
  }
}

export class SqliteSessionRepository implements SessionRepository {
  constructor(private readonly db: DbClient) {}

  async create(session: {
    id: string;
    userId: string;
    terminalId: string | null;
    tokenHash: string;
    expiresAt: string;
    createdAt: string;
  }): Promise<void> {
    await this.db.run(
      `INSERT INTO sessions (id, user_id, terminal_id, token_hash, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      session.id,
      session.userId,
      session.terminalId,
      session.tokenHash,
      session.expiresAt,
      session.createdAt,
    );
  }

  async findByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
    const row = await this.db.get<{
      id: string;
      user_id: string;
      terminal_id: string | null;
      token_hash: string;
      expires_at: string;
      revoked_at: string | null;
      created_at: string;
      last_used_at: string | null;
    }>(
      `SELECT id, user_id, terminal_id, token_hash, expires_at, revoked_at, created_at, last_used_at
       FROM sessions WHERE token_hash = ?`,
      tokenHash,
    );

    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      terminalId: row.terminal_id,
      tokenHash: row.token_hash,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
    };
  }

  async revoke(sessionId: string, revokedAt: string): Promise<void> {
    await this.db.run('UPDATE sessions SET revoked_at = ? WHERE id = ?', revokedAt, sessionId);
  }

  async touch(sessionId: string, lastUsedAt: string): Promise<void> {
    await this.db.run('UPDATE sessions SET last_used_at = ? WHERE id = ?', lastUsedAt, sessionId);
  }
}

export async function isSessionRevoked(db: DbClient, sessionId: string): Promise<boolean> {
  const row = await db.get<{ revoked_at: string | null }>(
    'SELECT revoked_at FROM sessions WHERE id = ?',
    sessionId,
  );
  return Boolean(row?.revoked_at);
}

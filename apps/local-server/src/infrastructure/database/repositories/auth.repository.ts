import { DomainError } from '@retail-pos/domain-core';
import type { Pool } from 'mysql2/promise';
import { runInTransaction, type DbClient } from '../connection.js';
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

  async findByEmailGlobal(email: string): Promise<AuthUser | null> {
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
       WHERE u.email = ? AND u.is_active = 1`,
      email,
    );

    if (!row) return null;
    return this.toAuthUser(row);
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
  /** `pool` enables createExclusive(); without it (tests, transaction-runner) the service
   *  falls back to the non-atomic check. */
  constructor(
    private readonly db: DbClient,
    private readonly pool?: Pool,
  ) {}

  async createExclusive(
    session: {
      id: string;
      userId: string;
      terminalId: string | null;
      tokenHash: string;
      expiresAt: string;
      createdAt: string;
    },
    policy: { windowMs: number; now: string },
  ): Promise<{ created: boolean; retryAfterSeconds?: number }> {
    if (!this.pool) {
      throw new Error('createExclusive requires a connection pool');
    }
    const nowMs = Date.parse(policy.now);
    const staleIds: string[] = [];
    let retryAfterSeconds: number | undefined;
    const created = await runInTransaction(this.pool, async (tx) => {
      // Every exclusive login for this user queues here, so the read below cannot be stale.
      await tx.get('SELECT id FROM users WHERE id = ? FOR UPDATE', session.userId);
      const active = await tx.all<{ id: string; created_at: string; last_used_at: string | null }>(
        `SELECT id, created_at, last_used_at FROM sessions
         WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?`,
        session.userId,
        policy.now,
      );
      const elapsedMs = active.map((s) => nowMs - Date.parse(s.last_used_at ?? s.created_at));
      const inUseElapsedMs = elapsedMs.filter((elapsed) => elapsed < policy.windowMs);
      if (inUseElapsedMs.length > 0) {
        // The block clears only once EVERY active session has aged past the window, so the
        // limiting factor is the most-recently-active one (smallest elapsed time) — not
        // whichever session happens to expire soonest.
        const minElapsedMs = Math.min(...inUseElapsedMs);
        retryAfterSeconds = Math.max(1, Math.ceil((policy.windowMs - minElapsedMs) / 1000));
        return false;
      }
      for (const stale of active) {
        await tx.run('UPDATE sessions SET revoked_at = ? WHERE id = ?', policy.now, stale.id);
        staleIds.push(stale.id);
      }
      await tx.run(
        `INSERT INTO sessions (id, user_id, terminal_id, token_hash, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        session.id,
        session.userId,
        session.terminalId,
        session.tokenHash,
        session.expiresAt,
        session.createdAt,
      );
      return true;
    });
    for (const id of staleIds) forgetSessionTouch(id);
    return retryAfterSeconds != null ? { created, retryAfterSeconds } : { created };
  }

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

  async findActiveByUserId(userId: string, now: string): Promise<SessionRecord[]> {
    const rows = await this.db.all<{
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
       FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?`,
      userId,
      now,
    );
    return rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      terminalId: row.terminal_id,
      tokenHash: row.token_hash,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
    }));
  }

  async revoke(sessionId: string, revokedAt: string): Promise<void> {
    await this.db.run('UPDATE sessions SET revoked_at = ? WHERE id = ?', revokedAt, sessionId);
    forgetSessionTouch(sessionId);
  }

  async touch(sessionId: string, lastUsedAt: string): Promise<void> {
    await this.db.run('UPDATE sessions SET last_used_at = ? WHERE id = ?', lastUsedAt, sessionId);
  }
}

/** At most one `last_used_at` write per session per minute, per process. */
const SESSION_TOUCH_INTERVAL_MS = 60_000;
const lastTouchBySession = new Map<string, number>();
const TOUCH_MAP_PRUNE_AT = 1000;

/** Drops a revoked/ended session from the throttle map. */
export function forgetSessionTouch(sessionId: string): void {
  lastTouchBySession.delete(sessionId);
}

function pruneTouchMap(nowMs: number): void {
  if (lastTouchBySession.size < TOUCH_MAP_PRUNE_AT) return;
  for (const [id, at] of lastTouchBySession) {
    if (nowMs - at >= SESSION_TOUCH_INTERVAL_MS) lastTouchBySession.delete(id);
  }
}

/** The authenticate middleware's session check, shared by every route module.
 *  It also records activity: `login()` decides whether an account is "in use on
 *  another device" from `last_used_at`, and refresh() alone only touches it every
 *  ~15 minutes. The write is throttled so a busy till does not turn every API call
 *  into a second query. */
export async function isSessionRevoked(db: DbClient, sessionId: string): Promise<boolean> {
  const row = await db.get<{ revoked_at: string | null }>(
    'SELECT revoked_at FROM sessions WHERE id = ?',
    sessionId,
  );
  if (row?.revoked_at) return true;

  if (row) {
    const nowMs = Date.now();
    const last = lastTouchBySession.get(sessionId) ?? 0;
    if (nowMs - last >= SESSION_TOUCH_INTERVAL_MS) {
      await db.run(
        'UPDATE sessions SET last_used_at = ? WHERE id = ? AND revoked_at IS NULL',
        new Date(nowMs).toISOString(),
        sessionId,
      );
      // Only after the write landed: a failed UPDATE is retried on the next request.
      lastTouchBySession.set(sessionId, nowMs);
      pruneTouchMap(nowMs);
    }
  }
  return false;
}

import { randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Pool } from 'mysql2/promise';
import { hashPassword } from '../infrastructure/auth/password.js';
import {
  isDuplicateKeyError,
  runInTransaction,
  withNamedLock,
  type DbClient,
} from '../infrastructure/database/connection.js';
import type { SignupChannel, SignupNotifier } from '../infrastructure/notifications/signup-notifier.js';
import { AppError } from '../shared/errors/app-error.js';
import {
  CODE_TTL_MS,
  MAX_WRONG_ATTEMPTS,
  RESEND_COOLDOWN_MS,
  hashCode,
  normalizeTarget,
} from './signup-verification.service.js';

const INVALID_CODE_MESSAGE = 'That code is invalid or has expired. Request a new one.';
const UNAVAILABLE_MESSAGE = 'Reset is not available for that email or phone.';

interface ActiveUser {
  id: string;
  username: string;
}

/** 'EMAIL' when the account has an email on file (self-signup owners, who log in with
 *  email + password) — 'LEGACY' otherwise (Pharmacy Code + Username accounts). Derived
 *  from the authoritative `users.email IS NOT NULL` fact, never guessed from the
 *  username string (a legacy username could itself contain '@'). */
export type LoginMode = 'EMAIL' | 'LEGACY';

interface ResetTokenRow {
  id: string;
  token_hash: string;
  attempts: number;
  expires_at: string;
  used_at: string | null;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** An email contains @. Anything else is checked as a phone. A value that cannot be
 *  normalised is a 400 from normalizeTarget — that depends only on what was typed. */
export function contactChannel(raw: string): SignupChannel {
  return raw.includes('@') ? 'email' : 'phone';
}

function tooMany(): AppError {
  return new AppError(
    'TOO_MANY_ATTEMPTS',
    'Too many codes requested for this address. Please wait before trying again.',
    429,
  );
}

function unavailable(): AppError {
  return AppError.notFound(UNAVAILABLE_MESSAGE);
}

function invalidCode(): AppError {
  return new AppError('INVALID_CODE', INVALID_CODE_MESSAGE, 400);
}

/** Exactly one active user, or null. Zero rows and two-or-more rows (a shared phone)
 *  are the same outcome: no reset is offered, and the username is not returned. */
async function findSingleActiveUser(
  db: DbClient,
  channel: SignupChannel,
  target: string,
): Promise<ActiveUser | null> {
  const column = channel === 'email' ? 'email' : 'phone';
  const rows = await db.all<ActiveUser>(
    `SELECT id, username FROM users WHERE ${column} = ? AND is_active = 1 LIMIT 2`,
    target,
  );
  return rows.length === 1 ? rows[0]! : null;
}

function hashesMatch(rowId: string, code: string, storedHash: string): boolean {
  // token_hash is UNIQUE for the life of the row. A 6-digit code alone would collide
  // with an older row, so the hash covers this row's id as well. The code itself is
  // never stored.
  const submitted = Buffer.from(hashCode(`${rowId}:${code}`), 'hex');
  const stored = Buffer.from(storedHash, 'hex');
  return submitted.length === stored.length && timingSafeEqual(submitted, stored);
}

/** `{ found: true }` only when exactly one active user has this email or phone.
 *  The username is intentionally absent. */
export async function lookupForgotContact(db: DbClient, contact: string): Promise<{ found: boolean }> {
  const channel = contactChannel(contact);
  const target = normalizeTarget(channel, contact);
  const user = await findSingleActiveUser(db, channel, target);
  return { found: user !== null };
}

/**
 * Issues a 6-digit code for the single active user behind this contact and hands it to
 * the same notifier signup uses. Refuses when the contact does not resolve to exactly
 * one active user — nothing is sent. A newer code invalidates older unused codes.
 */
export async function sendForgotCode(
  pool: Pool,
  notifier: SignupNotifier,
  input: { contact: string },
): Promise<void> {
  const channel = contactChannel(input.contact);
  const target = normalizeTarget(channel, input.contact);
  const code = await issueCode(pool, channel, target);
  // Delivery after the lock is released: SMTP / Graph must not hold a pooled connection.
  // The notifier never throws; a closed gate logs the code in development, same as signup.
  await notifier.sendCode(channel, target, code);
}

async function issueCode(pool: Pool, channel: SignupChannel, target: string): Promise<string> {
  const locked = await withNamedLock(pool, hashCode(`forgot-code:${channel}:${target}`), 5, async (db) => {
    const user = await findSingleActiveUser(db, channel, target);
    if (!user) throw unavailable();

    const nowMs = Date.now();
    const newest = await db.get<{ created_at: string }>(
      `SELECT created_at FROM password_reset_tokens WHERE user_id = ? ORDER BY created_at DESC LIMIT 1`,
      user.id,
    );
    if (newest && Date.parse(newest.created_at) > nowMs - RESEND_COOLDOWN_MS) throw tooMany();

    const nowIso = iso(nowMs);
    await db.run(
      'UPDATE password_reset_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL',
      nowIso,
      user.id,
    );

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const rowId = randomUUID();
      const nextCode = String(randomInt(0, 1_000_000)).padStart(6, '0');
      try {
        await db.run(
          `INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at, used_at, created_at, attempts)
           VALUES (?, ?, ?, ?, NULL, ?, 0)`,
          rowId,
          user.id,
          hashCode(`${rowId}:${nextCode}`),
          iso(nowMs + CODE_TTL_MS),
          nowIso,
        );
        return nextCode;
      } catch (error) {
        if (!isDuplicateKeyError(error)) throw error;
      }
    }
    throw tooMany();
  });
  if (!locked.acquired) throw tooMany();
  return locked.result;
}

/**
 * Checks the code, sets the password, marks the code used, and revokes every live
 * session for that user. Returns the username and the account's loginMode — no token,
 * no sign-in.
 */
export async function confirmForgotPassword(
  pool: Pool,
  db: DbClient,
  input: { contact: string; code: string; newPassword: string },
): Promise<{ username: string; loginMode: LoginMode }> {
  const channel = contactChannel(input.contact);
  const target = normalizeTarget(channel, input.contact);
  const user = await findSingleActiveUser(db, channel, target);
  if (!user) throw unavailable();

  const tokenId = await acceptCode(db, user.id, input.code);
  // Argon2 is CPU-bound and must not run while a transaction holds a connection.
  const passwordHash = await hashPassword(input.newPassword);

  return runInTransaction(pool, async (tx) => {
    const live = await tx.get<ActiveUser & { email: string | null }>(
      'SELECT id, username, email FROM users WHERE id = ? AND is_active = 1 FOR UPDATE',
      user.id,
    );
    if (!live) throw unavailable();

    const nowIso = iso(Date.now());
    const token = await tx.get<{ id: string; expires_at: string; used_at: string | null }>(
      'SELECT id, expires_at, used_at FROM password_reset_tokens WHERE id = ? FOR UPDATE',
      tokenId,
    );
    if (!token || token.used_at || token.expires_at <= nowIso) throw invalidCode();

    const marked = await tx.run(
      'UPDATE password_reset_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL',
      nowIso,
      tokenId,
    );
    if (marked.changes !== 1) throw invalidCode();

    await tx.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', passwordHash, nowIso, live.id);
    await tx.run(
      'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
      nowIso,
      live.id,
    );
    return { username: live.username, loginMode: live.email ? 'EMAIL' : 'LEGACY' };
  });
}

/** One attempt, committed on its own so a wrong guess is not rolled back. */
async function acceptCode(db: DbClient, userId: string, code: string): Promise<string> {
  const nowIso = iso(Date.now());
  const row = await db.get<ResetTokenRow>(
    `SELECT id, token_hash, attempts, expires_at, used_at FROM password_reset_tokens
     WHERE user_id = ? AND used_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
    userId,
  );
  if (!row || row.expires_at <= nowIso || row.attempts >= MAX_WRONG_ATTEMPTS) throw invalidCode();

  const claimed = await db.run(
    `UPDATE password_reset_tokens SET attempts = attempts + 1
     WHERE id = ? AND attempts < ? AND used_at IS NULL`,
    row.id,
    MAX_WRONG_ATTEMPTS,
  );
  if (claimed.changes !== 1) throw invalidCode();
  if (!hashesMatch(row.id, code, row.token_hash)) throw invalidCode();
  return row.id;
}

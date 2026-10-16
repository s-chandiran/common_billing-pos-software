import { createHash, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Pool } from 'mysql2/promise';
import { withNamedLock, type DbClient } from '../infrastructure/database/connection.js';
import { normalizePhone } from '../infrastructure/notifications/phone.js';
import {
  SIGNUP_CODE_TTL_MINUTES,
  type SignupChannel,
  type SignupNotifier,
} from '../infrastructure/notifications/signup-notifier.js';
import { AppError } from '../shared/errors/app-error.js';

export const CODE_TTL_MS = SIGNUP_CODE_TTL_MINUTES * 60 * 1000;
export const RESEND_COOLDOWN_MS = 60 * 1000;
export const MAX_SENDS_PER_HOUR = 5;
export const MAX_SENDS_PER_DAY = 10;
export const MAX_WRONG_ATTEMPTS = 5;
/** How long a verified contact stays usable while the owner fills in the Shop step. */
export const VERIFIED_VALID_MS = 30 * 60 * 1000;

export const SEND_CODE_MESSAGE = 'We sent a 6-digit code. It expires in 10 minutes.';

const INVALID_CODE_MESSAGE = 'That code is invalid or has expired. Request a new one.';

/** Whether the mobile number must be proven with a WhatsApp code (SIGNUP_VERIFY_PHONE). The
 *  default here is the strict one; the routes pass the configured value. */
export interface SignupVerifyOptions {
  verifyPhone: boolean;
}
const STRICT: SignupVerifyOptions = { verifyPhone: true };

interface VerificationRow {
  id: string;
  code_hash: string;
  attempts: number;
  expires_at: string;
  verified_at: string | null;
}

export function hashCode(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** Canonical form every row is keyed by: lower-cased email, E.164 phone. A value that cannot
 *  be normalized is a 400 — that depends only on what the caller typed, never on whether an
 *  account exists, so it leaks nothing. */
export function normalizeTarget(channel: SignupChannel, raw: string): string {
  if (channel === 'email') {
    const email = raw.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 255) {
      throw AppError.validation('Enter a valid email address.');
    }
    return email;
  }
  const phone = normalizePhone(raw);
  if (!phone) throw AppError.validation('Enter a valid 10-digit mobile number.');
  return phone;
}

async function isRegistered(db: DbClient, channel: SignupChannel, target: string): Promise<boolean> {
  const column = channel === 'email' ? 'email' : 'phone';
  const row = await db.get<{ id: string }>(`SELECT id FROM users WHERE ${column} = ? LIMIT 1`, target);
  return row !== undefined;
}

/** Whether the email and/or mobile number already belong to an account. Used when the Account step
 *  is submitted, before moving to the Shop step. Reveals that an address is registered — the same
 *  product decision as the Verify buttons; the route is IP rate-limited. The unique keys on
 *  users.email / users.phone remain the final authority at signup. */
export async function checkSignupAvailability(
  db: DbClient,
  input: { email: string; phone: string },
  options: SignupVerifyOptions = STRICT,
): Promise<{ emailTaken: boolean; phoneTaken: boolean }> {
  const email = normalizeTarget('email', input.email);
  const phone = normalizeTarget('phone', input.phone);
  return {
    emailTaken: await isRegistered(db, 'email', email),
    // An unverified number proves nothing about who holds it, so it must not block anyone:
    // otherwise claiming a stranger's number would lock them out of signing up.
    phoneTaken: options.verifyPhone ? await isRegistered(db, 'phone', phone) : false,
  };
}

function tooMany(): AppError {
  return new AppError(
    'TOO_MANY_ATTEMPTS',
    'Too many codes requested for this address. Please wait before trying again.',
    429,
  );
}

/**
 * Issues a code for one channel + target and hands it to the notifier.
 *
 * A target that already belongs to a user is refused up front with `409 CONFLICT` and no
 * code is sent — the owner is told to sign in or reset their password instead of waiting for
 * a code that could never create an account. This deliberately tells the caller that the
 * address is registered (product decision, same as the reference signup); the abuse controls
 * are the per-IP limit on the route plus the per-target cooldown and caps below.
 */
export async function sendSignupCode(
  pool: Pool,
  notifier: SignupNotifier,
  input: { channel: SignupChannel; target: string; ip: string },
  options: SignupVerifyOptions = STRICT,
): Promise<void> {
  if (input.channel === 'phone' && !options.verifyPhone) {
    throw AppError.validation('Mobile number verification is not enabled.');
  }
  const target = normalizeTarget(input.channel, input.target);
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const rowId = randomUUID();

  // Serialize every issuance for this exact channel + target — including the very first one,
  // when there is no row FOR UPDATE could lock. Without this, parallel requests all read an
  // empty history and each send a code (mail-bomb / paid WhatsApp burn, cap bypass).
  // SHA-256 hex keeps the lock name at 64 chars and the raw address out of the lock table.
  const locked = await withNamedLock(pool, hashCode(`signup-code:${input.channel}:${target}`), 5, async (db) => {
    if (await isRegistered(db, input.channel, target)) {
      throw AppError.conflict(
        input.channel === 'email'
          ? 'That email is already used by another account. Sign in instead, or use password reset.'
          : 'That mobile number is already used by another account. Sign in instead, or use password reset.',
      );
    }
    const nowMs = Date.now();

    const recent = await db.all<{ created_at: string; sent_at: string | null }>(
      `SELECT created_at, sent_at FROM signup_verifications
       WHERE channel = ? AND target = ? AND created_at > ?
       ORDER BY created_at DESC`,
      input.channel,
      target,
      iso(nowMs - 24 * 60 * 60 * 1000),
    );
    // Cooldown counts every issued row, delivered or not — it is also the in-flight guard for
    // a send that is still running after this lock was released.
    const newest = recent[0];
    if (newest && Date.parse(newest.created_at) > nowMs - RESEND_COOLDOWN_MS) throw tooMany();
    // Caps count only messages a provider accepted, so a closed gate or a failed delivery can
    // never drain the owner's hourly/daily quota.
    const delivered = recent.filter((r) => r.sent_at !== null);
    if (delivered.length >= MAX_SENDS_PER_DAY) throw tooMany();
    const lastHour = iso(nowMs - 60 * 60 * 1000);
    if (delivered.filter((r) => r.created_at > lastHour).length >= MAX_SENDS_PER_HOUR) throw tooMany();

    // A newer code supersedes every older one for this target — the old code stops working.
    // Same transaction as the insert, so a failed insert never leaves the target code-less.
    await db.run(
      `UPDATE signup_verifications SET consumed_at = ?
       WHERE channel = ? AND target = ? AND consumed_at IS NULL`,
      iso(nowMs),
      input.channel,
      target,
    );
    await db.run(
      `INSERT INTO signup_verifications
         (id, channel, target, code_hash, attempts, suppressed, expires_at, ip, created_at)
       VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?)`,
      rowId,
      input.channel,
      target,
      hashCode(code),
      iso(nowMs + CODE_TTL_MS),
      input.ip.slice(0, 64),
      iso(nowMs),
    );
  });
  if (!locked.acquired) throw tooMany();

  // Delivery runs after the lock and transaction are released: SMTP / Graph calls can take
  // seconds and must not hold a pooled connection or block other targets.
  const accepted = await notifier.sendCode(input.channel, target, code);
  if (accepted) {
    await pool.query('UPDATE signup_verifications SET sent_at = ? WHERE id = ?', [iso(Date.now()), rowId]);
  }
}

/** Checks a submitted code against the newest live row for exactly this target. Every
 *  check costs one attempt, taken with a single atomic UPDATE so parallel guesses cannot
 *  exceed MAX_WRONG_ATTEMPTS. */
export async function verifySignupCode(
  db: DbClient,
  input: { channel: SignupChannel; target: string; code: string },
): Promise<void> {
  const target = normalizeTarget(input.channel, input.target);
  const nowIso = iso(Date.now());

  const row = await db.get<VerificationRow>(
    `SELECT id, code_hash, attempts, expires_at, verified_at FROM signup_verifications
     WHERE channel = ? AND target = ? AND consumed_at IS NULL AND suppressed = 0
     ORDER BY created_at DESC LIMIT 1`,
    input.channel,
    target,
  );
  if (!row || row.expires_at <= nowIso || row.attempts >= MAX_WRONG_ATTEMPTS) {
    throw new AppError('INVALID_CODE', INVALID_CODE_MESSAGE, 400);
  }

  const claimed = await db.run(
    `UPDATE signup_verifications SET attempts = attempts + 1
     WHERE id = ? AND attempts < ? AND consumed_at IS NULL`,
    row.id,
    MAX_WRONG_ATTEMPTS,
  );
  if (claimed.changes !== 1) throw new AppError('INVALID_CODE', INVALID_CODE_MESSAGE, 400);

  const submitted = Buffer.from(hashCode(input.code), 'hex');
  const stored = Buffer.from(row.code_hash, 'hex');
  if (submitted.length !== stored.length || !timingSafeEqual(submitted, stored)) {
    throw new AppError('INVALID_CODE', INVALID_CODE_MESSAGE, 400);
  }

  await db.run(
    'UPDATE signup_verifications SET verified_at = ? WHERE id = ? AND verified_at IS NULL',
    nowIso,
    row.id,
  );
}

/**
 * Called inside the signup transaction. For each channel the newest row for the submitted
 * target must be verified recently and unconsumed; both are then consumed. Rows are locked
 * FOR UPDATE, so two concurrent signups cannot spend the same verification. If anything later
 * in the transaction fails, the consumption rolls back with it.
 */
export async function consumeVerifiedContacts(
  tx: DbClient,
  contacts: { email: string; phone: string },
  options: SignupVerifyOptions = STRICT,
): Promise<{ email: string; phone: string }> {
  const email = normalizeTarget('email', contacts.email);
  // Still normalised (and so still validated) when it is not verified: it is stored as E.164.
  const phone = normalizeTarget('phone', contacts.phone);
  const nowMs = Date.now();
  const notBefore = iso(nowMs - VERIFIED_VALID_MS);

  const toConsume: ReadonlyArray<readonly [SignupChannel, string]> = options.verifyPhone
    ? [
        ['email', email],
        ['phone', phone],
      ]
    : [['email', email]];

  for (const [channel, target] of toConsume) {
    const row = await tx.get<{ id: string; verified_at: string | null }>(
      `SELECT id, verified_at FROM signup_verifications
       WHERE channel = ? AND target = ? AND consumed_at IS NULL AND suppressed = 0
       ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      channel,
      target,
    );
    if (!row || !row.verified_at || row.verified_at < notBefore) {
      throw new AppError(
        'VERIFICATION_REQUIRED',
        options.verifyPhone
          ? 'Verify your email and mobile number before creating your account.'
          : 'Verify your email before creating your account.',
        400,
      );
    }
    await tx.run('UPDATE signup_verifications SET consumed_at = ? WHERE id = ?', iso(nowMs), row.id);
  }
  return { email, phone };
}

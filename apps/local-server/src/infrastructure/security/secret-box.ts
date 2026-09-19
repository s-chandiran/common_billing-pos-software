import crypto from 'node:crypto';
import { AppError } from '../../shared/errors/app-error.js';

/**
 * AES-256-GCM for integration secrets stored in `app_settings.value_encrypted`.
 *
 * Ciphertext layout:  keyId(1) || iv(12) || authTag(16) || ciphertext
 *
 * The AAD binds every ciphertext to the row it belongs to (`shopId:group:key`), so a
 * value copied into a different shop's row at the database level fails to decrypt
 * rather than silently succeeding under the wrong pharmacy's identity. That is one of
 * the three mechanisms enforcing the tenant invariant (the others being `shop_id` on
 * every query and `requireShopId()` as the only source of the caller's shop).
 *
 * Ported from D:\projects\Hotel (server/utils/secretBox.js).
 */

const ALGO = 'aes-256-gcm';
const IV_LEN = 12;
const TAG_LEN = 16;

/**
 * The keyId byte exists SOLELY to make key rotation possible later. Rotation procedure,
 * for whoever implements it:
 *
 *   1. Generate the new key, give it the next id, add it to KEYS.
 *   2. Keep the old id in KEYS so existing ciphertext still decrypts.
 *   3. Point CURRENT_KEY_ID at the new id -- all new writes use it.
 *   4. Optionally run a re-encryption migration, then retire the old id.
 *
 * Changing SETTINGS_ENCRYPTION_KEY *without* adding a new id makes every stored token
 * permanently undecryptable. See docs/ARCHITECTURE.md § Secret storage.
 */
const CURRENT_KEY_ID = 1;
const KEYS: Record<number, () => Buffer | null> = {
  1: () => parseKey(process.env.SETTINGS_ENCRYPTION_KEY),
};

/** Strict: exactly 64 hex characters decoding to exactly 32 bytes, or null. */
export function parseKey(hex: string | undefined): Buffer | null {
  if (!hex) return null;
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) return null;
  const buf = Buffer.from(hex, 'hex');
  return buf.length === 32 ? buf : null;
}

/**
 * Called from loadConfig(). Two distinct outcomes on purpose:
 *   - absent      -> the integration channel degrades to "not configured", nothing sends
 *   - malformed   -> hard startup failure
 *
 * A malformed key is an operator typo. Silently accepting it would let the server run
 * while every secret write returns 503 and every stored secret is unreadable.
 */
export function assertEncryptionKeyValid(): void {
  const raw = process.env.SETTINGS_ENCRYPTION_KEY;
  if (raw === undefined || raw === '') return;
  if (parseKey(raw) === null) {
    throw new Error(
      'SETTINGS_ENCRYPTION_KEY is set but malformed — expected exactly 64 hex characters (32 bytes). ' +
        'Generate one with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"',
    );
  }
}

export function isConfigured(): boolean {
  return KEYS[CURRENT_KEY_ID]?.() != null;
}

export function aadFor(shopId: string, group: string, fullKey: string): Buffer {
  return Buffer.from(`${shopId}:${group}:${fullKey}`, 'utf8');
}

export function encrypt(plaintext: string, aad: Buffer): Buffer {
  const key = KEYS[CURRENT_KEY_ID]?.() ?? null;
  if (!key) {
    throw new AppError(
      'ENCRYPTION_NOT_CONFIGURED',
      'Secret storage is not configured on this server. Set SETTINGS_ENCRYPTION_KEY.',
      503,
    );
  }
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.from([CURRENT_KEY_ID]), iv, cipher.getAuthTag(), ciphertext]);
}

/**
 * Never throws. A wrong key, a tampered AAD (the cross-shop case), a corrupt row or a
 * missing key all return null, so the caller degrades to "not configured" instead of
 * 500-ing a request or, far worse, sending with another pharmacy's credentials.
 */
export function decrypt(buffer: Buffer | null | undefined, aad: Buffer): string | null {
  try {
    if (!buffer || buffer.length < 1 + IV_LEN + TAG_LEN) return null;
    const keyId = buffer[0]!;
    const key = KEYS[keyId]?.() ?? null;
    if (!key) return null;
    const iv = buffer.subarray(1, 1 + IV_LEN);
    const tag = buffer.subarray(1 + IV_LEN, 1 + IV_LEN + TAG_LEN);
    const ciphertext = buffer.subarray(1 + IV_LEN + TAG_LEN);
    const decipher = crypto.createDecipheriv(ALGO, key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** Last 4 characters, for UI display only — never the value. Withheld when the secret
 *  is short enough that 4 characters would meaningfully narrow it down. */
export function hintFor(plaintext: string): string | null {
  const s = String(plaintext ?? '');
  return s.length < 12 ? null : `••••${s.slice(-4)}`;
}

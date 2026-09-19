/**
 * E.164 normalization for notification recipients.
 *
 * Hand-rolled rather than libphonenumber-js: that library is not a dependency of any
 * workspace here, and adding one forces a root `package-lock.json` regeneration (see
 * the `npm ci` gotcha in .claude/CLAUDE.md). The scope below — India-first, E.164 out —
 * is small enough to specify exactly and test exhaustively.
 *
 * The country code is a CONSTANT, not a shop setting. Making it configurable would pull
 * resolved integration configuration into createSaleAtomic(), and nothing inside the
 * sale transaction may read or decrypt `app_settings`. When a non-India pharmacy is
 * real, resolve the code in the route (before runInTransaction) and pass it in — never
 * inside the transaction.
 */

const DEFAULT_COUNTRY_CODE = '+91';
const DEFAULT_COUNTRY_DIGITS = DEFAULT_COUNTRY_CODE.slice(1);
const NATIONAL_LENGTH = 10;

/** Only these characters may appear in an input. Anything else — letters in
 *  particular — makes the whole value invalid rather than being stripped, so
 *  "abc9876543210" is rejected instead of silently becoming a valid number. */
const ALLOWED_INPUT = /^[0-9+\s()-]+$/;
const E164 = /^\+[1-9]\d{7,14}$/;

/**
 * Returns a `+<digits>` string, or null when the input cannot be trusted as a phone
 * number. A null means no notification row is enqueued at all — a walk-in with no
 * phone silently gets no message, which is the correct behaviour.
 */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const trimmed = String(raw).trim();
  if (trimmed === '' || !ALLOWED_INPUT.test(trimmed)) return null;

  // Strip formatting. A '+' is only meaningful in the leading position.
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/[^0-9]/g, '');
  if (digits === '') return null;

  let candidate: string;
  if (hasPlus) {
    candidate = `+${digits}`;
  } else if (digits.startsWith('00')) {
    candidate = `+${digits.slice(2)}`;
  } else if (digits.length === NATIONAL_LENGTH) {
    candidate = `${DEFAULT_COUNTRY_CODE}${digits}`;
  } else if (
    digits.length === DEFAULT_COUNTRY_DIGITS.length + NATIONAL_LENGTH &&
    digits.startsWith(DEFAULT_COUNTRY_DIGITS)
  ) {
    candidate = `+${digits}`;
  } else {
    return null;
  }

  return E164.test(candidate) ? candidate : null;
}

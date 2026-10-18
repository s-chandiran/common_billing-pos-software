import { randomInt } from 'node:crypto';
import type { Pool } from 'mysql2/promise';
import { hashPassword } from '../infrastructure/auth/password.js';
import { isDuplicateKeyError, runInTransaction } from '../infrastructure/database/connection.js';
import { AppError } from '../shared/errors/app-error.js';
import { consumeVerifiedContacts, type SignupVerifyOptions } from './signup-verification.service.js';
import { provisionTenant, type ProvisionedTenant } from './tenant-provisioning.service.js';

/** No O/0/I/1/L — a Pharmacy Code is read off a screen or a WhatsApp message and typed back. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_PREFIX = 'PH';
const CODE_RANDOM_LENGTH = 6;
export const MAX_CODE_ATTEMPTS = 5;

export function generatePharmacyCode(): string {
  let suffix = '';
  for (let i = 0; i < CODE_RANDOM_LENGTH; i += 1) {
    suffix += CODE_ALPHABET[randomInt(0, CODE_ALPHABET.length)];
  }
  return `${CODE_PREFIX}${suffix}`;
}

export interface SignupInput {
  displayName: string;
  adminPassword: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
}

/** A 409 like any other conflict, but its own class: the catch in signupPharmacy() retries a
 *  plain CONFLICT as a Pharmacy Code collision, which must not happen for a taken phone. */
class ContactTakenError extends AppError {
  constructor() {
    super('CONFLICT', CONTACT_TAKEN_MESSAGE, 409);
  }
}

const CONTACT_TAKEN_MESSAGE =
  'An account with these details already exists. Sign in instead, or use password reset.';

/**
 * Creates the pharmacy for a verified signup, in ONE transaction:
 * consume both verifications → generate Pharmacy Code → tenant, shop, SUPER_ADMIN, trial licence.
 * Any failure rolls the lot back, including the consumption, so a failed signup does not burn
 * the codes the owner just verified.
 *
 * The Pharmacy Code is system-generated; `tenants.tenant_code` UNIQUE is the final authority on
 * collisions (no SELECT-then-INSERT race). A collision regenerates, at most MAX_CODE_ATTEMPTS
 * times, then fails with a 500 — never an unbounded loop.
 *
 * Password hashing runs before the transaction: argon2 is CPU-bound and must not hold a
 * database transaction open.
 */
export async function signupPharmacy(
  pool: Pool,
  input: SignupInput,
  options: SignupVerifyOptions = { verifyPhone: true },
): Promise<ProvisionedTenant> {
  const passwordHash = await hashPassword(input.adminPassword);

  for (let attempt = 1; attempt <= MAX_CODE_ATTEMPTS; attempt += 1) {
    const tenantCode = generatePharmacyCode();
    try {
      return await runInTransaction(pool, async (tx) => {
        const contacts = await consumeVerifiedContacts(
          tx,
          { email: input.contactEmail, phone: input.contactPhone },
          options,
        );
        // users.phone is no longer a unique key (migration 047), so a verified number is kept
        // exclusive here instead. The verification row was just consumed FOR UPDATE, so two
        // signups cannot both spend the same verified number. Not enforced when the number is
        // unverified: it proves nothing about who holds it.
        if (options.verifyPhone) {
          const taken = await tx.get<{ id: string }>('SELECT id FROM users WHERE phone = ? LIMIT 1', contacts.phone);
          if (taken) throw new ContactTakenError();
        }
        // The admin account logs in with email + password (see AuthService.loginWithEmail),
        // not a separately-chosen username, so `users.username` is set to the verified,
        // already-normalized email rather than taking one from the request.
        return provisionTenant(tx, {
          tenantCode,
          displayName: input.displayName,
          contactName: input.contactName,
          contactEmail: contacts.email,
          contactPhone: contacts.phone,
          adminUsername: contacts.email,
          adminDisplayName: input.contactName,
          adminEmail: contacts.email,
          adminPhone: contacts.phone,
          passwordHash,
        });
      });
    } catch (error) {
      if (error instanceof ContactTakenError) throw error;
      if (isDuplicateKeyError(error, 'tenant_code')) continue;
      // provisionTenant's own existence pre-check raises CONFLICT for a taken code.
      if (error instanceof AppError && error.code === 'CONFLICT') continue;
      // users.email is globally unique (027): the owner registered between
      // verifying and submitting. Generic wording, same as the rest of the signup surface.
      if (isDuplicateKeyError(error)) throw AppError.conflict(CONTACT_TAKEN_MESSAGE);
      throw error;
    }
  }
  throw AppError.internal('Could not allocate a Pharmacy Code. Please try again.');
}

import { hash, verify } from '@node-rs/argon2';

/** Argon2id parameters. Every password written by this app must go through
 *  hashPassword() so the cost settings stay in one place — a second inlined
 *  hash() call site is how they silently drift apart. */
const ARGON2_OPTIONS = {
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

export async function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}

let timingDummyHash: Promise<string> | null = null;

/** Spends one Argon2 verification's worth of time on a login that cannot succeed (unknown
 *  pharmacy code or username). Without it those requests return in a few milliseconds while
 *  a real account with a wrong password takes tens of milliseconds, so response time alone
 *  tells an attacker which usernames exist. The hash is computed once, lazily, with the same
 *  parameters as real ones so the cost matches. */
export async function burnPasswordCheck(password: string): Promise<void> {
  timingDummyHash ??= hashPassword('timing-equaliser-not-a-real-password');
  await verifyPassword(password, await timingDummyHash);
}

export async function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

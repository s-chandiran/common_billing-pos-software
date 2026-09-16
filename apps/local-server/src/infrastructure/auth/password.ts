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

export async function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

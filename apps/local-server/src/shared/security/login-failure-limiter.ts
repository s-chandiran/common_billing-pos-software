import { createHash } from 'node:crypto';

export interface LoginFailureLimiterOptions {
  max: number;
  windowMs: number;
  now?: () => number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

const SWEEP_AT = 5000;

/**
 * Counts only login attempts that FAIL, per hashed key (ip + tenant + username).
 *
 * `acquire()` reserves an attempt synchronously (no await between read and increment), so a
 * burst of parallel guesses cannot all slip under the threshold before any of them has
 * failed. The caller must then either `refund()` (the attempt succeeded, or failed for a
 * reason that is not a bad credential, e.g. ALREADY_LOGGED_IN) or leave it counted.
 *
 * State is per process. A deployment running more than one API instance needs a shared store
 * (database table or Redis) behind this same interface; compose runs a single instance.
 */
export class LoginFailureLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly now: () => number;

  constructor(private readonly options: LoginFailureLimiterOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Hash so raw usernames / tenant codes are never held as keys. */
  static key(ip: string, tenantCode: string, username: string): string {
    return createHash('sha256').update(`${ip}\u0000${tenantCode}\u0000${username}`).digest('hex');
  }

  /** Reserves one attempt. Returns false (and reserves nothing) when the key is locked out. */
  acquire(key: string): boolean {
    const nowMs = this.now();
    this.sweep(nowMs);
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= nowMs) {
      bucket = { count: 0, resetAt: nowMs + this.options.windowMs };
      this.buckets.set(key, bucket);
    }
    if (bucket.count >= this.options.max) return false;
    bucket.count += 1;
    return true;
  }

  /** Gives back a reserved attempt that was not a credential failure. */
  refund(key: string): void {
    const bucket = this.buckets.get(key);
    if (!bucket) return;
    bucket.count = Math.max(0, bucket.count - 1);
    if (bucket.count === 0) this.buckets.delete(key);
  }

  /** Clears the key entirely (a successful login). */
  reset(key: string): void {
    this.buckets.delete(key);
  }

  /** Seconds until the key may try again (for Retry-After). */
  retryAfterSeconds(key: string): number {
    const bucket = this.buckets.get(key);
    if (!bucket) return 0;
    return Math.max(1, Math.ceil((bucket.resetAt - this.now()) / 1000));
  }

  private sweep(nowMs: number): void {
    if (this.buckets.size < SWEEP_AT) return;
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= nowMs) this.buckets.delete(key);
    }
  }
}

/** Strips control characters and truncates, so attacker-supplied text cannot forge or bloat
 *  log lines. */
export function safeLogField(value: unknown, max = 64): string {
  if (typeof value !== 'string') return '';
  let out = '';
  for (const ch of value.slice(0, max)) {
    const c = ch.codePointAt(0) ?? 0;
    const control = c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029;
    out += control ? '?' : ch;
  }
  return out;
}

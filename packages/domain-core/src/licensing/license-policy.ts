const GRACE_PERIOD_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface CurrentLicense {
  expiresAt: string;
  status: 'ACTIVE' | 'REVOKED';
}

export type LicenseState =
  | { status: 'VALID' }
  | { status: 'GRACE'; daysRemaining: number }
  | {
      status: 'BLOCKED';
      reason: 'NO_LICENSE' | 'LICENSE_REVOKED' | 'LICENSE_EXPIRED' | 'LICENSE_INVALID';
    };

/** Pure, DB-free license evaluation — `license` is always the most recently
 *  issued row for a tenant, regardless of status (never "latest ACTIVE"),
 *  so a revoked newest license can't be masked by an older still-ACTIVE one. */
export function evaluateLicense(license: CurrentLicense | null, now: Date): LicenseState {
  if (!license) {
    return { status: 'BLOCKED', reason: 'NO_LICENSE' };
  }
  if (license.status === 'REVOKED') {
    return { status: 'BLOCKED', reason: 'LICENSE_REVOKED' };
  }

  const expiresAt = new Date(license.expiresAt);
  // An unparseable expiry makes every comparison below false, which would
  // otherwise fall through and report a freshly issued license as EXPIRED.
  // Fail closed, but say what is actually wrong so support can fix the row.
  if (Number.isNaN(expiresAt.getTime())) {
    return { status: 'BLOCKED', reason: 'LICENSE_INVALID' };
  }
  if (now <= expiresAt) {
    return { status: 'VALID' };
  }

  const graceEndsAt = new Date(expiresAt.getTime() + GRACE_PERIOD_DAYS * DAY_MS);
  if (now <= graceEndsAt) {
    const daysRemaining = Math.ceil((graceEndsAt.getTime() - now.getTime()) / DAY_MS);
    return { status: 'GRACE', daysRemaining };
  }

  return { status: 'BLOCKED', reason: 'LICENSE_EXPIRED' };
}

import type { FastifyReply, FastifyRequest } from 'fastify';
import type { TenantRepository } from '@retail-pos/domain-core';
import { DomainError, evaluateLicense, type LicenseState } from '@retail-pos/domain-core';
import { AppError } from '../errors/app-error.js';

const CACHE_TTL_MS = 60 * 1000;

interface CacheEntry {
  state: LicenseState;
  checkedAt: number;
}

/** One module-level cache shared by every route file that wires in the
 *  license guard via createProtectedPreHandlers() — never construct a
 *  second cache instance per route registration, or a renewal for one
 *  tenant would leave every other route file's copy stale. */
const licenseStateCache = new Map<string, CacheEntry>();

const BLOCKED_MESSAGES: Record<
  Extract<LicenseState, { status: 'BLOCKED' }>['reason'],
  string
> = {
  NO_LICENSE: 'No license has been issued for this pharmacy. Contact support.',
  LICENSE_REVOKED: "This pharmacy's license has been revoked. Contact support.",
  LICENSE_EXPIRED: "This pharmacy's license has expired. Contact support to renew.",
  LICENSE_INVALID: "This pharmacy's license record is invalid. Contact support.",
};

/** Evicts the cached state for a tenant. Call only after a renewal/revoke's
 *  DB transaction has committed — never before, or a rollback would leave
 *  the cache incorrectly cold for no reason. */
export function invalidateLicenseCache(tenantId: string): void {
  licenseStateCache.delete(tenantId);
}

/** Per-request license check for POS-protected routes, closing the gap left
 *  by evaluateLicense() only running at login/refresh (AuthService). Reuses
 *  evaluateLicense() unchanged — this middleware only orchestrates fetch →
 *  evaluate → cache → allow-or-throw, it must never reimplement the policy
 *  itself. VALID, GRACE and BLOCKED are all cached for the same 60s TTL, so
 *  an expired tenant can keep making requests for up to ~60s after expiry —
 *  a deliberate tradeoff, documented in docs/BUSINESS_RULES.md. */
export function createLicenseGuardMiddleware(tenantRepo: TenantRepository, disabled = false) {
  return async function licenseGuard(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
    if (disabled) {
      return;
    }
    if (!request.auth) {
      throw new AppError('UNAUTHORIZED', 'Authentication required', 401);
    }
    const { tenantId } = request.auth;

    const cached = licenseStateCache.get(tenantId);
    let state: LicenseState;
    if (cached && Date.now() - cached.checkedAt < CACHE_TTL_MS) {
      state = cached.state;
    } else {
      const license = await tenantRepo.getCurrentLicense(tenantId);
      state = evaluateLicense(license, new Date());
      licenseStateCache.set(tenantId, { state, checkedAt: Date.now() });
    }

    if (state.status === 'BLOCKED') {
      throw new DomainError(state.reason, BLOCKED_MESSAGES[state.reason]);
    }
  };
}

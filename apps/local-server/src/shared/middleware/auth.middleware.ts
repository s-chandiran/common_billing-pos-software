import type { FastifyReply, FastifyRequest } from 'fastify';
import { hasPermission, type AccessTokenPayload, type TenantRepository } from '@retail-pos/domain-core';
import { AppError } from '../errors/app-error.js';
import { createLicenseGuardMiddleware } from './license-guard.middleware.js';

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AccessTokenPayload;
  }
}

export function createAuthenticateMiddleware(
  verifyAccessToken: (token: string) => AccessTokenPayload | null,
  isSessionRevoked: (sessionId: string) => Promise<boolean>,
) {
  return async function authenticate(request: FastifyRequest, _reply: FastifyReply) {
    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      throw new AppError('UNAUTHORIZED', 'Missing or invalid Authorization header', 401);
    }

    const token = header.slice('Bearer '.length);
    const payload = verifyAccessToken(token);
    if (!payload) {
      throw new AppError('UNAUTHORIZED', 'Invalid or expired access token', 401);
    }

    if (await isSessionRevoked(payload.sessionId)) {
      throw new AppError('UNAUTHORIZED', 'Session has been revoked', 401);
    }

    request.auth = payload;
  };
}

/** For POS-protected routes only: authenticate() followed by the per-request
 *  license guard (see license-guard.middleware.ts). Never apply this to
 *  /v1/admin/* (the SYSTEM tenant already skips license checks by design)
 *  or /v1/auth/* (login/refresh already run the full evaluateLicense() check
 *  themselves — adding this here would double-check and could reject a
 *  request for a reason login() already reports with a friendlier message). */
export function createProtectedPreHandlers(
  verifyAccessToken: (token: string) => AccessTokenPayload | null,
  isSessionRevoked: (sessionId: string) => Promise<boolean>,
  tenantRepo: TenantRepository,
  licenseEnforcementDisabled = false,
) {
  return [
    createAuthenticateMiddleware(verifyAccessToken, isSessionRevoked),
    createLicenseGuardMiddleware(tenantRepo, licenseEnforcementDisabled),
  ];
}

/** The caller's shop, or a hard 401. Never fall back to a literal shop id here:
 *  with multiple pharmacies on one database, a default would serve one tenant's
 *  rows to whoever reached the handler without a token. */
export function requireShopId(request: FastifyRequest): string {
  if (!request.auth) {
    throw new AppError('UNAUTHORIZED', 'Authentication required', 401);
  }
  return request.auth.shopId;
}

/** The terminal this session was bound to at login, or a hard error. Same rule
 *  as requireShopId(): never fall back to a literal terminal id, or one tenant's
 *  sales get stamped with another tenant's terminal. A null here means the
 *  caller's shop has no active terminal, which is a setup problem, not a 500. */
export function requireTerminalId(request: FastifyRequest): string {
  if (!request.auth) {
    throw new AppError('UNAUTHORIZED', 'Authentication required', 401);
  }
  if (!request.auth.terminalId) {
    throw new AppError(
      'NO_ACTIVE_TERMINAL',
      'This shop has no active terminal. Add one before recording sales.',
      409,
    );
  }
  return request.auth.terminalId;
}

export function authorize(permission: string) {
  return async function authorizeHandler(request: FastifyRequest, _reply: FastifyReply) {
    if (!request.auth) {
      throw new AppError('UNAUTHORIZED', 'Authentication required', 401);
    }
    if (!hasPermission(request.auth.permissions, permission)) {
      throw new AppError('FORBIDDEN', `Missing permission: ${permission}`, 403);
    }
  };
}

/** Role gate, for requirements stated in terms of a role rather than a capability.
 *  `authorize('settings.integrations')` alone would mean "whoever holds that
 *  permission"; the requirement for the integration-credentials screen is
 *  "SUPER_ADMIN". Granting that permission to another role later must not silently
 *  open a screen holding another pharmacy's WhatsApp token, so those routes require
 *  both this and the permission. `roleName` is already on the access token, so this
 *  needs no token change and no re-login. */
export function requireRole(...roleNames: string[]) {
  return async function requireRoleHandler(request: FastifyRequest, _reply: FastifyReply) {
    if (!request.auth) {
      throw new AppError('UNAUTHORIZED', 'Authentication required', 401);
    }
    if (!roleNames.includes(request.auth.roleName)) {
      throw new AppError('FORBIDDEN', `This resource is restricted to: ${roleNames.join(', ')}`, 403);
    }
  };
}

/** Like authorize(), but does NOT honor the '*' wildcard (SUPER_ADMIN's
 *  permission set). Any pharmacy tenant's SUPER_ADMIN carries '*' — that
 *  must never imply access to the cross-tenant vendor admin API, so admin
 *  routes require the exact permission string instead. */
export function authorizeExact(permission: string) {
  return async function authorizeExactHandler(request: FastifyRequest, _reply: FastifyReply) {
    if (!request.auth) {
      throw new AppError('UNAUTHORIZED', 'Authentication required', 401);
    }
    if (!request.auth.permissions.includes(permission)) {
      throw new AppError('FORBIDDEN', `Missing permission: ${permission}`, 403);
    }
  };
}

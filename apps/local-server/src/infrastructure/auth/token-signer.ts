import { createHmac } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { AccessTokenPayload, MfaTokenPayload, RenewalTokenPayload, TokenSigner } from '@retail-pos/domain-core';

const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const RENEWAL_TOKEN_TTL_SECONDS = 30 * 60;
export const MFA_TOKEN_TTL_SECONDS = 10 * 60;
const MFA_TOKEN_PURPOSE = 'ADMIN_LOGIN_MFA';

export function createTokenSigner(secret: string): TokenSigner {
  // A different key, not just a different claim: verifyAccessToken() below fails the signature
  // check on a renewal token, so no route that authenticates with an access token can ever be
  // reached with one, whatever the payload says.
  const renewalSecret = createHmac('sha256', secret).update('renewal-only-token-v1').digest('hex');
  // A third, independent key for the admin-login challenge token: it can open nothing except
  // the two admin-otp routes, whatever its claims say.
  const mfaSecret = createHmac('sha256', secret).update('admin-mfa-token-v1').digest('hex');

  return {
    signAccessToken(payload: AccessTokenPayload): string {
      return jwt.sign(payload, secret, { expiresIn: ACCESS_TOKEN_TTL_SECONDS });
    },
    verifyAccessToken(token: string): AccessTokenPayload | null {
      try {
        const decoded = jwt.verify(token, secret);
        if (typeof decoded === 'string' || !decoded || typeof decoded !== 'object') return null;
        const p = decoded as Record<string, unknown>;
        if (
          typeof p.sub !== 'string' ||
          typeof p.tenantId !== 'string' ||
          typeof p.shopId !== 'string' ||
          typeof p.roleId !== 'string' ||
          typeof p.roleName !== 'string' ||
          typeof p.sessionId !== 'string' ||
          !Array.isArray(p.permissions)
        ) {
          return null;
        }
        return {
          sub: p.sub,
          tenantId: p.tenantId,
          shopId: p.shopId,
          roleId: p.roleId,
          roleName: p.roleName,
          sessionId: p.sessionId,
          permissions: p.permissions.filter((x): x is string => typeof x === 'string'),
          terminalId: typeof p.terminalId === 'string' ? p.terminalId : null,
        };
      } catch {
        return null;
      }
    },
    signRenewalToken(payload: RenewalTokenPayload): string {
      return jwt.sign({ ...payload, kind: 'renewal' }, renewalSecret, { expiresIn: RENEWAL_TOKEN_TTL_SECONDS });
    },
    verifyRenewalToken(token: string): RenewalTokenPayload | null {
      try {
        const decoded = jwt.verify(token, renewalSecret);
        if (typeof decoded === 'string' || !decoded || typeof decoded !== 'object') return null;
        const p = decoded as Record<string, unknown>;
        if (
          p.kind !== 'renewal' ||
          typeof p.sub !== 'string' ||
          typeof p.tenantId !== 'string' ||
          typeof p.shopId !== 'string'
        ) {
          return null;
        }
        return { sub: p.sub, tenantId: p.tenantId, shopId: p.shopId };
      } catch {
        return null;
      }
    },
    signMfaToken(payload: MfaTokenPayload): string {
      return jwt.sign(
        { sub: payload.sub, tenantId: payload.tenantId, purpose: MFA_TOKEN_PURPOSE },
        mfaSecret,
        { expiresIn: MFA_TOKEN_TTL_SECONDS, jwtid: payload.jti },
      );
    },
    verifyMfaToken(token: string): MfaTokenPayload | null {
      try {
        const decoded = jwt.verify(token, mfaSecret);
        if (typeof decoded === 'string' || !decoded || typeof decoded !== 'object') return null;
        const p = decoded as Record<string, unknown>;
        if (
          p.purpose !== MFA_TOKEN_PURPOSE ||
          typeof p.sub !== 'string' ||
          typeof p.tenantId !== 'string' ||
          typeof p.jti !== 'string' ||
          p.jti.length === 0
        ) {
          return null;
        }
        return { sub: p.sub, tenantId: p.tenantId, jti: p.jti };
      } catch {
        return null;
      }
    },
  };
}

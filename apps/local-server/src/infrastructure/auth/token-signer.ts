import jwt from 'jsonwebtoken';
import type { AccessTokenPayload, TokenSigner } from '@retail-pos/domain-core';

const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;

export function createTokenSigner(secret: string): TokenSigner {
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
  };
}

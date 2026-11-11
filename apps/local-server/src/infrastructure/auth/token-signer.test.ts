import { createHmac } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';
import { createTokenSigner } from './token-signer.js';

const SECRET = 'token-signer-test-secret-min-16';
const signer = createTokenSigner(SECRET);
const payload = { sub: 'u1', tenantId: 't1', jti: 'challenge-1' };

describe('MFA challenge token', () => {
  it('round-trips sub, tenant and challenge id', () => {
    expect(signer.verifyMfaToken!(signer.signMfaToken!(payload))).toEqual(payload);
  });

  it('is rejected as an access token and as a renewal token (different key)', () => {
    const token = signer.signMfaToken!(payload);
    expect(signer.verifyAccessToken(token)).toBeNull();
    expect(signer.verifyRenewalToken!(token)).toBeNull();
  });

  it('is not accepted when an access or renewal token is presented as an MFA token', () => {
    const access = signer.signAccessToken({
      sub: 'u1', tenantId: 't1', shopId: 's1', roleId: 'r', roleName: 'R', permissions: ['*'],
      sessionId: 'sess', terminalId: null,
    });
    const renewal = signer.signRenewalToken!({ sub: 'u1', tenantId: 't1', shopId: 's1' });
    expect(signer.verifyMfaToken!(access)).toBeNull();
    expect(signer.verifyMfaToken!(renewal)).toBeNull();
  });

  it('rejects a token signed with the right key but the wrong purpose', () => {
    // Re-derive the MFA key exactly as the signer does, to prove purpose is checked on its own.
    const key = createHmac('sha256', SECRET).update('admin-mfa-token-v1').digest('hex');
    const wrong = jwt.sign({ sub: 'u1', tenantId: 't1', purpose: 'SOMETHING_ELSE' }, key, { jwtid: 'c1', expiresIn: 60 });
    expect(signer.verifyMfaToken!(wrong)).toBeNull();
    const noJti = jwt.sign({ sub: 'u1', tenantId: 't1', purpose: 'ADMIN_LOGIN_MFA' }, key, { expiresIn: 60 });
    expect(signer.verifyMfaToken!(noJti)).toBeNull();
  });

  it('rejects an expired token and one signed with a different secret', () => {
    const expired = jwt.sign({ sub: 'u1', tenantId: 't1', purpose: 'ADMIN_LOGIN_MFA' }, 'x'.repeat(32), {
      jwtid: 'c1',
      expiresIn: -10,
    });
    expect(signer.verifyMfaToken!(expired)).toBeNull();
    const other = createTokenSigner('a-completely-different-secret-value');
    expect(signer.verifyMfaToken!(other.signMfaToken!(payload))).toBeNull();
  });
});

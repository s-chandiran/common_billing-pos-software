import { describe, expect, it } from 'vitest';
import { AuthService, hasPermission } from './auth.service.js';
import type { AuthUser, CurrentLicenseRecord, SessionRecord } from './auth.types.js';

const NOW = new Date('2026-10-02T10:00:00.000Z');

function session(over: Partial<SessionRecord>): SessionRecord {
  return {
    id: 's1',
    userId: 'u1',
    terminalId: null,
    tokenHash: 'h',
    expiresAt: '2026-10-09T10:00:00.000Z',
    revokedAt: null,
    createdAt: '2026-10-02T08:00:00.000Z',
    lastUsedAt: null,
    ...over,
  };
}

function buildService(existing: SessionRecord[], isSystemTenant = false) {
  const created: string[] = [];
  const revoked: string[] = [];
  const user: AuthUser = {
    id: 'u1', tenantId: 't1', shopId: 'shop1', username: 'admin', displayName: 'Admin',
    roleId: 'role-super-admin', roleName: 'SUPER_ADMIN', permissions: ['*'], isActive: true,
  };
  const service = new AuthService({
    userRepo: {
      findByUsernameInTenant: async () => user,
      findById: async () => user,
      getPasswordHash: async () => 'hash',
    },
    sessionRepo: {
      create: async (s) => { created.push(s.id); },
      findByTokenHash: async () => null,
      findActiveByUserId: async () => existing,
      revoke: async (id) => { revoked.push(id); },
      touch: async () => {},
    },
    tenantRepo: {
      resolveTenantByCode: async () => ({
        id: 't1', tenantCode: 'ABC', displayName: 'ABC', isActive: true, isSystemTenant,
      }),
      resolveTenantById: async () => null,
      getCurrentLicense: async () => null,
    },
    terminalRepo: { findDefaultTerminalForShop: async () => null },
    tokenSigner: { signAccessToken: () => 'access', verifyAccessToken: () => null },
    hashRefreshToken: (t) => t,
    now: () => NOW,
    generateId: () => 'new-session',
    licenseEnforcementDisabled: true,
  });
  const login = () =>
    service.login({ tenantCode: 'ABC', username: 'admin', password: 'x', verifyPassword: async () => true });
  return { login, created, revoked };
}

describe('AuthService.login single active session', () => {
  it('rejects a second login while another session was used within 15 minutes', async () => {
    const { login, created } = buildService([session({ lastUsedAt: '2026-10-02T09:50:00.000Z' })]);
    await expect(login()).rejects.toMatchObject({ code: 'ALREADY_LOGGED_IN' });
    expect(created).toEqual([]);
  });

  it('allows login when there is no active session (e.g. after logout)', async () => {
    const { login, created } = buildService([]);
    await login();
    expect(created).toEqual(['new-session']);
  });

  it('revokes stale sessions idle for over 15 minutes and logs in', async () => {
    const { login, created, revoked } = buildService([session({ lastUsedAt: '2026-10-02T09:30:00.000Z' })]);
    await login();
    expect(revoked).toEqual(['s1']);
    expect(created).toEqual(['new-session']);
  });

  it('falls back to created_at when the session was never used', async () => {
    const { login } = buildService([session({ createdAt: '2026-10-02T09:55:00.000Z' })]);
    await expect(login()).rejects.toMatchObject({ code: 'ALREADY_LOGGED_IN' });
  });

  it('does not restrict the SYSTEM (vendor) tenant', async () => {
    const { login, created } = buildService([session({ lastUsedAt: '2026-10-02T09:59:00.000Z' })], true);
    await login();
    expect(created).toEqual(['new-session']);
  });
});

describe('AuthService.login timing equaliser and logout', () => {
  function build(opts: { user: AuthUser | null; tenantFound?: boolean; sessions?: SessionRecord[] }) {
    const revoked: string[] = [];
    const service = new AuthService({
      userRepo: {
        findByUsernameInTenant: async () => opts.user,
        findById: async () => opts.user,
        getPasswordHash: async () => 'hash',
      },
      sessionRepo: {
        create: async () => {},
        findByTokenHash: async () => (opts.sessions ?? [])[0] ?? null,
        findActiveByUserId: async () => opts.sessions ?? [],
        revoke: async (id) => { revoked.push(id); },
        touch: async () => {},
      },
      tenantRepo: {
        resolveTenantByCode: async () =>
          opts.tenantFound === false
            ? null
            : { id: 't1', tenantCode: 'ABC', displayName: 'ABC', isActive: true, isSystemTenant: false },
        resolveTenantById: async () => null,
        getCurrentLicense: async () => null,
      },
      terminalRepo: { findDefaultTerminalForShop: async () => null },
      tokenSigner: { signAccessToken: () => 'access', verifyAccessToken: () => null },
      hashRefreshToken: (t) => t,
      now: () => NOW,
      generateId: () => 'new-session',
      licenseEnforcementDisabled: true,
    });
    return { service, revoked };
  }

  it('burns a password check when the username does not exist', async () => {
    const { service } = build({ user: null });
    let burned = 0;
    await expect(
      service.login({
        tenantCode: 'ABC', username: 'nobody', password: 'x',
        verifyPassword: async () => true, burnPasswordCheck: async () => { burned += 1; },
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(burned).toBe(1);
  });

  it('burns a password check when the pharmacy code does not exist', async () => {
    const { service } = build({ user: null, tenantFound: false });
    let burned = 0;
    await expect(
      service.login({
        tenantCode: 'NOPE', username: 'admin', password: 'x',
        verifyPassword: async () => true, burnPasswordCheck: async () => { burned += 1; },
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(burned).toBe(1);
  });

  it('logout revokes the session, which frees the account for the next login', async () => {
    const { service, revoked } = build({ user: null, sessions: [session({})] });
    await service.logout('token');
    expect(revoked).toEqual(['s1']);
  });
});

describe('AuthService.login license enforcement', () => {
  const DAY_MS = 24 * 60 * 60 * 1000;

  function buildEnforced(license: CurrentLicenseRecord | null) {
    const user: AuthUser = {
      id: 'u1', tenantId: 't1', shopId: 'shop1', username: 'admin', displayName: 'Admin',
      roleId: 'role-super-admin', roleName: 'SUPER_ADMIN', permissions: ['*'], isActive: true,
    };
    const service = new AuthService({
      userRepo: {
        findByUsernameInTenant: async () => user,
        findById: async () => user,
        getPasswordHash: async () => 'hash',
      },
      sessionRepo: {
        create: async () => {},
        findByTokenHash: async () => null,
        findActiveByUserId: async () => [],
        revoke: async () => {},
        touch: async () => {},
      },
      tenantRepo: {
        resolveTenantByCode: async () => ({
          id: 't1', tenantCode: 'ABC', displayName: 'ABC', isActive: true, isSystemTenant: false,
        }),
        resolveTenantById: async () => null,
        getCurrentLicense: async () => license,
      },
      terminalRepo: { findDefaultTerminalForShop: async () => null },
      tokenSigner: { signAccessToken: () => 'access', verifyAccessToken: () => null },
      hashRefreshToken: (t) => t,
      now: () => NOW,
      generateId: () => 'new-session',
      licenseEnforcementDisabled: false,
    });
    const login = () =>
      service.login({ tenantCode: 'ABC', username: 'admin', password: 'x', verifyPassword: async () => true });
    return { login };
  }

  it('logs in a fresh 14-day trial and returns the plan with no warning', async () => {
    const expiresAt = new Date(NOW.getTime() + 14 * DAY_MS).toISOString();
    const { login } = buildEnforced({
      expiresAt,
      status: 'ACTIVE',
      planCode: 'TRIAL',
      planName: 'Trial (14 days)',
    });
    const result = await login();
    expect(result.license).toEqual({ planCode: 'TRIAL', planName: 'Trial (14 days)', expiresAt });
    expect(result.licenseWarning).toBeUndefined();
  });

  it('rejects a trial the instant it is past its expiry', async () => {
    const { login } = buildEnforced({
      expiresAt: new Date(NOW.getTime() - 1).toISOString(),
      status: 'ACTIVE',
      planCode: 'TRIAL',
      planName: 'Trial (14 days)',
    });
    await expect(login()).rejects.toMatchObject({ code: 'LICENSE_EXPIRED' });
  });
});

describe('hasPermission', () => {
  it('grants wildcard permission', () => {
    expect(hasPermission(['*'], 'settings.view')).toBe(true);
  });

  it('grants explicit permission', () => {
    expect(hasPermission(['sales.create', 'sales.view'], 'sales.create')).toBe(true);
  });

  it('denies missing permission', () => {
    expect(hasPermission(['sales.view'], 'sales.create')).toBe(false);
  });
});

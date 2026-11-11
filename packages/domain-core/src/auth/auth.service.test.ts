import { describe, expect, it } from 'vitest';
import { AuthService, hasPermission, isAdminMfaGated } from './auth.service.js';
import type { AdminMfaPolicy, AuthUser, CurrentLicenseRecord, SessionRecord } from './auth.types.js';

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
      findByEmailGlobal: async () => null,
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
      resolveTenantById: async () => ({
        id: 't1', tenantCode: 'ABC', displayName: 'ABC', isActive: true, isSystemTenant,
      }),
      getCurrentLicense: async () => null,
    },
    terminalRepo: { findDefaultTerminalForShop: async () => null },
    tokenSigner: { signAccessToken: () => 'access', verifyAccessToken: () => null },
    hashRefreshToken: (t) => t,
    now: () => NOW,
    generateId: () => 'new-session',
    licenseEnforcementDisabled: true,
    // These cases are about the one-active-login rule, not the vendor second factor (covered in
    // the "vendor-portal second factor" block below), so the factor is switched off here.
    adminMfa: { disabled: true, startChallenge: async () => { throw new Error('not used'); } },
  });
  const login = () =>
    service.login({ tenantCode: 'ABC', username: 'admin', password: 'x', verifyPassword: async () => true });
  return { login, created, revoked };
}

describe('AuthService.login single active session', () => {
  it('rejects a second login while another session was used within 15 minutes', async () => {
    const { login, created } = buildService([session({ lastUsedAt: '2026-10-02T09:50:00.000Z' })]);
    // 10 min elapsed of a 15 min window -> 5 min (300s) left before the blocking session ages out.
    await expect(login()).rejects.toMatchObject({
      code: 'ALREADY_LOGGED_IN',
      details: { retryAfterSeconds: 300 },
    });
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
    // 5 min elapsed of a 15 min window -> 10 min (600s) left.
    await expect(login()).rejects.toMatchObject({
      code: 'ALREADY_LOGGED_IN',
      details: { retryAfterSeconds: 600 },
    });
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
        findByEmailGlobal: async () => opts.user,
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
        resolveTenantById: async () =>
          opts.tenantFound === false
            ? null
            : { id: 't1', tenantCode: 'ABC', displayName: 'ABC', isActive: true, isSystemTenant: false },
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
        findByEmailGlobal: async () => user,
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
        resolveTenantById: async () => ({
          id: 't1', tenantCode: 'ABC', displayName: 'ABC', isActive: true, isSystemTenant: false,
        }),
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

describe('AuthService.loginWithEmail', () => {
  const user: AuthUser = {
    id: 'u1', tenantId: 't1', shopId: 'shop1', username: 'owner@example.com', displayName: 'Owner',
    roleId: 'role-super-admin', roleName: 'SUPER_ADMIN', permissions: ['*'], isActive: true,
  };

  function build(opts: {
    userByEmail?: AuthUser | null;
    tenant?: { id: string; tenantCode: string; displayName: string; isActive: boolean; isSystemTenant: boolean } | null;
    passwordHash?: string | null;
  }) {
    const service = new AuthService({
      userRepo: {
        findByUsernameInTenant: async () => null,
        findByEmailGlobal: async () => (opts.userByEmail === undefined ? user : opts.userByEmail),
        findById: async () => user,
        getPasswordHash: async () => (opts.passwordHash === undefined ? 'hash' : opts.passwordHash),
      },
      sessionRepo: {
        create: async () => {},
        findByTokenHash: async () => null,
        findActiveByUserId: async () => [],
        revoke: async () => {},
        touch: async () => {},
      },
      tenantRepo: {
        resolveTenantByCode: async () => null,
        resolveTenantById: async () =>
          opts.tenant === undefined
            ? { id: 't1', tenantCode: 'ABC', displayName: 'ABC', isActive: true, isSystemTenant: false }
            : opts.tenant,
        getCurrentLicense: async () => null,
      },
      terminalRepo: { findDefaultTerminalForShop: async () => null },
      tokenSigner: { signAccessToken: () => 'access', verifyAccessToken: () => null },
      hashRefreshToken: (t) => t,
      now: () => NOW,
      generateId: () => 'new-session',
      licenseEnforcementDisabled: true,
    });
    return service;
  }

  it('logs in by email alone, resolving the tenant from the matched user', async () => {
    const service = build({});
    const result = await service.loginWithEmail({
      email: 'owner@example.com', password: 'x', verifyPassword: async () => true,
    });
    expect(result.tenant.id).toBe('t1');
    expect(result.user.username).toBe('owner@example.com');
  });

  it('rejects an unknown email with the generic message, after burning the password check', async () => {
    const service = build({ userByEmail: null });
    let burned = 0;
    await expect(
      service.loginWithEmail({
        email: 'nobody@example.com', password: 'x', verifyPassword: async () => true,
        burnPasswordCheck: async () => { burned += 1; },
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED', message: 'Invalid email or password' });
    expect(burned).toBe(1);
  });

  it('rejects an inactive user the same as an unknown one', async () => {
    const service = build({ userByEmail: { ...user, isActive: false } });
    await expect(
      service.loginWithEmail({ email: 'owner@example.com', password: 'x', verifyPassword: async () => true }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED', message: 'Invalid email or password' });
  });

  it('rejects a wrong password with the same generic message and code', async () => {
    const service = build({});
    await expect(
      service.loginWithEmail({ email: 'owner@example.com', password: 'wrong', verifyPassword: async () => false }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED', message: 'Invalid email or password' });
  });

  it('propagates a disabled-tenant failure untouched, not collapsed to UNAUTHORIZED', async () => {
    const service = build({ tenant: { id: 't1', tenantCode: 'ABC', displayName: 'ABC', isActive: false, isSystemTenant: false } });
    await expect(
      service.loginWithEmail({ email: 'owner@example.com', password: 'x', verifyPassword: async () => true }),
    ).rejects.toMatchObject({ code: 'TENANT_DISABLED' });
  });
});

describe('AuthService vendor-portal second factor', () => {
  function buildMfa(opts: {
    permissions: string[];
    isSystemTenant: boolean;
    adminMfa?: AdminMfaPolicy;
    omitPolicy?: boolean;
  }) {
    const created: string[] = [];
    const challenges: string[] = [];
    const user: AuthUser = {
      id: 'u1', tenantId: 't1', shopId: 'shop1', username: 'ops', displayName: 'Ops',
      roleId: 'role-x', roleName: 'X', permissions: opts.permissions, isActive: true,
    };
    const tenant = { id: 't1', tenantCode: 'SYSTEM', displayName: 'S', isActive: true, isSystemTenant: opts.isSystemTenant };
    const policy: AdminMfaPolicy = opts.adminMfa ?? {
      disabled: false,
      startChallenge: async (u) => {
        challenges.push(u.id);
        return { mfaRequired: true, mfaToken: 'mfa-token', expiresInSeconds: 600, maskedEmail: 'o***@x.com' };
      },
    };
    const service = new AuthService({
      userRepo: {
        findByUsernameInTenant: async () => user,
        findByEmailGlobal: async () => user,
        findById: async () => user,
        getPasswordHash: async () => 'hash',
      },
      sessionRepo: {
        create: async (s) => { created.push(s.id); },
        findByTokenHash: async () => null,
        findActiveByUserId: async () => [],
        revoke: async () => {},
        touch: async () => {},
      },
      tenantRepo: {
        resolveTenantByCode: async () => tenant,
        resolveTenantById: async () => tenant,
        getCurrentLicense: async () => null,
      },
      terminalRepo: { findDefaultTerminalForShop: async () => null },
      tokenSigner: { signAccessToken: () => 'access', verifyAccessToken: () => null },
      hashRefreshToken: (t) => t,
      now: () => NOW,
      generateId: () => 'new-session',
      licenseEnforcementDisabled: true,
      ...(opts.omitPolicy ? {} : { adminMfa: policy }),
    });
    const login = (allow = true) =>
      allow
        ? service.login({ tenantCode: 'SYSTEM', username: 'ops', password: 'x', verifyPassword: async () => true, allowRenewalOnly: true })
        : service.login({ tenantCode: 'SYSTEM', username: 'ops', password: 'x', verifyPassword: async () => true });
    return { service, login, created, challenges };
  }

  it('returns a challenge and creates NO session for a vendor-tenant account', async () => {
    const { login, created, challenges } = buildMfa({ permissions: ['tenant.manage'], isSystemTenant: true });
    const result = await login();
    expect(result).toMatchObject({ mfaRequired: true, mfaToken: 'mfa-token' });
    expect(result).not.toHaveProperty('accessToken');
    expect(result).not.toHaveProperty('refreshToken');
    expect(created).toEqual([]);
    expect(challenges).toEqual(['u1']);
  });

  it('gates a NON-system user who holds the literal tenant.manage permission too (fail-secure)', async () => {
    const { login, created } = buildMfa({ permissions: ['tenant.manage'], isSystemTenant: false });
    expect(await login()).toMatchObject({ mfaRequired: true });
    expect(created).toEqual([]);
  });

  it('does not gate a pharmacy user whose only grant is the "*" wildcard', async () => {
    const { login, created } = buildMfa({ permissions: ['*'], isSystemTenant: false });
    expect(await login()).toMatchObject({ accessToken: 'access' });
    expect(created).toEqual(['new-session']);
  });

  it('leaves an ordinary cashier login unchanged', async () => {
    const { login, created } = buildMfa({ permissions: ['sales.create'], isSystemTenant: false });
    expect(await login()).toMatchObject({ accessToken: 'access' });
    expect(created).toEqual(['new-session']);
  });

  it('fails closed when a gated account logs in and no policy is wired', async () => {
    const { login, created } = buildMfa({ permissions: ['tenant.manage'], isSystemTenant: true, omitPolicy: true });
    await expect(login()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(created).toEqual([]);
  });

  it('refuses a gated login from a caller that did not opt in to the challenge flow', async () => {
    const { login, created } = buildMfa({ permissions: ['tenant.manage'], isSystemTenant: true });
    await expect(login(false)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(created).toEqual([]);
  });

  it('does not create a session when the policy cannot start a challenge (e.g. no email)', async () => {
    const { login, created } = buildMfa({
      permissions: ['tenant.manage'],
      isSystemTenant: true,
      adminMfa: {
        disabled: false,
        startChallenge: async () => { throw new Error('No email address is set'); },
      },
    });
    await expect(login()).rejects.toThrow('No email address is set');
    expect(created).toEqual([]);
  });

  it('with the emergency switch on, records the bypass and then opens a session', async () => {
    const bypassed: string[] = [];
    const { login, created } = buildMfa({
      permissions: ['tenant.manage'],
      isSystemTenant: true,
      adminMfa: {
        disabled: true,
        startChallenge: async () => { throw new Error('must not be called'); },
        onBypassed: async (u) => { bypassed.push(u.id); },
      },
    });
    expect(await login()).toMatchObject({ accessToken: 'access' });
    expect(bypassed).toEqual(['u1']);
    expect(created).toEqual(['new-session']);
  });

  it('does not open a session when the bypass audit cannot be written (fail closed)', async () => {
    const { login, created } = buildMfa({
      permissions: ['tenant.manage'],
      isSystemTenant: true,
      adminMfa: {
        disabled: true,
        startChallenge: async () => { throw new Error('unused'); },
        onBypassed: async () => { throw new Error('audit down'); },
      },
    });
    await expect(login()).rejects.toThrow('audit down');
    expect(created).toEqual([]);
  });

  it('completeAdminMfaLogin opens the session only for an active, gated account', async () => {
    const { service, created } = buildMfa({ permissions: ['tenant.manage'], isSystemTenant: true });
    expect(await service.completeAdminMfaLogin('u1')).toMatchObject({ accessToken: 'access' });
    expect(created).toEqual(['new-session']);
  });

  it('completeAdminMfaLogin refuses an account that is not (or is no longer) a vendor account', async () => {
    const { service, created } = buildMfa({ permissions: ['sales.create'], isSystemTenant: false });
    await expect(service.completeAdminMfaLogin('u1')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(created).toEqual([]);
  });
});

describe('isAdminMfaGated', () => {
  it('is true for the SYSTEM tenant or the literal tenant.manage permission only', () => {
    expect(isAdminMfaGated({ permissions: [] }, { isSystemTenant: true })).toBe(true);
    expect(isAdminMfaGated({ permissions: ['tenant.manage'] }, { isSystemTenant: false })).toBe(true);
    expect(isAdminMfaGated({ permissions: ['*'] }, { isSystemTenant: false })).toBe(false);
    expect(isAdminMfaGated({ permissions: ['sales.view'] }, { isSystemTenant: false })).toBe(false);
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

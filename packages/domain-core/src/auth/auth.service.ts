import { randomBytes } from 'node:crypto';
import { DomainError } from '../errors/domain-error.js';
import { evaluateLicense } from '../licensing/license-policy.js';
import type {
  AccessTokenPayload,
  AdminMfaPolicy,
  AdminMfaRequiredResult,
  AuthUser,
  LicenseSummary,
  LoginResult,
  RefreshResult,
  RenewalOnlyLoginResult,
  SessionRepository,
  TenantRecord,
  TenantRepository,
  TerminalRecord,
  TerminalRepository,
  TokenSigner,
  UserRepository,
} from './auth.types.js';

const REFRESH_TOKEN_BYTES = 32;
const REFRESH_TOKEN_TTL_DAYS = 7;
const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const ACTIVE_SESSION_WINDOW_MS = 15 * 60 * 1000;
export const RENEWAL_ONLY_TTL_SECONDS = 30 * 60;
/** Permission that lets a pharmacy user request a renewal, and so the only one who is let in
 *  with a renewal-only session when the licence has expired. */
export const SUBSCRIPTION_PERMISSION = 'subscription.manage';
/** The literal permission that opens /v1/admin/* (see authorizeExact). */
export const ADMIN_PORTAL_PERMISSION = 'tenant.manage';

/** Who must pass the email second factor: anyone who can reach the vendor portal. Fail-secure on
 *  purpose — the SYSTEM tenant OR the literal `tenant.manage` permission, so an account that holds
 *  the permission in some other tenant is gated too rather than slipping past. The `'*'` wildcard
 *  is deliberately NOT counted (a pharmacy SUPER_ADMIN is not a vendor operator; authorizeExact()
 *  ignores `'*'` for the same reason). */
export function isAdminMfaGated(user: Pick<AuthUser, 'permissions'>, tenant: Pick<TenantRecord, 'isSystemTenant'>): boolean {
  return tenant.isSystemTenant || user.permissions.includes(ADMIN_PORTAL_PERMISSION);
}

type ResolvedTenant = TenantRecord & {
  licenseWarning?: { daysRemaining: number; message: string };
  license?: LicenseSummary;
  /** Set only when the caller opted in to seeing an expired licence (see resolveActiveTenant).
   *  Holds the error that would otherwise have been thrown. */
  expiredBlock?: DomainError;
};

export interface AuthServiceDeps {
  userRepo: UserRepository;
  sessionRepo: SessionRepository;
  tenantRepo: TenantRepository;
  terminalRepo: TerminalRepository;
  tokenSigner: TokenSigner;
  hashRefreshToken: (token: string) => string;
  now?: () => Date;
  generateId?: () => string;
  generateRefreshToken?: () => string;
  /** Self-hosted/dev escape hatch — see LICENSE_ENFORCEMENT_DISABLED in the local-server
   *  config. When true, resolveActiveTenant() skips evaluateLicense() entirely, the same
   *  way it already does for the SYSTEM tenant. */
  licenseEnforcementDisabled?: boolean;
  /** Second factor for vendor-portal accounts. When a gated account logs in and this is absent,
   *  login FAILS CLOSED rather than issuing a password-only session. */
  adminMfa?: AdminMfaPolicy;
}

interface LoginInput {
  tenantCode: string;
  username: string;
  password: string;
  verifyPassword: (password: string, hash: string) => Promise<boolean>;
  /** Optional timing equaliser, run on every path that rejects without a real password
   *  check, so "no such account" is not faster than "wrong password". */
  burnPasswordCheck?: (password: string) => Promise<void>;
}

interface EmailLoginInput {
  email: string;
  password: string;
  verifyPassword: (password: string, hash: string) => Promise<boolean>;
  burnPasswordCheck?: (password: string) => Promise<void>;
}

export class AuthService {
  private readonly now: () => Date;
  private readonly generateId: () => string;
  private readonly generateRefreshToken: () => string;

  constructor(private readonly deps: AuthServiceDeps) {
    this.now = deps.now ?? (() => new Date());
    this.generateId = deps.generateId ?? (() => crypto.randomUUID());
    this.generateRefreshToken =
      deps.generateRefreshToken ?? (() => randomBytes(REFRESH_TOKEN_BYTES).toString('hex'));
  }

  login(
    input: LoginInput & { allowRenewalOnly: true },
  ): Promise<LoginResult | RenewalOnlyLoginResult | AdminMfaRequiredResult>;
  login(input: LoginInput): Promise<LoginResult>;
  async login(
    input: LoginInput & { allowRenewalOnly?: boolean },
  ): Promise<LoginResult | RenewalOnlyLoginResult | AdminMfaRequiredResult> {
    const invalidMessage = 'Invalid pharmacy code, username, or password';
    const tenant = await this.resolveActiveTenant(input.tenantCode, {
      byId: false,
      allowExpired: input.allowRenewalOnly === true,
    }).catch(
      async (error: unknown): Promise<never> => {
        if (error instanceof DomainError && error.code === 'UNAUTHORIZED') {
          await input.burnPasswordCheck?.(input.password);
        }
        throw error;
      },
    );

    const user = await this.deps.userRepo.findByUsernameInTenant(tenant.id, input.username);
    if (!user || !user.isActive) {
      await input.burnPasswordCheck?.(input.password);
      throw new DomainError('UNAUTHORIZED', invalidMessage);
    }

    return this.finishLogin(
      user,
      tenant,
      input.password,
      input.verifyPassword,
      invalidMessage,
      input.burnPasswordCheck,
      input.allowRenewalOnly === true,
    );
  }

  /** Email-first login for self-signed-up pharmacy owners: `users.email` is globally
   *  unique (migration 027), so the matched row's own shop/tenant resolves the pharmacy
   *  instead of a separately-typed Pharmacy Code. `input.email` must already be
   *  normalized (trimmed/lowercased) by the caller, matching how it was stored at signup. */
  loginWithEmail(
    input: EmailLoginInput & { allowRenewalOnly: true },
  ): Promise<LoginResult | RenewalOnlyLoginResult | AdminMfaRequiredResult>;
  loginWithEmail(input: EmailLoginInput): Promise<LoginResult>;
  async loginWithEmail(
    input: EmailLoginInput & { allowRenewalOnly?: boolean },
  ): Promise<LoginResult | RenewalOnlyLoginResult | AdminMfaRequiredResult> {
    const invalidMessage = 'Invalid email or password';
    const user = await this.deps.userRepo.findByEmailGlobal(input.email);
    if (!user || !user.isActive) {
      await input.burnPasswordCheck?.(input.password);
      throw new DomainError('UNAUTHORIZED', invalidMessage);
    }

    const tenant = await this.resolveActiveTenant(user.tenantId, {
      byId: true,
      allowExpired: input.allowRenewalOnly === true,
    }).catch(
      async (error: unknown): Promise<never> => {
        if (error instanceof DomainError && error.code === 'UNAUTHORIZED') {
          await input.burnPasswordCheck?.(input.password);
        }
        throw error;
      },
    );

    return this.finishLogin(
      user,
      tenant,
      input.password,
      input.verifyPassword,
      invalidMessage,
      input.burnPasswordCheck,
      input.allowRenewalOnly === true,
    );
  }

  /** Shared tail of login()/loginWithEmail(): real password verification, terminal lookup,
   *  and session creation. Both callers have already resolved a matching active user and an
   *  active tenant — this only re-verifies the password and never shortcuts that check. */
  private async finishLogin(
    user: AuthUser,
    tenant: ResolvedTenant,
    password: string,
    verifyPassword: (password: string, hash: string) => Promise<boolean>,
    invalidMessage: string,
    burnPasswordCheck?: (password: string) => Promise<void>,
    allowMfaChallenge = false,
  ): Promise<LoginResult | RenewalOnlyLoginResult | AdminMfaRequiredResult> {
    const passwordHash = await this.deps.userRepo.getPasswordHash(user.id);
    if (!passwordHash) {
      await burnPasswordCheck?.(password);
      throw new DomainError('UNAUTHORIZED', invalidMessage);
    }

    const valid = await verifyPassword(password, passwordHash);
    if (!valid) {
      throw new DomainError('UNAUTHORIZED', invalidMessage);
    }

    // Only now, with the password proven, is an expired licence acted on. Anyone who may renew
    // gets a renewal-only token; everyone else gets exactly the error they always got.
    if (tenant.expiredBlock) {
      if (!hasPermission(user.permissions, SUBSCRIPTION_PERMISSION)) throw tenant.expiredBlock;
      return this.issueRenewalOnly(user, tenant);
    }

    // Second factor for vendor-portal accounts. The password alone must never yield a session:
    // the challenge result carries no session row and no refresh token, and the only way on is
    // completeAdminMfaLogin() after the emailed code is verified.
    if (isAdminMfaGated(user, tenant)) {
      const mfa = this.deps.adminMfa;
      if (!mfa) {
        // Fail closed: a deployment that forgot to wire the policy must not silently
        // downgrade the vendor portal to password-only.
        throw new DomainError('FORBIDDEN', 'Vendor portal sign-in is not available on this server.');
      }
      if (mfa.disabled) {
        await mfa.onBypassed?.(user);
      } else {
        if (!allowMfaChallenge) {
          throw new DomainError('FORBIDDEN', 'This account requires a second sign-in step.');
        }
        return mfa.startChallenge(user, { id: tenant.id, code: tenant.tenantCode });
      }
    }

    return this.openSession(user, tenant);
  }

  /** Terminal identity is derived from the user's own shop. Taking it from the caller (or a
   *  shared constant) stamps every tenant's sales with the one terminal that constant happens
   *  to name. One account, one active login (enforced inside createSessionForUser); the vendor
   *  (SYSTEM) tenant is exempt: vendor operators share one portal login. */
  private async openSession(user: AuthUser, tenant: ResolvedTenant): Promise<LoginResult> {
    const terminal = await this.deps.terminalRepo.findDefaultTerminalForShop(user.shopId);
    return this.createSessionForUser(user, tenant, terminal, !tenant.isSystemTenant);
  }

  /** Final step of the vendor-portal login. MUST only be called after the emailed code for
   *  `userId` has been verified and consumed (admin-otp.service.ts); it re-reads the user and
   *  tenant so a deactivated account or disabled tenant is refused even with a valid code. */
  async completeAdminMfaLogin(userId: string): Promise<LoginResult> {
    const user = await this.deps.userRepo.findById(userId);
    if (!user || !user.isActive) throw new DomainError('UNAUTHORIZED', 'Sign-in failed. Please start again.');
    const tenant = await this.resolveActiveTenant(user.tenantId, { byId: true });
    if (!isAdminMfaGated(user, tenant)) throw new DomainError('UNAUTHORIZED', 'Sign-in failed. Please start again.');
    return this.openSession(user, tenant);
  }

  async refresh(refreshToken: string): Promise<RefreshResult> {
    const tokenHash = this.deps.hashRefreshToken(refreshToken);
    const session = await this.deps.sessionRepo.findByTokenHash(tokenHash);

    if (!session || session.revokedAt) {
      throw new DomainError('UNAUTHORIZED', 'Invalid or expired refresh token');
    }

    const now = this.now();
    if (new Date(session.expiresAt) <= now) {
      throw new DomainError('UNAUTHORIZED', 'Invalid or expired refresh token');
    }

    const user = await this.deps.userRepo.findById(session.userId);
    if (!user || !user.isActive) {
      throw new DomainError('UNAUTHORIZED', 'Invalid or expired refresh token');
    }

    // Re-run tenant/license checks against *current* DB state, not just the
    // session — a license revoked mid-session must block the next refresh,
    // not wait for the still-valid access token to expire on its own.
    await this.resolveActiveTenant(user.tenantId, { byId: true });

    await this.deps.sessionRepo.touch(session.id, now.toISOString());

    const accessToken = this.deps.tokenSigner.signAccessToken({
      sub: user.id,
      tenantId: user.tenantId,
      shopId: user.shopId,
      roleId: user.roleId,
      roleName: user.roleName,
      permissions: user.permissions,
      sessionId: session.id,
      terminalId: session.terminalId,
    });

    return { accessToken, expiresInSeconds: ACCESS_TOKEN_TTL_SECONDS };
  }

  async logout(refreshToken: string): Promise<void> {
    const tokenHash = this.deps.hashRefreshToken(refreshToken);
    const session = await this.deps.sessionRepo.findByTokenHash(tokenHash);
    if (!session || session.revokedAt) return;

    await this.deps.sessionRepo.revoke(session.id, this.now().toISOString());
  }

  /** Resolves a tenant (by code at login, or by id on refresh) and enforces
   *  is_active + license state. SYSTEM tenants skip license checks entirely
   *  so a customer's expired/revoked license can never lock the vendor out
   *  of the admin portal that would renew it. */
  private async resolveActiveTenant(
    identifier: string,
    opts: { byId: boolean; allowExpired?: boolean } = { byId: false },
  ): Promise<ResolvedTenant> {
    const tenant = opts.byId
      ? await this.deps.tenantRepo.resolveTenantById(identifier)
      : await this.deps.tenantRepo.resolveTenantByCode(identifier);

    if (!tenant) {
      throw new DomainError('UNAUTHORIZED', 'Invalid pharmacy code, username, or password');
    }
    if (!tenant.isActive) {
      throw new DomainError('TENANT_DISABLED', 'This pharmacy account has been disabled. Contact support.');
    }
    if (tenant.isSystemTenant) {
      return tenant;
    }
    if (this.deps.licenseEnforcementDisabled) {
      return tenant;
    }

    const license = await this.deps.tenantRepo.getCurrentLicense(tenant.id);
    const state = evaluateLicense(license, this.now());
    const licenseSummary: LicenseSummary | undefined = license
      ? { planCode: license.planCode, planName: license.planName, expiresAt: license.expiresAt }
      : undefined;

    if (state.status === 'BLOCKED') {
      const messages: Record<typeof state.reason, string> = {
        NO_LICENSE: 'No license has been issued for this pharmacy. Contact support.',
        LICENSE_REVOKED: 'This pharmacy\'s license has been revoked. Contact support.',
        LICENSE_EXPIRED: 'This pharmacy\'s license has expired. Contact support to renew.',
        LICENSE_INVALID: 'This pharmacy\'s license record is invalid. Contact support.',
      };
      const blocked = new DomainError(state.reason, messages[state.reason]);
      // LICENSE_EXPIRED only: a revoked, missing or invalid licence stays fully blocked.
      if (opts.allowExpired && state.reason === 'LICENSE_EXPIRED') {
        return { ...tenant, ...(licenseSummary ? { license: licenseSummary } : {}), expiredBlock: blocked };
      }
      throw blocked;
    }

    if (state.status === 'GRACE') {
      return {
        ...tenant,
        ...(licenseSummary ? { license: licenseSummary } : {}),
        licenseWarning: {
          daysRemaining: state.daysRemaining,
          message: `Your license has expired. Renew within ${state.daysRemaining} day(s) to avoid service interruption.`,
        },
      };
    }

    return { ...tenant, ...(licenseSummary ? { license: licenseSummary } : {}) };
  }

  /** `retryAfterSeconds`, when known, is attached as `details` so the client can show a live
   *  countdown instead of a static message — see error-handler.ts's DomainError branch and
   *  LoginPage.tsx. Omitted (not 0) when the caller couldn't compute it, so the client falls
   *  back to the plain message rather than showing a misleading "0s left". */
  private alreadyLoggedIn(retryAfterSeconds?: number): DomainError {
    return new DomainError(
      'ALREADY_LOGGED_IN',
      'Already logged in on another device. Please log out there first, or ask your administrator to force a logout.',
      retryAfterSeconds != null ? { retryAfterSeconds } : undefined,
    );
  }

  /** No session row, no refresh token: the token is short-lived and unlocks only the
   *  subscription routes, so there is nothing to revoke and the one-active-login rule does not
   *  apply. */
  private issueRenewalOnly(user: AuthUser, tenant: ResolvedTenant): RenewalOnlyLoginResult {
    const sign = this.deps.tokenSigner.signRenewalToken;
    if (!sign) throw new DomainError('INTERNAL_ERROR', 'Renewal sessions are not supported by this token signer');
    const renewalToken = sign.call(this.deps.tokenSigner, {
      sub: user.id,
      tenantId: user.tenantId,
      shopId: user.shopId,
    });
    return {
      renewalOnly: true,
      renewalToken,
      expiresInSeconds: RENEWAL_ONLY_TTL_SECONDS,
      user: { id: user.id, username: user.username, displayName: user.displayName, roleName: user.roleName },
      tenant: { id: tenant.id, code: tenant.tenantCode, displayName: tenant.displayName },
      shop: { id: user.shopId },
      ...(tenant.license ? { license: tenant.license } : {}),
      message: tenant.expiredBlock?.message ?? "This pharmacy's license has expired.",
    };
  }

  private async createSessionForUser(
    user: AuthUser,
    tenant: ResolvedTenant,
    terminal: TerminalRecord | null,
    exclusive = false,
  ): Promise<LoginResult> {
    const now = this.now();
    const refreshToken = this.generateRefreshToken();
    const sessionId = this.generateId();
    const expiresAt = new Date(now.getTime() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);

    const record = {
      id: sessionId,
      userId: user.id,
      terminalId: terminal?.id ?? null,
      tokenHash: this.deps.hashRefreshToken(refreshToken),
      expiresAt: expiresAt.toISOString(),
      createdAt: now.toISOString(),
    };

    if (!exclusive) {
      await this.deps.sessionRepo.create(record);
    } else if (this.deps.sessionRepo.createExclusive) {
      // Atomic: the repository locks the user row, so two simultaneous logins serialize.
      const { created, retryAfterSeconds } = await this.deps.sessionRepo.createExclusive(record, {
        windowMs: ACTIVE_SESSION_WINDOW_MS,
        now: now.toISOString(),
      });
      if (!created) throw this.alreadyLoggedIn(retryAfterSeconds);
    } else {
      // Non-transactional fallback (in-memory repositories). A session is "in use" while
      // active within ACTIVE_SESSION_WINDOW_MS; older ones (crashed PC, closed tab) are
      // revoked so they stop holding the account.
      const active = await this.deps.sessionRepo.findActiveByUserId(user.id, now.toISOString());
      const elapsedMs = active.map((s) => now.getTime() - new Date(s.lastUsedAt ?? s.createdAt).getTime());
      const inUseElapsedMs = elapsedMs.filter((elapsed) => elapsed < ACTIVE_SESSION_WINDOW_MS);
      if (inUseElapsedMs.length > 0) {
        // Same "limiting factor is the freshest session" logic as the DB-backed path above.
        const minElapsedMs = Math.min(...inUseElapsedMs);
        const retryAfterSeconds = Math.max(1, Math.ceil((ACTIVE_SESSION_WINDOW_MS - minElapsedMs) / 1000));
        throw this.alreadyLoggedIn(retryAfterSeconds);
      }
      for (const stale of active) {
        await this.deps.sessionRepo.revoke(stale.id, now.toISOString());
      }
      await this.deps.sessionRepo.create(record);
    }

    const accessToken = this.deps.tokenSigner.signAccessToken({
      sub: user.id,
      tenantId: user.tenantId,
      shopId: user.shopId,
      roleId: user.roleId,
      roleName: user.roleName,
      permissions: user.permissions,
      sessionId,
      terminalId: terminal?.id ?? null,
    });

    return {
      accessToken,
      refreshToken,
      expiresInSeconds: ACCESS_TOKEN_TTL_SECONDS,
      user: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        roleName: user.roleName,
        permissions: user.permissions,
      },
      tenant: {
        id: tenant.id,
        code: tenant.tenantCode,
        displayName: tenant.displayName,
      },
      shop: {
        id: user.shopId,
      },
      terminal,
      ...(tenant.licenseWarning ? { licenseWarning: tenant.licenseWarning } : {}),
      ...(tenant.license ? { license: tenant.license } : {}),
    };
  }
}

export function hasPermission(permissions: string[], required: string): boolean {
  return permissions.includes('*') || permissions.includes(required);
}

/** Normalizes a vendor-issued pharmacy code to a stable lookup key. */
export function normalizeTenantCode(tenantCode: string): string {
  return tenantCode.trim().toUpperCase();
}

export interface AuthUser {
  id: string;
  tenantId: string;
  shopId: string;
  username: string;
  displayName: string;
  roleId: string;
  roleName: string;
  permissions: string[];
  isActive: boolean;
}

export interface SessionRecord {
  id: string;
  userId: string;
  terminalId: string | null;
  tokenHash: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface CreateSessionInput {
  id: string;
  userId: string;
  terminalId: string | null;
  tokenHash: string;
  expiresAt: string;
  createdAt: string;
}

export interface UserRepository {
  /** Looks up a user by username scoped to a single tenant (may span that
   *  tenant's shops). Throws if more than one shop in the tenant has a user
   *  with this username — see AMBIGUOUS_USER_SHOP in auth.service.ts. */
  findByUsernameInTenant(tenantId: string, username: string): Promise<AuthUser | null>;
  /** Looks up an active user by email across every tenant. `users.email` is globally
   *  unique (migration 027), so this never needs the AMBIGUOUS_USER_SHOP guard that
   *  findByUsernameInTenant has. `email` must already be normalized (trimmed/lowercased)
   *  by the caller — see normalizeTarget() in signup-verification.service.ts. */
  findByEmailGlobal(email: string): Promise<AuthUser | null>;
  findById(id: string): Promise<AuthUser | null>;
  getPasswordHash(userId: string): Promise<string | null>;
}

export interface TerminalRecord {
  id: string;
  name: string;
}

export interface TerminalRepository {
  /** The shop's default terminal — its oldest active one. Terminal identity is
   *  always derived from the authenticated user's shop; never from a literal
   *  id, which would stamp one tenant's sales with another tenant's terminal. */
  findDefaultTerminalForShop(shopId: string): Promise<TerminalRecord | null>;
}

export interface TenantRecord {
  id: string;
  tenantCode: string;
  displayName: string;
  isActive: boolean;
  isSystemTenant: boolean;
}

export interface TenantRepository {
  resolveTenantByCode(tenantCode: string): Promise<TenantRecord | null>;
  resolveTenantById(tenantId: string): Promise<TenantRecord | null>;
  getCurrentLicense(tenantId: string): Promise<CurrentLicenseRecord | null>;
}

export interface CurrentLicenseRecord {
  expiresAt: string;
  status: 'ACTIVE' | 'REVOKED';
  /** Null for a license issued outside the plan catalogue (the manual
   *  raw-date `issueLicense()` override path) — see migration 026. */
  planCode: string | null;
  planName: string | null;
}

export interface SessionRepository {
  create(session: CreateSessionInput): Promise<void>;
  findByTokenHash(tokenHash: string): Promise<SessionRecord | null>;
  /** Sessions of one user that are neither revoked nor past `expiresAt`. */
  findActiveByUserId(userId: string, now: string): Promise<SessionRecord[]>;
  revoke(sessionId: string, revokedAt: string): Promise<void>;
  touch(sessionId: string, lastUsedAt: string): Promise<void>;
  /**
   * Atomic one-active-login: in ONE transaction, lock the user, refuse (return false) when
   * any live session was used within `windowMs`, otherwise revoke the stale ones and insert
   * `session`. Implementations without transactions may omit it; the service then falls back
   * to a non-atomic check.
   */
  createExclusive?(
    session: CreateSessionInput,
    policy: { windowMs: number; now: string },
  ): Promise<{ created: boolean; retryAfterSeconds?: number }>;
}

export interface PasswordResetTokenRecord {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: string;
  usedAt: string | null;
  createdAt: string;
}

export interface CreatePasswordResetTokenInput {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: string;
  createdAt: string;
}

export interface PasswordResetTokenRepository {
  create(token: CreatePasswordResetTokenInput): Promise<void>;
  /** Reads the token row and holds it for the rest of the caller's transaction,
   *  so two concurrent redemptions of one token serialize instead of both
   *  passing the used_at check. */
  findByTokenHashForUpdate(tokenHash: string): Promise<PasswordResetTokenRecord | null>;
  markUsed(id: string, usedAt: string): Promise<void>;
  /** Issuing a new token invalidates the user's earlier unused ones. */
  invalidateUnusedForUser(userId: string, usedAt: string): Promise<void>;
}

/** The repositories that must participate in one transaction together. Handed
 *  out by TransactionRunner.run(), all backed by the same transaction-bound
 *  executor. */
export interface AuthUnitOfWork {
  users: UserRepository;
  sessions: SessionRepository;
  passwordResets: PasswordResetTokenRepository;
}

/** Lets this layer say "run these repository calls as one atomic unit" without
 *  knowing what the database is. The implementation (and every mention of
 *  MySQL, pools and transactions) lives in the server package — domain-core
 *  must never import a driver.
 *
 *  The caller owns the transaction boundary: repository methods and
 *  provisioning helpers invoked inside run() must never open one of their own,
 *  or work that is meant to commit together ends up split across transactions
 *  (e.g. a pharmacy provisioned successfully whose signup then failed). */
export interface TransactionRunner {
  run<T>(fn: (uow: AuthUnitOfWork) => Promise<T>): Promise<T>;
}

export interface TokenSigner {
  signAccessToken(payload: AccessTokenPayload): string;
  verifyAccessToken(token: string): AccessTokenPayload | null;
  /** Renewal-only tokens (expired licence) are signed with a key derived from, but different
   *  to, the access-token key, so verifyAccessToken() can never accept one. Optional so test
   *  fakes that never expire a licence need not implement them. */
  signRenewalToken?(payload: RenewalTokenPayload): string;
  verifyRenewalToken?(token: string): RenewalTokenPayload | null;
  /** Admin-login MFA challenge tokens: a third key, so neither verifyAccessToken() nor
   *  verifyRenewalToken() can ever accept one. Optional for the same reason as above. */
  signMfaToken?(payload: MfaTokenPayload): string;
  verifyMfaToken?(token: string): MfaTokenPayload | null;
}

/** Identifies one admin-login second-factor challenge. `jti` is the challenge row's id. */
export interface MfaTokenPayload {
  sub: string;
  tenantId: string;
  jti: string;
}

/** Returned instead of a LoginResult when the password is right but the account must still
 *  prove control of its email (vendor portal). No session row and no refresh token exist yet. */
export interface AdminMfaRequiredResult {
  mfaRequired: true;
  mfaToken: string;
  expiresInSeconds: number;
  maskedEmail: string;
}

/** The second-factor policy for vendor-portal accounts. Implemented in the server package
 *  (it needs the database and a mailer); domain-core only decides WHO is gated and WHEN. */
export interface AdminMfaPolicy {
  /** Emergency switch (ADMIN_OTP_DISABLED). When true the factor is skipped, and onBypassed()
   *  must leave an audit trail. */
  disabled: boolean;
  /** Creates the challenge for `user` and returns the token. Throws when the account cannot
   *  receive a code (no email), so no token is ever issued for it. */
  startChallenge(user: AuthUser, tenant: { id: string; code: string }): Promise<AdminMfaRequiredResult>;
  onBypassed?(user: AuthUser): Promise<void>;
}

/** What a renewal-only session can do is decided by the one route group that accepts it
 *  (/v1/subscription*); this payload deliberately carries no role or permission list. */
export interface RenewalTokenPayload {
  sub: string;
  tenantId: string;
  shopId: string;
}

export interface AccessTokenPayload {
  sub: string;
  tenantId: string;
  shopId: string;
  roleId: string;
  roleName: string;
  permissions: string[];
  sessionId: string;
  /** The terminal this session is bound to, resolved from the user's shop at
   *  login. Null only when the shop has no active terminal at all. */
  terminalId: string | null;
}

export interface LicenseWarning {
  daysRemaining: number;
  message: string;
}

/** Plan info shown in the app chrome (plan badge) — deliberately separate from
 *  LicenseWarning, which only exists in the GRACE state. This is present for
 *  VALID and GRACE alike; omitted only for a system tenant or when
 *  LICENSE_ENFORCEMENT_DISABLED skips the license lookup entirely. */
export interface LicenseSummary {
  planCode: string | null;
  planName: string | null;
  expiresAt: string;
}

/** Returned instead of a LoginResult when credentials are correct but the pharmacy's licence has
 *  expired and the user may renew it. No refresh token, no session row. */
export interface RenewalOnlyLoginResult {
  renewalOnly: true;
  renewalToken: string;
  expiresInSeconds: number;
  user: { id: string; username: string; displayName: string; roleName: string };
  tenant: { id: string; code: string; displayName: string };
  shop: { id: string };
  license?: LicenseSummary;
  message: string;
}

export interface LoginResult {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
  user: {
    id: string;
    username: string;
    displayName: string;
    roleName: string;
    permissions: string[];
  };
  tenant: {
    id: string;
    code: string;
    displayName: string;
  };
  shop: {
    id: string;
  };
  terminal: TerminalRecord | null;
  licenseWarning?: LicenseWarning;
  license?: LicenseSummary;
}

export interface RefreshResult {
  accessToken: string;
  expiresInSeconds: number;
}

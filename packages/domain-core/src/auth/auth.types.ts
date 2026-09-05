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
}

export interface SessionRepository {
  create(session: CreateSessionInput): Promise<void>;
  findByTokenHash(tokenHash: string): Promise<SessionRecord | null>;
  revoke(sessionId: string, revokedAt: string): Promise<void>;
  touch(sessionId: string, lastUsedAt: string): Promise<void>;
}

export interface TokenSigner {
  signAccessToken(payload: AccessTokenPayload): string;
  verifyAccessToken(token: string): AccessTokenPayload | null;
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
}

export interface RefreshResult {
  accessToken: string;
  expiresInSeconds: number;
}

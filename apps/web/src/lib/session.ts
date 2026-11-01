const ACCESS_KEY = 'pos.accessToken';
const REFRESH_KEY = 'pos.refreshToken';
const USER_KEY = 'pos.user';
const TENANT_KEY = 'pos.tenant';
const LICENSE_KEY = 'pos.license';
const RENEWAL_KEY = 'pos.renewalToken';

export interface StoredUser {
  id: string;
  username: string;
  displayName: string;
  roleName: string;
  permissions: string[];
}

export interface StoredTenant {
  id: string;
  code: string;
  displayName: string;
}

export interface StoredLicense {
  planCode: string | null;
  planName: string | null;
  expiresAt: string;
}

export function saveSession(
  accessToken: string,
  refreshToken: string,
  user: StoredUser,
  tenant?: StoredTenant,
  license?: StoredLicense,
): void {
  sessionStorage.setItem(ACCESS_KEY, accessToken);
  sessionStorage.setItem(REFRESH_KEY, refreshToken);
  sessionStorage.setItem(USER_KEY, JSON.stringify(user));
  if (tenant) {
    sessionStorage.setItem(TENANT_KEY, JSON.stringify(tenant));
  }
  if (license) {
    sessionStorage.setItem(LICENSE_KEY, JSON.stringify(license));
  } else {
    sessionStorage.removeItem(LICENSE_KEY);
  }
}

export function getStoredTenant(): StoredTenant | null {
  const raw = sessionStorage.getItem(TENANT_KEY);
  if (!raw) return null;
  return JSON.parse(raw) as StoredTenant;
}

export function getStoredLicense(): StoredLicense | null {
  const raw = sessionStorage.getItem(LICENSE_KEY);
  if (!raw) return null;
  return JSON.parse(raw) as StoredLicense;
}

export function getAccessToken(): string | null {
  return sessionStorage.getItem(ACCESS_KEY);
}

export function getRefreshToken(): string | null {
  return sessionStorage.getItem(REFRESH_KEY);
}

/** Replaces only the access token after a silent refresh — the stored user,
 *  tenant and refresh token stay exactly as login left them. */
export function setAccessToken(accessToken: string): void {
  sessionStorage.setItem(ACCESS_KEY, accessToken);
}

export function getStoredUser(): StoredUser | null {
  const raw = sessionStorage.getItem(USER_KEY);
  if (!raw) return null;
  return JSON.parse(raw) as StoredUser;
}

export function userHasPermission(permission: string): boolean {
  const permissions = getStoredUser()?.permissions ?? [];
  return permissions.includes('*') || permissions.includes(permission);
}

/** A renewal-only session (licence expired): one short-lived token that opens the Subscription
 *  screen and nothing else. Stored apart from the access token on purpose, so no other screen
 *  or the silent-refresh path ever picks it up. */
export function saveRenewalSession(
  renewalToken: string,
  user: { id: string; username: string; displayName: string; roleName: string },
  tenant: StoredTenant,
): void {
  clearSession();
  sessionStorage.setItem(RENEWAL_KEY, renewalToken);
  sessionStorage.setItem(USER_KEY, JSON.stringify({ ...user, permissions: [] }));
  sessionStorage.setItem(TENANT_KEY, JSON.stringify(tenant));
}

export function getRenewalToken(): string | null {
  return sessionStorage.getItem(RENEWAL_KEY);
}

export function clearSession(): void {
  sessionStorage.removeItem(RENEWAL_KEY);
  sessionStorage.removeItem(ACCESS_KEY);
  sessionStorage.removeItem(REFRESH_KEY);
  sessionStorage.removeItem(USER_KEY);
  sessionStorage.removeItem(TENANT_KEY);
  sessionStorage.removeItem(LICENSE_KEY);
}

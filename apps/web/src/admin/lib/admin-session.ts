const ACCESS_KEY = 'admin.accessToken';
const USER_KEY = 'admin.user';

export interface AdminUser {
  id: string;
  username: string;
  displayName: string;
  permissions: string[];
}

export function saveAdminSession(accessToken: string, user: AdminUser): void {
  sessionStorage.setItem(ACCESS_KEY, accessToken);
  sessionStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function getAdminToken(): string | null {
  return sessionStorage.getItem(ACCESS_KEY);
}

export function getAdminUser(): AdminUser | null {
  const raw = sessionStorage.getItem(USER_KEY);
  if (!raw) return null;
  return JSON.parse(raw) as AdminUser;
}

export function hasTenantManagePermission(): boolean {
  const permissions = getAdminUser()?.permissions ?? [];
  return permissions.includes('tenant.manage');
}

export function clearAdminSession(): void {
  sessionStorage.removeItem(ACCESS_KEY);
  sessionStorage.removeItem(USER_KEY);
}

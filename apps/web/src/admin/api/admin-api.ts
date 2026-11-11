import { apiRequest, apiRequestBlob, apiRequestPaged, type PageMeta } from '../../api/client.js';
import type { LoginResult, TerminalOverview, UserSeatOverview } from '../../api/pos-api.js';

export interface TenantSummary {
  id: string;
  tenantCode: string;
  displayName: string;
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  isActive: boolean;
  isSystemTenant: boolean;
  currentLicense: {
    id: string;
    expiresAt: string;
    status: 'ACTIVE' | 'REVOKED';
    planCode: string | null;
    pricePaise: number | null;
    paymentNote: string | null;
  } | null;
}

export interface LicensePlan {
  code: string;
  displayName: string;
  durationDays: number;
  pricePaise: number;
  renewable: boolean;
}

/** Returned instead of a LoginResult when the password is right but the emailed code is still
 *  needed. The server never issues an access token in this state. */
export interface AdminMfaRequired {
  mfaRequired: true;
  mfaToken: string;
  expiresInSeconds: number;
  maskedEmail: string;
}

export function isMfaRequired(result: LoginResult | AdminMfaRequired): result is AdminMfaRequired {
  return 'mfaRequired' in result && result.mfaRequired === true;
}

export function adminLogin(tenantCode: string, username: string, password: string) {
  return apiRequest<LoginResult | AdminMfaRequired>('/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify(tenantCode ? { tenantCode, username, password } : { username, password }),
  });
}

/** Emails (or re-emails) the sign-in code. The challenge token goes in the Authorization header. */
export function sendAdminOtp(mfaToken: string) {
  return apiRequest<{ maskedEmail: string; resendAfterSeconds: number }>('/v1/auth/admin-otp/send', {
    method: 'POST',
    token: mfaToken,
    body: JSON.stringify({}),
  });
}

export function verifyAdminOtp(mfaToken: string, code: string) {
  return apiRequest<LoginResult>('/v1/auth/admin-otp/verify', {
    method: 'POST',
    token: mfaToken,
    body: JSON.stringify({ code }),
  });
}

export function listTenants(token: string) {
  return apiRequest<TenantSummary[]>('/v1/admin/tenants', { token });
}

export function getTenant(token: string, tenantId: string) {
  return apiRequest<TenantSummary>(`/v1/admin/tenants/${tenantId}`, { token });
}

export function createTenant(
  token: string,
  input: {
    tenantCode: string;
    displayName: string;
    contactName?: string | null;
    contactPhone?: string | null;
    contactEmail?: string | null;
    adminUsername: string;
    adminPassword: string;
  },
) {
  return apiRequest<TenantSummary>('/v1/admin/tenants', {
    method: 'POST',
    token,
    body: JSON.stringify(input),
  });
}

export function setTenantActive(token: string, tenantId: string, isActive: boolean) {
  return apiRequest<TenantSummary>(`/v1/admin/tenants/${tenantId}`, {
    method: 'PATCH',
    token,
    body: JSON.stringify({ isActive }),
  });
}

export function issueLicense(token: string, tenantId: string, expiresAt: string, notes?: string) {
  return apiRequest<TenantSummary>(`/v1/admin/tenants/${tenantId}/license`, {
    method: 'POST',
    token,
    body: JSON.stringify({ expiresAt, notes }),
  });
}

export function revokeLicense(token: string, tenantId: string, licenseId: string) {
  return apiRequest<TenantSummary>(`/v1/admin/tenants/${tenantId}/licenses/${licenseId}/revoke`, {
    method: 'POST',
    token,
  });
}

export function listPlans(token: string) {
  return apiRequest<LicensePlan[]>('/v1/admin/plans', { token });
}

export function renewLicense(token: string, tenantId: string, planCode: string, paymentNote?: string) {
  return apiRequest<TenantSummary>(`/v1/admin/tenants/${tenantId}/renew`, {
    method: 'POST',
    token,
    body: JSON.stringify({ planCode, paymentNote }),
  });
}

export type RenewalRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';

export interface RenewalRequest {
  id: string;
  tenantId: string;
  tenantCode: string;
  tenantName: string;
  planCode: string;
  amountPaise: number;
  paymentReference: string;
  hasProof: boolean;
  status: RenewalRequestStatus;
  rejectReason: string | null;
  licenseId: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export function listRenewalRequests(token: string, status?: RenewalRequestStatus) {
  const query = status ? `?status=${status}` : '';
  return apiRequest<{ items: RenewalRequest[]; pendingCount: number }>(`/v1/admin/renewal-requests${query}`, { token });
}

/** The payment screenshot, fetched with the portal's Bearer token (an <img>/<a> can't send it). */
export function fetchRenewalProof(token: string, requestId: string) {
  return apiRequestBlob(`/v1/admin/renewal-requests/${requestId}/proof`, token);
}

export function approveRenewalRequest(token: string, requestId: string) {
  return apiRequest<{ tenantId: string; licenseId: string }>(`/v1/admin/renewal-requests/${requestId}/approve`, {
    method: 'POST',
    token,
    body: JSON.stringify({}),
  });
}

export function rejectRenewalRequest(token: string, requestId: string, reason: string) {
  return apiRequest<{ id: string }>(`/v1/admin/renewal-requests/${requestId}/reject`, {
    method: 'POST',
    token,
    body: JSON.stringify({ reason }),
  });
}

export interface TenantUser {
  id: string;
  shopId: string;
  shopName: string;
  username: string;
  displayName: string;
  roleId: string;
  roleName: string;
  isActive: boolean;
  email: string | null;
  phone: string | null;
  createdAt: string;
}

/** Roles a vendor admin may assign when creating a pharmacy user — mirrors the server-side
 *  allow-list in assignable-roles.ts (ASSIGNABLE_SHOP_ROLE_IDS, shared with the pharmacy's
 *  own self-service path). Keep in sync; the server is the actual enforcement point, this
 *  only drives the picker. */
export const ASSIGNABLE_TENANT_USER_ROLES: Array<{ id: string; label: string }> = [
  { id: 'role-cashier', label: 'Cashier' },
  { id: 'role-inventory-manager', label: 'Inventory Manager' },
];

export function listTenantUsers(token: string, tenantId: string) {
  return apiRequest<TenantUser[]>(`/v1/admin/tenants/${tenantId}/users`, { token });
}

export function createTenantUser(
  token: string,
  tenantId: string,
  input: {
    shopId: string;
    username: string;
    displayName: string;
    password: string;
    roleId: string;
    email?: string | null;
    phone?: string | null;
  },
) {
  return apiRequest<TenantUser>(`/v1/admin/tenants/${tenantId}/users`, {
    method: 'POST',
    token,
    body: JSON.stringify(input),
  });
}

export function resetTenantUserPassword(token: string, tenantId: string, userId: string, newPassword: string) {
  return apiRequest<{ newPassword: string }>(`/v1/admin/tenants/${tenantId}/users/${userId}/reset-password`, {
    method: 'POST',
    token,
    body: JSON.stringify({ newPassword }),
  });
}

export interface TenantSale {
  id: string;
  shopId: string;
  shopName: string;
  invoiceNumber: string;
  status: string;
  totalPaise: number;
  createdAt: string;
}

export interface TenantPurchaseInvoice {
  id: string;
  shopId: string;
  shopName: string;
  billNo: string;
  billDate: string;
  supplierName: string;
  status: string;
  grandTotalPaise: number;
  createdAt: string;
}

export interface TenantActivityEntry {
  id: string;
  shopId: string;
  shopName: string;
  userId: string | null;
  userDisplayName: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  metadata: unknown | null;
  createdAt: string;
}

export function listTenantSales(token: string, tenantId: string, page = 1, pageSize = 20) {
  return apiRequestPaged<TenantSale[]>(
    `/v1/admin/tenants/${tenantId}/sales?page=${page}&pageSize=${pageSize}`,
    { token },
  );
}

export function listTenantPurchaseInvoices(token: string, tenantId: string, page = 1, pageSize = 20) {
  return apiRequestPaged<TenantPurchaseInvoice[]>(
    `/v1/admin/tenants/${tenantId}/purchase-invoices?page=${page}&pageSize=${pageSize}`,
    { token },
  );
}

export function listTenantActivity(token: string, tenantId: string, page = 1, pageSize = 20) {
  return apiRequestPaged<TenantActivityEntry[]>(
    `/v1/admin/tenants/${tenantId}/activity?page=${page}&pageSize=${pageSize}`,
    { token },
  );
}

export type { PageMeta };

export type { TerminalOverview };

export function getTenantTerminals(token: string, tenantId: string) {
  return apiRequest<TerminalOverview>(`/v1/admin/tenants/${tenantId}/terminals`, { token });
}

export function setTerminalEntitlement(token: string, tenantId: string, extraTerminals: number) {
  return apiRequest<TerminalOverview>(`/v1/admin/tenants/${tenantId}/terminal-entitlement`, {
    method: 'PATCH',
    token,
    body: JSON.stringify({ extraTerminals }),
  });
}

export function revokeTenantTerminal(token: string, tenantId: string, terminalId: string) {
  return apiRequest<TerminalOverview>(`/v1/admin/tenants/${tenantId}/terminals/${terminalId}/revoke`, {
    method: 'POST',
    token,
  });
}

export type { UserSeatOverview };

export function getTenantUserSeats(token: string, tenantId: string) {
  return apiRequest<UserSeatOverview>(`/v1/admin/tenants/${tenantId}/user-seats`, { token });
}

export function setTenantUserSeats(token: string, tenantId: string, extraUserSeats: number) {
  return apiRequest<UserSeatOverview>(`/v1/admin/tenants/${tenantId}/user-seats`, {
    method: 'PATCH',
    token,
    body: JSON.stringify({ extraUserSeats }),
  });
}

export type NotificationState = 'not_configured' | 'disabled' | 'sandbox' | 'live';

export interface NotificationChannelStatus {
  /** True when usable credentials exist (saved in the portal or in the server environment). */
  configured: boolean;
  source: 'database' | 'environment' | 'none';
  enabled: boolean;
  mode: 'sandbox' | 'live';
  state: NotificationState;
}

export interface NotificationSettingsView {
  settings: Record<string, boolean | 'sandbox' | 'live'>;
  status: {
    /** The NOTIFY_MODE kill switch from the server environment. */
    globalMode: 'sandbox' | 'live';
    email: NotificationChannelStatus;
    whatsapp: NotificationChannelStatus;
  };
}

export function getNotificationSettings(token: string) {
  return apiRequest<NotificationSettingsView>('/v1/admin/notification-settings', { token });
}

export function updateNotificationSettings(
  token: string,
  settings: Record<string, boolean | 'sandbox' | 'live'>,
) {
  return apiRequest<NotificationSettingsView>('/v1/admin/notification-settings', {
    method: 'PATCH',
    token,
    body: JSON.stringify({ settings }),
  });
}

export function sendTestNotification(token: string, channel: 'email' | 'whatsapp', target: string) {
  return apiRequest<{ sent: boolean; reason: string | null }>('/v1/admin/notification-settings/test', {
    method: 'POST',
    token,
    body: JSON.stringify({ channel, target }),
  });
}

export type CredentialSource = 'database' | 'environment' | 'none';

export interface CredentialFieldView {
  secret: boolean;
  required: boolean;
  /** Plain fields only. A secret is never returned — only `configured`. */
  value: string | null;
  configured: boolean;
}

export interface CredentialProviderView {
  source: CredentialSource;
  databaseComplete: boolean;
  fields: Record<string, CredentialFieldView>;
}

export interface CredentialsView {
  encryptionConfigured: boolean;
  email: CredentialProviderView;
  whatsapp: CredentialProviderView;
}

export function getNotificationCredentials(token: string) {
  return apiRequest<CredentialsView>('/v1/admin/notification-credentials', { token });
}

/** An empty or omitted secret keeps the stored one; an empty plain field clears it. */
export function saveNotificationCredentials(
  token: string,
  provider: 'email' | 'whatsapp',
  fields: Record<string, string | number | boolean | null>,
) {
  return apiRequest<CredentialsView>(`/v1/admin/notification-credentials/${provider}`, {
    method: 'PUT',
    token,
    body: JSON.stringify({ fields }),
  });
}

export function clearNotificationCredentials(token: string, provider: 'email' | 'whatsapp') {
  return apiRequest<CredentialsView>(`/v1/admin/notification-credentials/${provider}`, {
    method: 'DELETE',
    token,
  });
}

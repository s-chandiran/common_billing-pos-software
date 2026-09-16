import { apiRequest } from '../../api/client.js';
import type { LoginResult } from '../../api/pos-api.js';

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

export function adminLogin(tenantCode: string, username: string, password: string) {
  return apiRequest<LoginResult>('/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify(tenantCode ? { tenantCode, username, password } : { username, password }),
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

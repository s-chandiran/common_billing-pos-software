import type { CurrentLicenseRecord, TenantRecord, TenantRepository } from '@retail-pos/domain-core';
import { normalizeTenantCode } from '@retail-pos/domain-core';
import type { DbClient } from '../connection.js';

interface TenantRow {
  id: string;
  tenant_code: string;
  display_name: string;
  is_active: number;
  is_system_tenant: number;
}

function toTenantRecord(row: TenantRow): TenantRecord {
  return {
    id: row.id,
    tenantCode: row.tenant_code,
    displayName: row.display_name,
    isActive: row.is_active === 1,
    isSystemTenant: row.is_system_tenant === 1,
  };
}

export class SqlTenantRepository implements TenantRepository {
  constructor(private readonly db: DbClient) {}

  async resolveTenantByCode(tenantCode: string): Promise<TenantRecord | null> {
    const row = await this.db.get<TenantRow>(
      'SELECT id, tenant_code, display_name, is_active, is_system_tenant FROM tenants WHERE tenant_code = ?',
      normalizeTenantCode(tenantCode),
    );
    return row ? toTenantRecord(row) : null;
  }

  async resolveTenantById(tenantId: string): Promise<TenantRecord | null> {
    const row = await this.db.get<TenantRow>(
      'SELECT id, tenant_code, display_name, is_active, is_system_tenant FROM tenants WHERE id = ?',
      tenantId,
    );
    return row ? toTenantRecord(row) : null;
  }

  async getCurrentLicense(tenantId: string): Promise<CurrentLicenseRecord | null> {
    const row = await this.db.get<{ expires_at: string; status: 'ACTIVE' | 'REVOKED' }>(
      `SELECT expires_at, status FROM licenses
       WHERE tenant_id = ?
       ORDER BY issued_at DESC, created_at DESC, id DESC
       LIMIT 1`,
      tenantId,
    );
    if (!row) return null;
    return { expiresAt: row.expires_at, status: row.status };
  }
}

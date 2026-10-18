import { useEffect, useState } from 'react';
import { listTenants, type TenantSummary } from '../api/admin-api.js';
import { getAdminToken } from '../lib/admin-session.js';
import { ApiError } from '../../api/client.js';

interface TenantListPageProps {
  onSelectTenant: (tenantId: string) => void;
  onCreateTenant: () => void;
}

function licenseLabel(tenant: TenantSummary): string {
  if (!tenant.currentLicense) return 'No license';
  if (tenant.currentLicense.status === 'REVOKED') return 'Revoked';
  const expires = new Date(tenant.currentLicense.expiresAt);
  return `${expires <= new Date() ? 'Expired' : 'Active'} — expires ${expires.toLocaleDateString()}`;
}

export function TenantListPage({ onSelectTenant, onCreateTenant }: TenantListPageProps) {
  const [tenants, setTenants] = useState<TenantSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const token = getAdminToken();
    if (!token) return;
    listTenants(token)
      .then(setTenants)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load tenants'))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div style={{ padding: 24 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <h1 style={{ margin: 0, fontSize: 20 }}>Tenants</h1>
        <button type="button" onClick={onCreateTenant} style={{ padding: '8px 14px', borderRadius: 8, border: 'none', background: '#0f172a', color: '#fff' }}>
          + New tenant
        </button>
      </div>

      {loading ? <p>Loading…</p> : null}
      {error ? <p style={{ color: '#b91c1c' }}>{error}</p> : null}

      <div className="table-wrap">
        <table className="admin-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>
              <th style={{ padding: 8 }}>Pharmacy</th>
              <th style={{ padding: 8 }}>Contact</th>
              <th style={{ padding: 8 }}>Email</th>
              <th style={{ padding: 8 }}>Code</th>
              <th style={{ padding: 8 }}>Status</th>
              <th style={{ padding: 8 }}>License</th>
            </tr>
          </thead>
          <tbody>
            {tenants
              .filter((t) => !t.isSystemTenant)
              .map((t) => (
                <tr key={t.id} onClick={() => onSelectTenant(t.id)} style={{ cursor: 'pointer', borderBottom: '1px solid #f1f5f9' }}>
                  <td style={{ padding: 8 }} data-label="Pharmacy">{t.displayName}</td>
                  <td style={{ padding: 8 }} data-label="Contact">{t.contactName || '—'}</td>
                  <td style={{ padding: 8 }} data-label="Email">{t.contactEmail || '—'}</td>
                  <td style={{ padding: 8 }} data-label="Code">{t.tenantCode}</td>
                  <td style={{ padding: 8 }} data-label="Status">{t.isActive ? 'Active' : 'Disabled'}</td>
                  <td style={{ padding: 8 }} data-label="License">{licenseLabel(t)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

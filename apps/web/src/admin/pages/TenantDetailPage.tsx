import { useEffect, useState } from 'react';
import { getTenant, issueLicense, revokeLicense, setTenantActive, type TenantSummary } from '../api/admin-api.js';
import { getAdminToken } from '../lib/admin-session.js';
import { ApiError } from '../../api/client.js';

interface TenantDetailPageProps {
  tenantId: string;
  onBack: () => void;
  onRenew: (tenantId: string) => void;
}

function oneYearFromNow(): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() + 1);
  return d.toISOString();
}

export function TenantDetailPage({ tenantId, onBack, onRenew }: TenantDetailPageProps) {
  const [tenant, setTenant] = useState<TenantSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function load() {
    const token = getAdminToken();
    if (!token) return;
    getTenant(token, tenantId)
      .then(setTenant)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load tenant'));
  }

  useEffect(load, [tenantId]);

  async function run(action: () => Promise<TenantSummary>) {
    setError(null);
    setBusy(true);
    try {
      setTenant(await action());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Action failed');
    } finally {
      setBusy(false);
    }
  }

  if (!tenant) {
    return (
      <div style={{ padding: 24 }}>
        {error ? <p style={{ color: '#b91c1c' }}>{error}</p> : <p>Loading…</p>}
        <button type="button" onClick={onBack}>Back</button>
      </div>
    );
  }

  const token = getAdminToken()!;

  return (
    <div style={{ padding: 24, maxWidth: 560 }}>
      <button type="button" onClick={onBack} style={{ marginBottom: 16 }}>← Back to tenants</button>
      <h1 style={{ fontSize: 20 }}>{tenant.displayName}</h1>
      <p style={{ color: '#64748b' }}>Pharmacy Code: {tenant.tenantCode}</p>
      <p>Status: {tenant.isActive ? 'Active' : 'Disabled'}</p>

      <h2 style={{ fontSize: 16 }}>Current license</h2>
      {tenant.currentLicense ? (
        <p>
          {tenant.currentLicense.status} — expires {new Date(tenant.currentLicense.expiresAt).toLocaleString()}
          {tenant.currentLicense.planCode ? ` (${tenant.currentLicense.planCode})` : ''}
        </p>
      ) : (
        <p>No license issued yet.</p>
      )}

      {error ? <p style={{ color: '#b91c1c' }}>{error}</p> : null}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 16 }}>
        <button
          type="button"
          disabled={busy}
          onClick={() => onRenew(tenant.id)}
          style={{ padding: '8px 14px', borderRadius: 8, border: 'none', background: '#0f172a', color: '#fff' }}
        >
          Renew license
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => run(() => issueLicense(token, tenant.id, oneYearFromNow(), 'Manual override via admin portal'))}
          style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff' }}
          title="Support use only — bypasses the plan catalogue and does not record a plan or price"
        >
          Manual override (1 year)
        </button>
        {tenant.currentLicense && tenant.currentLicense.status === 'ACTIVE' ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => run(() => revokeLicense(token, tenant.id, tenant.currentLicense!.id))}
            style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff' }}
          >
            Revoke current license
          </button>
        ) : null}
        <button
          type="button"
          disabled={busy}
          onClick={() => run(() => setTenantActive(token, tenant.id, !tenant.isActive))}
          style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff' }}
        >
          {tenant.isActive ? 'Disable tenant' : 'Enable tenant'}
        </button>
      </div>
    </div>
  );
}

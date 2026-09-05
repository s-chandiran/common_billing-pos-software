import { useState, type FormEvent } from 'react';
import { createTenant } from '../api/admin-api.js';
import { getAdminToken } from '../lib/admin-session.js';
import { ApiError } from '../../api/client.js';

interface CreateTenantPageProps {
  onCreated: (tenantId: string) => void;
  onCancel: () => void;
}

function oneYearFromNow(): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() + 1);
  return d.toISOString();
}

export function CreateTenantPage({ onCreated, onCancel }: CreateTenantPageProps) {
  const [tenantCode, setTenantCode] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [contactName, setContactName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [adminUsername, setAdminUsername] = useState('admin');
  const [adminPassword, setAdminPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const token = getAdminToken();
    if (!token) return;
    setLoading(true);
    try {
      const tenant = await createTenant(token, {
        tenantCode,
        displayName,
        contactName: contactName || null,
        contactPhone: contactPhone || null,
        contactEmail: contactEmail || null,
        adminUsername,
        adminPassword,
        licenseExpiresAt: oneYearFromNow(),
      });
      onCreated(tenant.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create tenant');
    } finally {
      setLoading(false);
    }
  }

  function field(label: string, value: string, setValue: (v: string) => void, type = 'text') {
    return (
      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
        {label}
        <input type={type} value={value} onChange={(e) => setValue(e.target.value)} disabled={loading} />
      </label>
    );
  }

  return (
    <div style={{ padding: 24, maxWidth: 480 }}>
      <h1 style={{ fontSize: 20 }}>New tenant</h1>
      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {field('Pharmacy Code (e.g. APOLLO001)', tenantCode, setTenantCode)}
        {field('Pharmacy Name', displayName, setDisplayName)}
        {field('Contact Name', contactName, setContactName)}
        {field('Contact Phone', contactPhone, setContactPhone)}
        {field('Contact Email', contactEmail, setContactEmail, 'email')}
        {field('Admin Username', adminUsername, setAdminUsername)}
        {field('Admin Password', adminPassword, setAdminPassword, 'password')}

        {error ? <p style={{ color: '#b91c1c', fontSize: 13 }}>{error}</p> : null}

        <div style={{ display: 'flex', gap: 8 }}>
          <button type="submit" disabled={loading} style={{ padding: '8px 14px', borderRadius: 8, border: 'none', background: '#0f172a', color: '#fff' }}>
            {loading ? 'Creating…' : 'Create tenant'}
          </button>
          <button type="button" onClick={onCancel} disabled={loading} style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff' }}>
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}

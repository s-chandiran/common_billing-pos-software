import { useState, type FormEvent } from 'react';
import { adminLogin } from '../api/admin-api.js';
import { ApiError } from '../../api/client.js';
import { saveAdminSession } from '../lib/admin-session.js';

interface AdminLoginPageProps {
  onLoggedIn: () => void;
}

export function AdminLoginPage({ onLoggedIn }: AdminLoginPageProps) {
  // Same rule as the POS login: no credential — not even the username or the SYSTEM
  // tenant code — is prefilled in a production bundle. This form is the front door to
  // every tenant, so naming its account for a visitor is a gift.
  const [tenantCode, setTenantCode] = useState(import.meta.env.DEV ? 'SYSTEM' : '');
  const [username, setUsername] = useState(import.meta.env.DEV ? 'vendor-admin' : '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const result = await adminLogin(tenantCode, username, password);
      if (!result.user.permissions.includes('tenant.manage')) {
        setError('You do not have access to the Vendor Admin Portal');
        return;
      }
      saveAdminSession(result.accessToken, {
        id: result.user.id,
        username: result.user.username,
        displayName: result.user.displayName,
        permissions: result.user.permissions,
      });
      onLoggedIn();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Login failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ display: 'flex', minHeight: '100vh', alignItems: 'center', justifyContent: 'center', background: '#0f172a' }}>
      <form
        onSubmit={handleSubmit}
        style={{ background: '#fff', padding: 32, borderRadius: 12, width: 320, display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        <h1 style={{ margin: 0, fontSize: 20 }}>SRP Web Solutions</h1>
        <p style={{ margin: 0, color: '#64748b', fontSize: 13 }}>Manage tenants and licenses</p>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
          Pharmacy Code
          <input value={tenantCode} onChange={(e) => setTenantCode(e.target.value)} disabled={loading} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
          Username
          <input value={username} onChange={(e) => setUsername(e.target.value)} disabled={loading} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
          Password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} disabled={loading} />
        </label>

        {error ? <p style={{ color: '#b91c1c', fontSize: 13, margin: 0 }}>{error}</p> : null}

        <button type="submit" disabled={loading} style={{ padding: '10px 12px', borderRadius: 8, border: 'none', background: '#0f172a', color: '#fff' }}>
          {loading ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}

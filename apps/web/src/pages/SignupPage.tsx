import { useRef, useState, type FormEvent } from 'react';
import { signup } from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { saveSession } from '../lib/session.js';

interface SignupPageProps {
  onSignedUp: (licenseWarning?: { daysRemaining: number; message: string }) => void;
  onBackToLogin: () => void;
}

export function SignupPage({ onSignedUp, onBackToLogin }: SignupPageProps) {
  const [tenantCode, setTenantCode] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [adminUsername, setAdminUsername] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const tenantCodeRef = useRef<HTMLInputElement>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const result = await signup({
        tenantCode,
        displayName,
        adminUsername,
        adminPassword,
        contactPhone: contactPhone || undefined,
        contactEmail: contactEmail || undefined,
      });
      saveSession(
        result.accessToken,
        result.refreshToken,
        {
          id: result.user.id,
          username: result.user.username,
          displayName: result.user.displayName,
          roleName: result.user.roleName,
          permissions: result.user.permissions,
        },
        { id: result.tenant.id, code: result.tenant.code, displayName: result.tenant.displayName },
        result.license,
      );
      onSignedUp(result.licenseWarning);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Signup failed');
      // A duplicate Pharmacy Code is the one error the user fixes by editing
      // this specific field, so put the cursor there instead of leaving them
      // to find it from the message alone.
      if (err instanceof ApiError && err.code === 'CONFLICT') {
        tenantCodeRef.current?.focus();
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="login-shell">
      <form className="login-card" onSubmit={handleSubmit}>
        <div className="brand">
          <span className="brand-mark">Rx</span>
          <div>
            <h1>SRP Web Solutions</h1>
            <p>Start your 14-day free trial</p>
          </div>
        </div>

        <label>
          Pharmacy Code
          <input
            ref={tenantCodeRef}
            value={tenantCode}
            onChange={(e) => setTenantCode(e.target.value)}
            placeholder="e.g. MYPHARMACY"
            autoComplete="off"
            disabled={loading}
            required
          />
        </label>

        <label>
          Pharmacy Name
          <input
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            autoComplete="organization"
            disabled={loading}
            required
          />
        </label>

        <label>
          Admin Username
          <input
            value={adminUsername}
            onChange={(e) => setAdminUsername(e.target.value)}
            autoComplete="username"
            disabled={loading}
            required
          />
        </label>

        {/* minLength mirrors newPasswordSchema (min 8) in shared-validation. Client-side
            hint only — the API re-validates and is the real gate. */}
        <label>
          Admin Password
          <input
            type="password"
            value={adminPassword}
            onChange={(e) => setAdminPassword(e.target.value)}
            autoComplete="new-password"
            disabled={loading}
            required
            minLength={8}
          />
        </label>

        <label>
          Contact Phone (optional)
          <input
            value={contactPhone}
            onChange={(e) => setContactPhone(e.target.value)}
            autoComplete="tel"
            disabled={loading}
          />
        </label>

        <label>
          Contact Email (optional)
          <input
            type="email"
            value={contactEmail}
            onChange={(e) => setContactEmail(e.target.value)}
            autoComplete="email"
            disabled={loading}
          />
        </label>

        {error ? <p className="error">{error}</p> : null}

        <button type="submit" disabled={loading}>
          {loading ? 'Creating pharmacy…' : 'Start free trial'}
        </button>

        <p>
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              onBackToLogin();
            }}
          >
            Already have an account? Sign in
          </a>
        </p>
      </form>
    </div>
  );
}

import { useState, type FormEvent } from 'react';
import { login } from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { saveSession } from '../lib/session.js';

interface LoginPageProps {
  onLoggedIn: (licenseWarning?: { daysRemaining: number; message: string }) => void;
  onSignUp: () => void;
  /** Set when the previous session ended on its own (refresh failed) rather
   *  than by the operator logging out, so the form can say why they are here. */
  sessionExpired?: boolean;
}

export function LoginPage({ onLoggedIn, onSignUp, sessionExpired = false }: LoginPageProps) {
  // Never prefill credentials outside a dev build: these strings ship inside the
  // production bundle, and the seeded account they name exists on every install.
  // import.meta.env.DEV is false in anything Vite builds for production.
  const [tenantCode, setTenantCode] = useState('');
  const [username, setUsername] = useState(import.meta.env.DEV ? 'admin' : '');
  const [password, setPassword] = useState(import.meta.env.DEV ? 'admin123' : '');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const result = await login(tenantCode, username, password);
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
      onLoggedIn(result.licenseWarning);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Login failed');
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
            <p>Pharmacy counter sign-in</p>
          </div>
        </div>

        {sessionExpired ? (
          <p className="session-expired-note">Your session expired. Please sign in again.</p>
        ) : null}

        <label>
          Pharmacy Code
          <input
            value={tenantCode}
            onChange={(e) => setTenantCode(e.target.value)}
            placeholder="Leave blank for the default pharmacy"
            autoComplete="off"
            disabled={loading}
          />
        </label>

        <label>
          Username
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            disabled={loading}
          />
        </label>

        <label>
          Password
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            disabled={loading}
          />
        </label>

        {error ? <p className="error">{error}</p> : null}

        <button type="submit" disabled={loading}>
          {loading ? 'Signing in…' : 'Sign in'}
        </button>

        <p>
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              onSignUp();
            }}
          >
            New pharmacy? Start your 14-day free trial
          </a>
        </p>
      </form>
    </div>
  );
}

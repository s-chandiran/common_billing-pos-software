import { useEffect, useState, type FormEvent } from 'react';
import { adminLogin, isMfaRequired, sendAdminOtp, verifyAdminOtp } from '../api/admin-api.js';
import { ApiError } from '../../api/client.js';
import { saveAdminSession } from '../lib/admin-session.js';
import type { LoginResult } from '../../api/pos-api.js';

interface AdminLoginPageProps {
  onLoggedIn: () => void;
}

interface Challenge {
  token: string;
  maskedEmail: string;
}

export function AdminLoginPage({ onLoggedIn }: AdminLoginPageProps) {
  // Same rule as the POS login: no credential — not even the username or the SYSTEM
  // tenant code — is prefilled in a production bundle. This form is the front door to
  // every tenant, so naming its account for a visitor is a gift.
  const [tenantCode, setTenantCode] = useState(import.meta.env.DEV ? 'SYSTEM' : '');
  const [username, setUsername] = useState(import.meta.env.DEV ? 'vendor-admin' : '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Second step: the code emailed to the account's registered address. The password step alone
  // never yields a session — the server issues no access token until this code is verified.
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [code, setCode] = useState('');
  const [resendIn, setResendIn] = useState(0);

  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = window.setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [resendIn]);

  function finish(result: LoginResult): void {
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
  }

  function restart(message: string): void {
    setChallenge(null);
    setCode('');
    setResendIn(0);
    setNotice(null);
    setPassword('');
    setError(message);
  }

  async function requestCode(token: string): Promise<void> {
    try {
      const sent = await sendAdminOtp(token);
      setResendIn(sent.resendAfterSeconds);
      setNotice(`We emailed a 6-digit code to ${sent.maskedEmail}. It expires in 10 minutes.`);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHORIZED') {
        restart(err.message);
        return;
      }
      if (err instanceof ApiError && err.code === 'TOO_MANY_ATTEMPTS') {
        const wait = err.details?.retryAfterSeconds;
        if (typeof wait === 'number') setResendIn(wait);
      }
      setError(err instanceof ApiError ? err.message : 'Could not send the code');
    }
  }

  async function handlePasswordSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    // A blank code would resolve to the DEFAULT pharmacy (no vendor access) — ask for the code instead.
    if (!tenantCode.trim()) {
      setError('Enter the Pharmacy Code.');
      return;
    }
    setLoading(true);
    try {
      const result = await adminLogin(tenantCode.trim(), username, password);
      if (isMfaRequired(result)) {
        setPassword('');
        setChallenge({ token: result.mfaToken, maskedEmail: result.maskedEmail });
        setCode('');
        await requestCode(result.mfaToken);
        return;
      }
      finish(result);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Login failed');
    } finally {
      setLoading(false);
    }
  }

  async function handleCodeSubmit(event: FormEvent) {
    event.preventDefault();
    if (!challenge) return;
    setError(null);
    setLoading(true);
    try {
      finish(await verifyAdminOtp(challenge.token, code));
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHORIZED') {
        restart(err.message);
      } else {
        setError(err instanceof ApiError ? err.message : 'Verification failed');
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleResend() {
    if (!challenge || resendIn > 0) return;
    setError(null);
    setLoading(true);
    try {
      await requestCode(challenge.token);
    } finally {
      setLoading(false);
    }
  }

  const cardStyle = {
    background: '#fff',
    padding: 32,
    borderRadius: 12,
    width: 320,
    display: 'flex',
    flexDirection: 'column' as const,
    gap: 12,
  };
  const buttonStyle = { padding: '10px 12px', borderRadius: 8, border: 'none', background: '#0f172a', color: '#fff' };

  if (challenge) {
    return (
      <div style={{ display: 'flex', minHeight: '100vh', alignItems: 'center', justifyContent: 'center', background: '#0f172a' }}>
        <form onSubmit={handleCodeSubmit} style={cardStyle}>
          <h1 style={{ margin: 0, fontSize: 20 }}>Check your email</h1>
          <p style={{ margin: 0, color: '#64748b', fontSize: 13 }}>
            Enter the 6-digit code sent to {challenge.maskedEmail}.
          </p>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            Sign-in code
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              disabled={loading}
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              maxLength={6}
              style={{ letterSpacing: 4, fontSize: 18 }}
            />
          </label>

          {notice ? <p style={{ color: '#475569', fontSize: 13, margin: 0 }}>{notice}</p> : null}
          {error ? <p style={{ color: '#b91c1c', fontSize: 13, margin: 0 }}>{error}</p> : null}

          <button type="submit" disabled={loading || code.length !== 6} style={buttonStyle}>
            {loading ? 'Verifying…' : 'Verify and sign in'}
          </button>
          <button
            type="button"
            onClick={handleResend}
            disabled={loading || resendIn > 0}
            style={{ background: 'none', border: 'none', color: '#0f172a', fontSize: 13, cursor: 'pointer' }}
          >
            {resendIn > 0 ? `Resend code in ${resendIn}s` : 'Resend code'}
          </button>
          <button
            type="button"
            onClick={() => restart('')}
            disabled={loading}
            style={{ background: 'none', border: 'none', color: '#64748b', fontSize: 13, cursor: 'pointer' }}
          >
            Start over
          </button>
        </form>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', minHeight: '100vh', alignItems: 'center', justifyContent: 'center', background: '#0f172a' }}>
      <form onSubmit={handlePasswordSubmit} style={cardStyle}>
        <h1 style={{ margin: 0, fontSize: 20 }}>SRP Web Solutions</h1>
        <p style={{ margin: 0, color: '#64748b', fontSize: 13 }}>Manage tenants and licenses</p>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
          Pharmacy Code
          <input
            value={tenantCode}
            onChange={(e) => setTenantCode(e.target.value)}
            placeholder="Enter Pharmacy Code"
            autoCapitalize="characters"
            required
            disabled={loading}
          />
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

        <button type="submit" disabled={loading} style={buttonStyle}>
          {loading ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}

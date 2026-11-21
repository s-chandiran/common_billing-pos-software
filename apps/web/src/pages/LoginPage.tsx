import { useEffect, useState, type FormEvent } from 'react';
import { confirmForgotPassword, login, loginWithEmail, lookupForgotContact, sendForgotCode } from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { saveRenewalSession, saveSession } from '../lib/session.js';

interface LoginPageProps {
  onLoggedIn: (licenseWarning?: { daysRemaining: number; message: string }) => void;
  /** Correct credentials, expired licence: go to the renewal-only Subscription screen. */
  onRenewalOnly: () => void;
  onSignUp: () => void;
  /** Set when the previous session ended on its own (refresh failed) rather
   *  than by the operator logging out, so the form can say why they are here. */
  sessionExpired?: boolean;
}

export function LoginPage({ onLoggedIn, onRenewalOnly, onSignUp, sessionExpired = false }: LoginPageProps) {
  // Never prefill credentials outside a dev build: these strings ship inside the
  // production bundle. The seeded `admin` account has no email, so the convenience
  // prefill lives on the legacy (Pharmacy Code + Username) form below, not here.
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // Fields start read-only so the browser cannot silently prefill them on page load (it once
  // filled a saved WhatsApp Phone number ID/token here). The first focus unlocks them; the
  // browser's saved-login dropdown still appears on click for a deliberate pick.
  const [fieldsUnlocked, setFieldsUnlocked] = useState(false);
  const unlockFields = () => setFieldsUnlocked(true);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // Set only for an ALREADY_LOGGED_IN failure that carried a retryAfterSeconds — the deadline
  // (not the raw seconds) so the displayed countdown stays correct across re-renders without
  // its own interval drift. `retryTick` just forces a re-render once a second while counting
  // down; its value is otherwise unused.
  const [retryDeadlineMs, setRetryDeadlineMs] = useState<number | null>(null);
  const [legacyRetryDeadlineMs, setLegacyRetryDeadlineMs] = useState<number | null>(null);
  const [, setRetryTick] = useState(0);

  // Legacy sign-in (Pharmacy Code + Username + Password) — collapsed by default. Existing
  // accounts created before email-based login (seeded admin/vendor-admin, any pharmacy that
  // signed up earlier) have no email on file and must keep using this path.
  const [legacyOpen, setLegacyOpen] = useState(false);
  const [tenantCode, setTenantCode] = useState('');
  const [username, setUsername] = useState(import.meta.env.DEV ? 'admin' : '');
  const [legacyPassword, setLegacyPassword] = useState(import.meta.env.DEV ? 'admin123' : '');
  const [legacyError, setLegacyError] = useState<string | null>(null);
  const [legacyLoading, setLegacyLoading] = useState(false);

  const [forgotOpen, setForgotOpen] = useState(false);
  const [contact, setContact] = useState('');
  const [found, setFound] = useState<boolean | null>(null);
  const [codeSent, setCodeSent] = useState(false);
  const [sentMessage, setSentMessage] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [recovered, setRecovered] = useState<{ username: string; loginMode: 'EMAIL' | 'LEGACY' } | null>(null);
  const [forgotError, setForgotError] = useState<string | null>(null);
  const [forgotLoading, setForgotLoading] = useState(false);

  useEffect(() => {
    if (retryDeadlineMs == null && legacyRetryDeadlineMs == null) return;
    const id = setInterval(() => setRetryTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [retryDeadlineMs, legacyRetryDeadlineMs]);

  function remainingRetrySeconds(deadlineMs: number | null): number {
    return deadlineMs == null ? 0 : Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
  }

  function formatRetryCountdown(seconds: number): string {
    const minutes = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return minutes > 0 ? `${minutes}m ${secs}s` : `${secs}s`;
  }

  /** Pulls a retry-after countdown out of an ALREADY_LOGGED_IN error, if the server computed
   *  one (see auth.service.ts's alreadyLoggedIn()) — absent on older/unpatched deployments or
   *  the rare path that couldn't compute it, in which case no countdown is shown. */
  function retryDeadlineFromError(err: unknown): number | null {
    if (!(err instanceof ApiError) || err.code !== 'ALREADY_LOGGED_IN') return null;
    const retryAfterSeconds = err.details?.retryAfterSeconds;
    return typeof retryAfterSeconds === 'number' ? Date.now() + retryAfterSeconds * 1000 : null;
  }

  function applyLoginResult(result: Awaited<ReturnType<typeof loginWithEmail>>) {
    if ('renewalOnly' in result) {
      saveRenewalSession(result.renewalToken, result.user, result.tenant);
      onRenewalOnly();
      return;
    }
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
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setRetryDeadlineMs(null);
    setLoading(true);
    try {
      applyLoginResult(await loginWithEmail(email, password));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Login failed');
      setRetryDeadlineMs(retryDeadlineFromError(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleLegacySubmit(event: FormEvent) {
    event.preventDefault();
    setLegacyError(null);
    setLegacyRetryDeadlineMs(null);
    // A blank code would silently resolve to the DEFAULT pharmacy on the server — never send one.
    if (!tenantCode.trim()) {
      setLegacyError('Enter your Pharmacy Code.');
      return;
    }
    setLegacyLoading(true);
    try {
      applyLoginResult(await login(tenantCode.trim(), username, legacyPassword));
    } catch (err) {
      setLegacyError(err instanceof ApiError ? err.message : 'Login failed');
      setLegacyRetryDeadlineMs(retryDeadlineFromError(err));
    } finally {
      setLegacyLoading(false);
    }
  }

  function resetForgotProgress() {
    setFound(null);
    setCodeSent(false);
    setSentMessage(null);
    setCode('');
    setNewPassword('');
    setRecovered(null);
    setForgotError(null);
  }

  async function handleLookup() {
    setForgotError(null);
    setForgotLoading(true);
    setFound(null);
    setCodeSent(false);
    setRecovered(null);
    try {
      const result = await lookupForgotContact(contact);
      setFound(result.found);
    } catch (err) {
      setForgotError(err instanceof ApiError ? err.message : 'Could not check that email or phone');
    } finally {
      setForgotLoading(false);
    }
  }

  async function handleSendCode() {
    setForgotError(null);
    setForgotLoading(true);
    try {
      const result = await sendForgotCode(contact);
      setCodeSent(true);
      setSentMessage(result.message);
    } catch (err) {
      setForgotError(err instanceof ApiError ? err.message : 'Could not send a code');
      if (err instanceof ApiError && err.code === 'NOT_FOUND') setFound(false);
    } finally {
      setForgotLoading(false);
    }
  }

  async function handleConfirmReset(event: FormEvent) {
    event.preventDefault();
    if (!codeSent || recovered) return;
    setForgotError(null);
    setForgotLoading(true);
    try {
      const result = await confirmForgotPassword(contact, code, newPassword);
      setRecovered(result);
    } catch (err) {
      setForgotError(err instanceof ApiError ? err.message : 'Could not reset the password');
    } finally {
      setForgotLoading(false);
    }
  }

  return (
    <div className="login-shell">
      <div className="login-card">
        <form onSubmit={handleSubmit}>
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
            Email
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              readOnly={!fieldsUnlocked}
              onFocus={unlockFields}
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
              readOnly={!fieldsUnlocked}
              onFocus={unlockFields}
              disabled={loading}
            />
          </label>

          {error ? (
            <p className="error">
              {error}
              {retryDeadlineMs != null && remainingRetrySeconds(retryDeadlineMs) > 0
                ? ` You can try again in ${formatRetryCountdown(remainingRetrySeconds(retryDeadlineMs))}.`
                : null}
            </p>
          ) : null}

          <button type="submit" disabled={loading}>
            {loading ? 'Signing in…' : 'Sign in'}
          </button>
        </form>

        <div className="legacy-login">
          <button type="button" className="link-button" onClick={() => setLegacyOpen((open) => !open)}>
            Sign in with Pharmacy Code instead
          </button>

          {legacyOpen ? (
            <form className="legacy-login-form" onSubmit={handleLegacySubmit}>
              <label>
                Pharmacy Code
                <input
                  value={tenantCode}
                  onChange={(e) => setTenantCode(e.target.value)}
                  placeholder="Enter your Pharmacy Code"
                  autoComplete="off"
                  autoCapitalize="characters"
                  required
                  disabled={legacyLoading}
                />
              </label>

              <label>
                Username
                <input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="username"
                  readOnly={!fieldsUnlocked}
                  onFocus={unlockFields}
                  disabled={legacyLoading}
                />
              </label>

              <label>
                Password
                <input
                  type="password"
                  value={legacyPassword}
                  onChange={(e) => setLegacyPassword(e.target.value)}
                  autoComplete="current-password"
                  readOnly={!fieldsUnlocked}
                  onFocus={unlockFields}
                  disabled={legacyLoading}
                />
              </label>

              {legacyError ? (
                <p className="error">
                  {legacyError}
                  {legacyRetryDeadlineMs != null && remainingRetrySeconds(legacyRetryDeadlineMs) > 0
                    ? ` You can try again in ${formatRetryCountdown(remainingRetrySeconds(legacyRetryDeadlineMs))}.`
                    : null}
                </p>
              ) : null}

              <button type="submit" disabled={legacyLoading}>
                {legacyLoading ? 'Signing in…' : 'Sign in'}
              </button>
            </form>
          ) : null}
        </div>

        <div className="forgot-reset">
          <button
            type="button"
            className="link-button"
            onClick={() => {
              setForgotOpen((open) => !open);
              resetForgotProgress();
            }}
          >
            Forgot username or password?
          </button>

          {forgotOpen ? (
            <form className="forgot-reset-form" onSubmit={handleConfirmReset}>
              <label>
                Email or phone number
                <input
                  value={contact}
                  onChange={(e) => {
                    setContact(e.target.value);
                    resetForgotProgress();
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    if (contact.trim() !== '' && !forgotLoading) void handleLookup();
                  }}
                  autoComplete="off"
                  disabled={forgotLoading}
                />
              </label>

              <button type="button" onClick={() => void handleLookup()} disabled={forgotLoading || contact.trim() === ''}>
                {forgotLoading && found === null && !codeSent ? 'Checking…' : 'Check'}
              </button>

              {found === false ? (
                <p className="muted">No reset is available for that email or phone.</p>
              ) : null}

              {found === true && !codeSent && !recovered ? (
                <button type="button" onClick={() => void handleSendCode()} disabled={forgotLoading}>
                  {forgotLoading ? 'Sending…' : 'Send code'}
                </button>
              ) : null}

              {codeSent && !recovered ? (
                <>
                  {sentMessage ? <p className="status">{sentMessage}</p> : null}
                  <label>
                    Code
                    <input
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      disabled={forgotLoading}
                    />
                  </label>
                  <label>
                    New password
                    <input
                      type="password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      autoComplete="new-password"
                      disabled={forgotLoading}
                    />
                  </label>
                  <button type="submit" disabled={forgotLoading || code.trim() === '' || newPassword === ''}>
                    {forgotLoading ? 'Resetting…' : 'Reset password'}
                  </button>
                </>
              ) : null}

              {recovered ? (
                <p className="status">
                  {recovered.loginMode === 'EMAIL'
                    ? 'Your password has been reset. Sign in with your email and the new password.'
                    : `Your username is ${recovered.username}. Sign in with your Pharmacy Code, that username, and the new password.`}
                </p>
              ) : null}

              {forgotError ? <p className="error">{forgotError}</p> : null}
            </form>
          ) : null}
        </div>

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
      </div>
    </div>
  );
}

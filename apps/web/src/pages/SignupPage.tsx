import { useEffect, useState, type FormEvent } from 'react';
import {
  checkSignupAvailability,
  getSignupConfig,
  sendSignupCode,
  signup,
  verifySignupCode,
  type SignupChannel,
} from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { saveSession } from '../lib/session.js';

interface SignupPageProps {
  onSignedUp: (licenseWarning?: { daysRemaining: number; message: string }) => void;
  onBackToLogin: () => void;
}

const RESEND_SECONDS = 60;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Digits only, India 10-digit national number. Mirrors normalizePhone() on the server,
 *  which is the real gate — this only decides whether the Verify button is enabled. */
function cleanMobile(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 10);
}

interface VerifyFieldProps {
  label: string;
  channel: SignupChannel;
  value: string;
  onChange: (value: string) => void;
  /** The exact target sent to the API (e.g. "+919876543210"), or null while the input is incomplete. */
  target: string | null;
  verified: boolean;
  onVerifiedChange: (verified: boolean) => void;
  disabled: boolean;
  inputType?: string;
  placeholder?: string;
  autoComplete?: string;
  prefix?: string;
  inputMode?: 'numeric' | 'email';
  codeHint: string;
  /** An error raised by the parent (e.g. "already registered" from the Continue check). */
  externalError?: string | undefined;
  /** false = a plain contact field: no Verify button, no code. Used for the mobile number
   *  while the server does not verify it (SIGNUP_VERIFY_PHONE off). Defaults to true. */
  requireVerification?: boolean;
}

/** One contact (email or mobile) with its Verify button and code entry. Editing the value
 *  after verifying throws the verification away — a code proves control of one specific
 *  address, so it must not survive a change to a different one. */
function VerifyField(props: VerifyFieldProps) {
  const { channel, target, verified, onVerifiedChange } = props;
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = window.setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  function handleChange(next: string) {
    props.onChange(next);
    if (codeSent || verified) {
      setCodeSent(false);
      setCode('');
      setMessage(null);
      setError(null);
      setCooldown(0);
      onVerifiedChange(false);
    }
  }

  async function handleSend() {
    if (!target) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await sendSignupCode(channel, target);
      setCodeSent(true);
      setCode('');
      setCooldown(RESEND_SECONDS);
      setMessage(result.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send the code');
    } finally {
      setBusy(false);
    }
  }

  async function handleVerify() {
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      await verifySignupCode(channel, target, code);
      setMessage(null);
      onVerifiedChange(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not verify the code');
    } finally {
      setBusy(false);
    }
  }

  const inputDisabled = props.disabled || busy || verified;

  if (props.requireVerification === false) {
    return (
      <div className="signup-field">
        <label className="signup-label" htmlFor={`signup-${channel}`}>
          {props.label}
        </label>
        <div className="signup-input-wrap">
          {props.prefix ? <span className="signup-prefix">{props.prefix}</span> : null}
          <input
            id={`signup-${channel}`}
            type={props.inputType ?? 'text'}
            inputMode={props.inputMode}
            value={props.value}
            onChange={(e) => props.onChange(e.target.value)}
            placeholder={props.placeholder}
            autoComplete={props.autoComplete}
            disabled={props.disabled}
          />
        </div>
        {props.externalError ? <p className="error signup-error">{props.externalError}</p> : null}
      </div>
    );
  }

  return (
    <div className="signup-field">
      <label className="signup-label" htmlFor={`signup-${channel}`}>
        {props.label}
      </label>
      <div className="signup-field-row">
        <div className={`signup-input-wrap${verified ? ' is-verified' : ''}`}>
          {props.prefix ? <span className="signup-prefix">{props.prefix}</span> : null}
          <input
            id={`signup-${channel}`}
            type={props.inputType ?? 'text'}
            inputMode={props.inputMode}
            value={props.value}
            onChange={(e) => handleChange(e.target.value)}
            placeholder={props.placeholder}
            autoComplete={props.autoComplete}
            disabled={props.disabled || busy}
          />
        </div>
        {verified ? (
          <span className="signup-verified-badge">Verified ✓</span>
        ) : (
          <button
            type="button"
            className="ghost signup-verify-btn"
            onClick={handleSend}
            disabled={!target || busy || props.disabled || cooldown > 0}
          >
            {busy && !codeSent ? 'Sending…' : codeSent ? (cooldown > 0 ? `Resend ${cooldown}s` : 'Resend') : 'Verify'}
          </button>
        )}
      </div>

      {codeSent && !verified ? (
        <div className="signup-code-row">
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder="6-digit code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            disabled={inputDisabled && !busy}
            aria-label={`${props.label} verification code`}
          />
          <button
            type="button"
            className="signup-verify-btn"
            onClick={handleVerify}
            disabled={code.length !== 6 || busy}
          >
            {busy ? 'Checking…' : 'Confirm'}
          </button>
        </div>
      ) : null}

      {message && !verified ? (
        <p className="signup-hint">
          {message} {props.codeHint}
        </p>
      ) : null}
      {error ? <p className="error signup-error">{error}</p> : null}
      {props.externalError ? <p className="error signup-error">{props.externalError}</p> : null}
    </div>
  );
}

export function SignupPage({ onSignedUp, onBackToLogin }: SignupPageProps) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [emailVerified, setEmailVerified] = useState(false);
  const [phoneVerified, setPhoneVerified] = useState(false);
  // Phone verification is off by default (SIGNUP_VERIFY_PHONE=false), so start without the
  // Verify button; GET /signup/config turns it on only if the server requires it. The server
  // enforces the real rule either way.
  const [verifyPhone, setVerifyPhone] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [adminUsername, setAdminUsername] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [resetNonce, setResetNonce] = useState(0);
  const [checking, setChecking] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{ email?: string | undefined; phone?: string | undefined }>({});
  const [created, setCreated] = useState<{
    tenantCode: string;
    licenseWarning?: { daysRemaining: number; message: string } | undefined;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getSignupConfig()
      .then((config) => {
        if (!cancelled) setVerifyPhone(config.verifyPhone);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const trimmedEmail = email.trim().toLowerCase();
  const emailTarget = EMAIL_PATTERN.test(trimmedEmail) ? trimmedEmail : null;
  const mobileTarget = mobile.length === 10 ? `+91${mobile}` : null;
  // With phone verification off the number only has to be a complete 10-digit mobile.
  const phoneReady = verifyPhone ? phoneVerified : mobileTarget !== null;
  const passwordsMatch = password === confirmPassword;
  const ready =
    fullName.trim().length > 0 &&
    emailVerified &&
    phoneReady &&
    displayName.trim().length > 0 &&
    adminUsername.trim().length > 0 &&
    password.length >= 8 &&
    confirmPassword.length > 0 &&
    passwordsMatch;

  function submitLabel(): string {
    if (checking) return 'Checking…';
    if (loading) return 'Creating pharmacy…';
    if (fullName.trim().length === 0) return 'Enter your full name';
    if (!phoneReady) return verifyPhone ? 'Verify your mobile number' : 'Enter your 10-digit mobile number';
    if (!emailVerified) return 'Verify your email first';
    if (displayName.trim().length === 0) return 'Enter your pharmacy name';
    if (adminUsername.trim().length === 0) return 'Choose a username';
    if (password.length < 8) return 'Choose a password (8+ characters)';
    if (!passwordsMatch || confirmPassword.length === 0) return 'Passwords must match';
    return 'Create Account';
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!ready || checking || loading) return;
    setError(null);
    setFieldErrors({});
    // Is this email / mobile number already registered? Checked on click so one press does it all.
    setChecking(true);
    try {
      const result = await checkSignupAvailability(trimmedEmail, `+91${mobile}`);
      if (result.emailTaken || result.phoneTaken) {
        setFieldErrors({
          ...(result.emailTaken
            ? { email: 'That email is already used by another account. Sign in instead, or use password reset.' }
            : {}),
          ...(result.phoneTaken
            ? { phone: 'That mobile number is already used by another account. Sign in instead, or use password reset.' }
            : {}),
        });
        return;
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not check your details. Try again.');
      return;
    } finally {
      setChecking(false);
    }
    setLoading(true);
    try {
      const result = await signup({
        displayName: displayName.trim(),
        adminUsername: adminUsername.trim(),
        adminPassword: password,
        contactName: fullName.trim(),
        contactEmail: trimmedEmail,
        contactPhone: `+91${mobile}`,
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
      // Show the generated Pharmacy Code before entering the POS — the owner needs it on
      // every future sign-in.
      setCreated({ tenantCode: result.tenant.code, licenseWarning: result.licenseWarning });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'VERIFICATION_REQUIRED') {
        // The verification lapsed or was spent. Reset to fresh verify controls.
        setEmailVerified(false);
        setPhoneVerified(false);
        setResetNonce((n) => n + 1);
      }
      setError(err instanceof ApiError ? err.message : 'Signup failed');
    } finally {
      setLoading(false);
    }
  }

  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  if (created) {
    return (
      <div className="login-shell">
        <div className="login-card signup-card">
          <div className="brand">
            <span className="brand-mark">Rx</span>
            <div>
              <h1>Your pharmacy is ready</h1>
              <p>14-day free trial started</p>
            </div>
          </div>
          <p className="signup-hint">Your Pharmacy Code — you need it, with your username and password, every time you sign in:</p>
          <div className="signup-code-display" aria-label="Pharmacy Code">
            {created.tenantCode}
          </div>
          <button type="button" className="ghost" onClick={() => void copyCode(created.tenantCode)}>
            {copied ? 'Copied ✓' : 'Copy code'}
          </button>
          <p className="signup-hint">{verifyPhone ? 'We are also sending it to your email and WhatsApp.' : 'We are also emailing it to you.'}</p>
          <button type="button" onClick={() => onSignedUp(created.licenseWarning)}>
            Continue to POS
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="login-shell">
      <form className="login-card signup-card" onSubmit={handleSubmit} noValidate>
        <h1 className="signup-title">Create account</h1>

        <fieldset className="signup-section">
          <legend className="signup-section-title">Basic details</legend>
            <div className="signup-row-2">
            <div className="signup-field">
              <label className="signup-label" htmlFor="signup-fullname">
                Full name
              </label>
              <input
                id="signup-fullname"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                autoComplete="name"
                disabled={loading}
              />
            </div>

            <VerifyField
              key={`phone-${resetNonce}`}
              label={verifyPhone ? 'Phone number (WhatsApp)' : 'Phone number'}
              requireVerification={verifyPhone}
              channel="phone"
              value={mobile}
              onChange={(v) => {
                setMobile(cleanMobile(v));
                setFieldErrors((prev) => (prev.phone ? { email: prev.email } : prev));
              }}
              externalError={fieldErrors.phone}
              target={mobileTarget}
              verified={phoneVerified}
              onVerifiedChange={setPhoneVerified}
              disabled={loading}
              prefix="+91"
              inputMode="numeric"
              autoComplete="tel-national"
              placeholder="98765 43210"
              codeHint="Check WhatsApp."
            />
            </div>

            <VerifyField
              key={`email-${resetNonce}`}
              label="Email"
              channel="email"
              value={email}
              onChange={(v) => {
                setEmail(v);
                setFieldErrors((prev) => (prev.email ? { phone: prev.phone } : prev));
              }}
              externalError={fieldErrors.email}
              target={emailTarget}
              verified={emailVerified}
              onVerifiedChange={setEmailVerified}
              disabled={loading}
              inputType="email"
              inputMode="email"
              autoComplete="email"
              placeholder="you@example.com"
              codeHint="Check your inbox."
            />

        </fieldset>

        <fieldset className="signup-section">
          <legend className="signup-section-title">Shop details</legend>
            <div className="signup-row-2">
            <div className="signup-field">
              <label className="signup-label" htmlFor="signup-pharmacy">
                Shop name
              </label>
              <input
                id="signup-pharmacy"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                autoComplete="organization"
                placeholder="e.g. City Care Pharmacy"
                disabled={loading}
              />
            </div>
            <div className="signup-field">
              <label className="signup-label" htmlFor="signup-username">
                Shop username
              </label>
              <input
                id="signup-username"
                value={adminUsername}
                onChange={(e) => setAdminUsername(e.target.value)}
                autoComplete="username"
                placeholder="Used to sign in"
                disabled={loading}
              />
            </div>
            </div>

            <div className="signup-row-2">
            <div className="signup-field">
              <label className="signup-label" htmlFor="signup-password">
                Shop password
              </label>
              {/* minLength mirrors newPasswordSchema (min 8) in shared-validation. Client-side
                  hint only — the API re-validates and is the real gate. */}
              <div className="signup-input-wrap">
                <input
                  id="signup-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Create a password"
                  autoComplete="new-password"
                  minLength={8}
                  disabled={loading}
                />
              </div>
              <p className={`signup-pw-hint${password.length >= 8 ? ' is-ok' : ''}`}>At least 8 characters</p>
            </div>

            <div className="signup-field">
              <label className="signup-label" htmlFor="signup-confirm-password">
                Confirm password
              </label>
              <div className="signup-input-wrap">
                <input
                  id="signup-confirm-password"
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your password"
                  autoComplete="new-password"
                  disabled={loading}
                />
              </div>
              {confirmPassword.length > 0 && !passwordsMatch ? (
                <p className="error signup-error">Passwords do not match</p>
              ) : null}
            </div>
            </div>
        </fieldset>

        <p className="signup-hint">
          Your Pharmacy Code is generated for you after sign-up. We email it to you with your username — use the password you chose above.
        </p>

        {error ? <p className="error">{error}</p> : null}

        <button type="submit" className="signup-primary" disabled={!ready || checking || loading}>
          {submitLabel()}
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

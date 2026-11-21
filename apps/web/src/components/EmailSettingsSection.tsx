import { useEffect, useState, type FormEvent } from 'react';
import {
  getEmailReportStatus,
  getIntegrationSettings,
  testEmailConnection,
  updateIntegrationSettings,
  type EmailReportStatus,
  type EmailSettingsPatch,
  type IntegrationSetting,
} from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { getAccessToken } from '../lib/session.js';
import { Toast } from './Toast.js';

interface EmailSettingsSectionProps {
  shopName: string;
}

interface FormState {
  reportEnabled: boolean;
  reportHour: number;
  smtpHost: string;
  smtpPort: string;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPassword: string;
  fromAddress: string;
  fromName: string;
  mdRecipient: string;
}

const EMPTY_FORM: FormState = {
  reportEnabled: false,
  reportHour: 21,
  smtpHost: '',
  smtpPort: '587',
  smtpSecure: false,
  smtpUser: '',
  smtpPassword: '',
  fromAddress: '',
  fromName: '',
  mdRecipient: '',
};

function readString(settings: IntegrationSetting[], key: string): string {
  const found = settings.find((setting) => setting.key === key);
  if (!found || found.isSecret || found.value == null) return '';
  return String(found.value);
}

function readBool(settings: IntegrationSetting[], key: string): boolean {
  const found = settings.find((setting) => setting.key === key);
  return Boolean(found && !found.isSecret && found.value === true);
}

function textOrNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function hourLabel(hour: number): string {
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${hour12}:00 ${hour < 12 ? 'AM' : 'PM'}`;
}

export function EmailSettingsSection({ shopName }: EmailSettingsSectionProps) {
  const token = getAccessToken();
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [passwordSet, setPasswordSet] = useState(false);
  const [passwordHint, setPasswordHint] = useState<string | null>(null);
  const [smtpVerified, setSmtpVerified] = useState(false);
  const [mdVerified, setMdVerified] = useState(false);
  const [lastReport, setLastReport] = useState<EmailReportStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testingConnection, setTestingConnection] = useState(false);
  const [toast, setToast] = useState<{ tone: 'success' | 'error'; message: string } | null>(null);

  function applySettings(settings: IntegrationSetting[]): void {
    const port = readString(settings, 'smtp_port');
    setForm({
      reportEnabled: readBool(settings, 'report_enabled'),
      reportHour: Number(readString(settings, 'report_hour') || '21'),
      smtpHost: readString(settings, 'smtp_host'),
      smtpPort: port || '587',
      smtpSecure: readBool(settings, 'smtp_secure'),
      smtpUser: readString(settings, 'smtp_user'),
      smtpPassword: '',
      fromAddress: readString(settings, 'from_address'),
      fromName: readString(settings, 'from_name'),
      mdRecipient: readString(settings, 'md_recipient'),
    });
    const secret = settings.find((setting) => setting.key === 'smtp_password' && setting.isSecret);
    setPasswordSet(Boolean(secret && secret.isSecret && secret.isSet));
    setPasswordHint(secret && secret.isSecret ? secret.hint : null);
    setSmtpVerified(readBool(settings, 'smtp_verified'));
    setMdVerified(readBool(settings, 'md_verified'));
  }

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    setLoading(true);
    Promise.all([getIntegrationSettings(token, 'email'), getEmailReportStatus(token)])
      .then(([settings, report]) => {
        if (cancelled) return;
        applySettings(settings);
        setLastReport(report);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setToast({
            tone: 'error',
            message: err instanceof ApiError ? err.message : 'Could not load email settings.',
          });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  async function reload(): Promise<void> {
    if (!token) return;
    applySettings(await getIntegrationSettings(token, 'email'));
    setLastReport(await getEmailReportStatus(token));
  }

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!token) return;
    const port = Number(form.smtpPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setToast({ tone: 'error', message: 'SMTP port must be a number from 1 to 65535.' });
      return;
    }
    setSaving(true);
    setToast(null);
    const patch: EmailSettingsPatch = {
      report_enabled: form.reportEnabled,
      report_hour: form.reportHour,
      smtp_host: textOrNull(form.smtpHost),
      smtp_port: port,
      smtp_secure: form.smtpSecure,
      smtp_user: textOrNull(form.smtpUser),
      from_address: textOrNull(form.fromAddress),
      from_name: textOrNull(form.fromName),
      md_recipient: textOrNull(form.mdRecipient),
    };
    if (form.smtpPassword.trim() !== '') patch.smtp_password = form.smtpPassword;
    try {
      applySettings(await updateIntegrationSettings(token, 'email', patch));
      setToast({
        tone: 'success',
        message: 'Email settings saved. A changed mailbox or password must be tested again.',
      });
    } catch (err) {
      setToast({
        tone: 'error',
        message: err instanceof ApiError ? err.message : 'Could not save email settings.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleClearPassword(): Promise<void> {
    if (!token) return;
    setSaving(true);
    setToast(null);
    try {
      applySettings(await updateIntegrationSettings(token, 'email', { smtp_password: null }));
      setToast({
        tone: 'success',
        message: 'SMTP password cleared. Test the connection again after you set a new one.',
      });
    } catch (err) {
      setToast({
        tone: 'error',
        message: err instanceof ApiError ? err.message : 'Could not clear the SMTP password.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleTestConnection(): Promise<void> {
    if (!token) return;
    setTestingConnection(true);
    setToast(null);
    try {
      const result = await testEmailConnection(token);
      await reload();
      setToast({ tone: 'success', message: result.detail });
    } catch (err) {
      setToast({
        tone: 'error',
        message: err instanceof ApiError ? err.message : 'Could not test the SMTP connection.',
      });
    } finally {
      setTestingConnection(false);
    }
  }

  const busy = saving || testingConnection;

  return (
    <form className="settings-section" onSubmit={(event) => void handleSubmit(event)}>
      <h3 className="settings-section-title">Daily report to MD</h3>
      <p className="settings-section-hint">
        Email <strong>{shopName}</strong>&apos;s daily sales (bill count, total, and payment split) to
        the MD. The clock is India time. These credentials belong to this pharmacy only.
      </p>
      <p className="settings-section-hint">
        Save first, then <strong>Test connection</strong>. That logs in and sends one message from
        the From email to the MD email. The scheduled report does not start until that succeeds,
        and only while the server runs with <code>NOTIFY_MODE=live</code>. Turning this on also
        sends yesterday&apos;s report if that day was missed.
      </p>

      {loading ? (
        <p className="status">Loading…</p>
      ) : (
        <>
          <div className="settings-toggle-grid">
            <label className="settings-toggle">
              <input
                type="checkbox"
                checked={form.reportEnabled}
                onChange={(event) => setForm({ ...form, reportEnabled: event.target.checked })}
                disabled={busy}
              />
              Send the daily sales report
            </label>
            <label className="settings-toggle">
              <input
                type="checkbox"
                checked={form.smtpSecure}
                onChange={(event) => setForm({ ...form, smtpSecure: event.target.checked })}
                disabled={busy}
              />
              Implicit TLS (use with port 465)
            </label>
          </div>

          <div className="settings-grid-2">
            <label>
              Send at (India time)
              <select
                value={form.reportHour}
                onChange={(event) => setForm({ ...form, reportHour: Number(event.target.value) })}
                disabled={busy}
              >
                {Array.from({ length: 24 }, (_, hour) => (
                  <option key={hour} value={hour}>
                    {hourLabel(hour)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              MD email
              <input
                type="email"
                value={form.mdRecipient}
                placeholder="md@pharmacy.example"
                onChange={(event) => setForm({ ...form, mdRecipient: event.target.value })}
                disabled={busy}
              />
            </label>
            <label>
              From email
              <input
                type="email"
                value={form.fromAddress}
                placeholder="bills@pharmacy.example"
                onChange={(event) => setForm({ ...form, fromAddress: event.target.value })}
                disabled={busy}
              />
            </label>
            <label>
              From name
              <input
                value={form.fromName}
                placeholder={shopName}
                onChange={(event) => setForm({ ...form, fromName: event.target.value })}
                disabled={busy}
              />
            </label>
            <label>
              SMTP host
              <input
                value={form.smtpHost}
                placeholder="smtp.gmail.com"
                onChange={(event) => setForm({ ...form, smtpHost: event.target.value })}
                disabled={busy}
              />
            </label>
            <label>
              SMTP port
              <input
                inputMode="numeric"
                value={form.smtpPort}
                onChange={(event) => setForm({ ...form, smtpPort: event.target.value })}
                disabled={busy}
              />
            </label>
            <label>
              SMTP username
              <input
                value={form.smtpUser}
                autoComplete="off"
                onChange={(event) => setForm({ ...form, smtpUser: event.target.value })}
                disabled={busy}
              />
            </label>
            <label>
              SMTP password
              {/* Not type="password" — see WhatsappSettingsSection: Chrome would save this form
                  as a login credential and autofill it on the sign-in page. */}
              <input
                type="text"
                className="secret-input"
                autoComplete="off"
                spellCheck={false}
                data-lpignore="true"
                data-1p-ignore="true"
                value={form.smtpPassword}
                placeholder={
                  passwordSet ? `${passwordHint ?? '••••'} (saved — leave blank to keep)` : 'Not set'
                }
                onChange={(event) => setForm({ ...form, smtpPassword: event.target.value })}
                disabled={busy}
              />
              {passwordSet ? (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => void handleClearPassword()}
                  disabled={busy}
                >
                  Clear stored password
                </button>
              ) : null}
            </label>
          </div>

          {lastReport?.status === 'failed' ? (
            <div className="banner-warning" role="status">
              <p>
                The daily report for {lastReport.reportDate} did not send
                {lastReport.lastError ? `: ${lastReport.lastError}` : '.'} Fix the mailbox and use
                Test connection. A failed mailbox is not reported by another email.
              </p>
            </div>
          ) : null}

          <p className="settings-section-hint">
            SMTP connection: <strong>{smtpVerified ? 'verified' : 'not verified'}</strong>. MD email:{' '}
            <strong>{mdVerified ? 'verified' : 'not verified'}</strong>.
            {lastReport && lastReport.status !== 'failed'
              ? ` Last report ${lastReport.reportDate}: ${lastReport.status}.`
              : lastReport
                ? ''
                : ' No daily report has been sent yet.'}
          </p>

          <div className="settings-footer">
            <button type="submit" disabled={busy}>
              {saving ? 'Saving…' : 'Save email settings'}
            </button>
            <button type="button" className="ghost" disabled={busy} onClick={() => void handleTestConnection()}>
              {testingConnection ? 'Testing…' : 'Test connection'}
            </button>
          </div>
          {toast ? (
            <Toast tone={toast.tone} message={toast.message} onDismiss={() => setToast(null)} />
          ) : null}
        </>
      )}
    </form>
  );
}

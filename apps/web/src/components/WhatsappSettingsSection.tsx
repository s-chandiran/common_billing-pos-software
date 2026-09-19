import { useEffect, useState, type FormEvent } from 'react';
import {
  getIntegrationSettings,
  sendWhatsappTest,
  updateIntegrationSettings,
  type IntegrationSetting,
  type WhatsappSettingsPatch,
} from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { getAccessToken, getStoredUser, userHasPermission } from '../lib/session.js';

/**
 * WhatsApp invoice notifications — configuration for ONE pharmacy.
 *
 * Gate: SUPER_ADMIN role AND `settings.integrations`, mirroring the server's
 * requireRole('SUPER_ADMIN') + authorize('settings.integrations'). The client gate is
 * cosmetic; the server's is the real one. Both are stated so they cannot drift.
 *
 * Its own form and its own endpoints, separate from the Shop Settings form above: this
 * carries credentials, and a cashier-visible screen must not so much as fetch them.
 *
 * Secret handling: the access token is never returned by the API. The field renders empty
 * with the stored hint as its placeholder, and submitting it blank leaves the stored value
 * alone — Clear is the only way to remove it.
 */

/** True only for a SUPER_ADMIN who also holds the permission. */
export function canConfigureIntegrations(): boolean {
  return getStoredUser()?.roleName === 'SUPER_ADMIN' && userHasPermission('settings.integrations');
}

interface WhatsappSettingsSectionProps {
  /** The signed-in pharmacy's name, shown so an operator with accounts in more than one
   *  shop can never mistake whose credentials are on screen. */
  shopName: string;
}

interface FormState {
  enabled: boolean;
  phoneNumberId: string;
  accessToken: string;
  templateName: string;
  templateLang: string;
  graphVersion: string;
  attachPdf: boolean;
}

const EMPTY_FORM: FormState = {
  enabled: false,
  phoneNumberId: '',
  accessToken: '',
  templateName: '',
  templateLang: 'en',
  graphVersion: '',
  attachPdf: true,
};

function readString(settings: IntegrationSetting[], key: string): string {
  const found = settings.find((s) => s.key === key);
  if (!found || found.isSecret) return '';
  return found.value == null ? '' : String(found.value);
}

function readBool(settings: IntegrationSetting[], key: string): boolean {
  const found = settings.find((s) => s.key === key);
  return !found || found.isSecret ? false : found.value === true;
}

function readSecretState(
  settings: IntegrationSetting[],
  key: string,
): { isSet: boolean; hint: string | null } {
  const found = settings.find((s) => s.key === key);
  if (!found || !found.isSecret) return { isSet: false, hint: null };
  return { isSet: found.isSet, hint: found.hint };
}

/** Text field -> stored value. Blank means null, i.e. "print/send nothing". */
function textOrNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

export function WhatsappSettingsSection({ shopName }: WhatsappSettingsSectionProps) {
  const token = getAccessToken();

  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [tokenState, setTokenState] = useState<{ isSet: boolean; hint: string | null }>({
    isSet: false,
    hint: null,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testRecipient, setTestRecipient] = useState('');
  const [testing, setTesting] = useState(false);

  function applySettings(settings: IntegrationSetting[]): void {
    setForm({
      enabled: readBool(settings, 'enabled'),
      phoneNumberId: readString(settings, 'phone_number_id'),
      // Never populated from the server — the value is not returned, by design.
      accessToken: '',
      templateName: readString(settings, 'template_name'),
      templateLang: readString(settings, 'template_lang') || 'en',
      graphVersion: readString(settings, 'graph_version'),
      attachPdf: readBool(settings, 'attach_pdf'),
    });
    setTokenState(readSecretState(settings, 'access_token'));
  }

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    setLoading(true);
    getIntegrationSettings(token, 'whatsapp')
      .then((settings) => {
        if (!cancelled) applySettings(settings);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : 'Could not load WhatsApp settings.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!token) return;
    setSaving(true);
    setStatus(null);
    setError(null);

    const patch: WhatsappSettingsPatch = {
      enabled: form.enabled,
      phone_number_id: textOrNull(form.phoneNumberId),
      template_name: textOrNull(form.templateName),
      template_lang: textOrNull(form.templateLang),
      graph_version: textOrNull(form.graphVersion),
      attach_pdf: form.attachPdf,
    };
    // A blank token field means "keep what is stored", so the key is omitted entirely
    // rather than sent as null (which would clear it).
    if (form.accessToken.trim() !== '') {
      patch.access_token = form.accessToken.trim();
    }

    try {
      applySettings(await updateIntegrationSettings(token, 'whatsapp', patch));
      setStatus('WhatsApp settings saved.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save WhatsApp settings.');
    } finally {
      setSaving(false);
    }
  }

  async function handleClearToken(): Promise<void> {
    if (!token) return;
    setSaving(true);
    setStatus(null);
    setError(null);
    try {
      applySettings(await updateIntegrationSettings(token, 'whatsapp', { access_token: null }));
      setStatus('Access token cleared.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not clear the access token.');
    } finally {
      setSaving(false);
    }
  }

  async function handleTestSend(): Promise<void> {
    if (!token) return;
    setTesting(true);
    setStatus(null);
    setError(null);
    try {
      const result = await sendWhatsappTest(token, testRecipient);
      if (result.ok) {
        setStatus(`Test message sent to ${testRecipient}.`);
      } else if (result.reason === 'sandbox_mode') {
        setStatus(
          'Nothing was sent: this server runs in sandbox mode. Set NOTIFY_MODE=live to deliver messages.',
        );
      } else if (result.reason === 'channel_disabled') {
        setStatus('Nothing was sent: WhatsApp is turned off above. Enable it and save first.');
      } else {
        setError(result.detail ?? `Test send failed (${result.reason ?? 'unknown reason'}).`);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send the test message.');
    } finally {
      setTesting(false);
    }
  }

  const busy = saving || testing;

  return (
    <form className="settings-section" onSubmit={(e) => void handleSubmit(e)}>
      <h3 className="settings-section-title">WhatsApp invoice notifications</h3>
      <p className="settings-section-hint">
        When a bill is completed, send the customer the invoice on WhatsApp — using the phone
        number entered on the bill. These credentials belong to <strong>{shopName}</strong> alone
        and are visible to SUPER_ADMIN only.
      </p>
      <p className="settings-section-hint">
        <strong>Consent is your responsibility.</strong> A phone number typed on a bill is treated
        as consent to receive that bill. Obtain the customer&apos;s agreement to be messaged before
        turning this on, and never use it for promotional messages.
      </p>

      {loading ? (
        <p className="status">Loading…</p>
      ) : (
        <>
          <div className="settings-toggle-grid">
            <label className="settings-toggle">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
                disabled={busy}
              />
              Send invoices on WhatsApp
            </label>
            <label className="settings-toggle">
              <input
                type="checkbox"
                checked={form.attachPdf}
                onChange={(e) => setForm({ ...form, attachPdf: e.target.checked })}
                disabled={busy}
              />
              Attach the invoice PDF
            </label>
          </div>

          <div className="settings-grid-2">
            <label>
              Phone number ID
              <input
                value={form.phoneNumberId}
                placeholder="From Meta → WhatsApp → API setup"
                onChange={(e) => setForm({ ...form, phoneNumberId: e.target.value })}
                disabled={busy}
              />
            </label>
            <label>
              Access token
              <input
                type="password"
                autoComplete="off"
                value={form.accessToken}
                placeholder={
                  tokenState.isSet
                    ? `${tokenState.hint ?? '••••'} (saved — leave blank to keep)`
                    : 'Not set'
                }
                onChange={(e) => setForm({ ...form, accessToken: e.target.value })}
                disabled={busy}
              />
              {tokenState.isSet ? (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => void handleClearToken()}
                  disabled={busy}
                >
                  Clear stored token
                </button>
              ) : null}
            </label>
            <label>
              Template name
              <input
                value={form.templateName}
                placeholder="invoice_generated"
                onChange={(e) => setForm({ ...form, templateName: e.target.value })}
                disabled={busy}
              />
            </label>
            <label>
              Template language
              <input
                value={form.templateLang}
                placeholder="en"
                onChange={(e) => setForm({ ...form, templateLang: e.target.value })}
                disabled={busy}
              />
            </label>
            <label>
              Graph API version
              <input
                value={form.graphVersion}
                placeholder="v21.0"
                onChange={(e) => setForm({ ...form, graphVersion: e.target.value })}
                disabled={busy}
              />
            </label>
          </div>

          <p className="settings-section-hint">
            The template must be approved in Meta with one document header and three body
            variables, in this order: shop name, bill number, total.
          </p>

          <div className="settings-grid-2">
            <label>
              Send a test message to
              <input
                value={testRecipient}
                placeholder="10-digit mobile number"
                onChange={(e) => setTestRecipient(e.target.value)}
                disabled={busy}
              />
            </label>
            <div className="settings-inline-action">
              <button
                type="button"
                onClick={() => void handleTestSend()}
                disabled={busy || testRecipient.trim() === ''}
              >
                {testing ? 'Sending…' : 'Send test message'}
              </button>
            </div>
          </div>

          {status ? <p className="status">{status}</p> : null}
          {error ? <p className="error">{error}</p> : null}

          <div className="settings-footer">
            <button type="submit" disabled={busy}>
              {saving ? 'Saving…' : 'Save WhatsApp settings'}
            </button>
          </div>
        </>
      )}
    </form>
  );
}

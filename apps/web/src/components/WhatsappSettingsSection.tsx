import { useEffect, useState, type FormEvent } from 'react';
import {
  getIntegrationSettings,
  getRefillReminderStatus,
  sendWhatsappTest,
  updateIntegrationSettings,
  type IntegrationSetting,
  type NotificationsSettingsPatch,
  type RefillReminderStatus,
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
  refillTemplateName: string;
  graphVersion: string;
  attachPdf: boolean;
}

/** `notifications` group. Bill message and refill reminder are independent settings. */
interface NotifyFormState {
  onSaleCompleted: boolean;
  minTotalRupees: string;
  refillEnabled: boolean;
  refillSendDay: string;
  refillSendHour: string;
}

const EMPTY_FORM: FormState = {
  enabled: false,
  phoneNumberId: '',
  accessToken: '',
  templateName: '',
  templateLang: 'en',
  refillTemplateName: '',
  graphVersion: '',
  attachPdf: true,
};

// Defaults mirror settings-registry.ts: bill message on, no minimum, refill off, 25th at 10:00.
const EMPTY_NOTIFY: NotifyFormState = {
  onSaleCompleted: true,
  minTotalRupees: '0',
  refillEnabled: false,
  refillSendDay: '25',
  refillSendHour: '10',
};

function readNumber(settings: IntegrationSetting[], key: string, fallback: number): number {
  const found = settings.find((s) => s.key === key);
  if (!found || found.isSecret || found.value == null) return fallback;
  const n = Number(found.value);
  return Number.isFinite(n) ? n : fallback;
}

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
  const [notify, setNotify] = useState<NotifyFormState>(EMPTY_NOTIFY);
  const [refillStatus, setRefillStatus] = useState<RefillReminderStatus | null>(null);

  function applyNotifications(settings: IntegrationSetting[]): void {
    const found = settings.find((s) => s.key === 'on_sale_completed');
    setNotify({
      onSaleCompleted: !found || found.isSecret ? true : found.value !== false,
      minTotalRupees: String(readNumber(settings, 'min_total_paise', 0) / 100),
      refillEnabled: readBool(settings, 'refill_enabled'),
      refillSendDay: String(readNumber(settings, 'refill_send_day', 25)),
      refillSendHour: String(readNumber(settings, 'refill_send_hour', 10)),
    });
  }

  function applySettings(settings: IntegrationSetting[]): void {
    setForm({
      enabled: readBool(settings, 'enabled'),
      phoneNumberId: readString(settings, 'phone_number_id'),
      // Never populated from the server — the value is not returned, by design.
      accessToken: '',
      templateName: readString(settings, 'template_name'),
      templateLang: readString(settings, 'template_lang') || 'en',
      refillTemplateName: readString(settings, 'refill_template_name'),
      graphVersion: readString(settings, 'graph_version'),
      attachPdf: readBool(settings, 'attach_pdf'),
    });
    setTokenState(readSecretState(settings, 'access_token'));
  }

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    setLoading(true);
    Promise.all([
      getIntegrationSettings(token, 'whatsapp'),
      getIntegrationSettings(token, 'notifications'),
      getRefillReminderStatus(token),
    ])
      .then(([settings, notifications, refill]) => {
        if (cancelled) return;
        applySettings(settings);
        applyNotifications(notifications);
        setRefillStatus(refill);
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
      refill_template_name: textOrNull(form.refillTemplateName),
      graph_version: textOrNull(form.graphVersion),
      attach_pdf: form.attachPdf,
    };
    // A blank token field means "keep what is stored", so the key is omitted entirely
    // rather than sent as null (which would clear it).
    if (form.accessToken.trim() !== '') {
      patch.access_token = form.accessToken.trim();
    }

    const day = Number(notify.refillSendDay);
    const hour = Number(notify.refillSendHour);
    const minRupees = Number(notify.minTotalRupees);
    if (!Number.isInteger(day) || day < 1 || day > 28) {
      setError('Refill send day must be a whole number from 1 to 28.');
      setSaving(false);
      return;
    }
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
      setError('Refill send hour must be a whole number from 0 to 23.');
      setSaving(false);
      return;
    }
    if (!Number.isFinite(minRupees) || minRupees < 0) {
      setError('Minimum bill amount must be zero or more.');
      setSaving(false);
      return;
    }
    const notifyPatch: NotificationsSettingsPatch = {
      on_sale_completed: notify.onSaleCompleted,
      min_total_paise: Math.round(minRupees * 100),
      refill_enabled: notify.refillEnabled,
      refill_send_day: day,
      refill_send_hour: hour,
    };

    try {
      // WhatsApp first: the server refuses to enable refill reminders until the refill
      // template name is stored.
      applySettings(await updateIntegrationSettings(token, 'whatsapp', patch));
      applyNotifications(await updateIntegrationSettings(token, 'notifications', notifyPatch));
      setRefillStatus(await getRefillReminderStatus(token));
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
                placeholder="v26.0"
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
            <label className="settings-toggle">
              <input
                type="checkbox"
                checked={notify.onSaleCompleted}
                onChange={(e) => setNotify({ ...notify, onSaleCompleted: e.target.checked })}
                disabled={busy}
              />
              Send a message for every completed bill
            </label>
            <label>
              Minimum bill amount (₹)
              <input
                type="number"
                min="0"
                step="1"
                value={notify.minTotalRupees}
                onChange={(e) => setNotify({ ...notify, minTotalRupees: e.target.value })}
                disabled={busy}
              />
            </label>
          </div>

          <h3 className="settings-section-title">Monthly refill reminders</h3>
          <p className="settings-section-hint">
            Once a month, customers who agreed to refill reminders get a WhatsApp message naming
            the medicines they bought recently. Customers opt in or out on the Customers screen or
            at POS checkout; nobody is messaged without opting in. The medicine list comes from
            purchase history and is a reminder, not medical advice. Uses its own approved Meta
            template with three body variables, in this order: shop name, customer name,
            medicines. Meta charges per message.
          </p>
          <div className="settings-grid-2">
            <label className="settings-toggle">
              <input
                type="checkbox"
                checked={notify.refillEnabled}
                onChange={(e) => setNotify({ ...notify, refillEnabled: e.target.checked })}
                disabled={busy}
              />
              Send monthly refill reminders
            </label>
            <label>
              Refill template name
              <input
                value={form.refillTemplateName}
                placeholder="refill_reminder"
                onChange={(e) => setForm({ ...form, refillTemplateName: e.target.value })}
                disabled={busy}
              />
            </label>
            <label>
              Send on day of month (1–28)
              <input
                type="number"
                min="1"
                max="28"
                step="1"
                value={notify.refillSendDay}
                onChange={(e) => setNotify({ ...notify, refillSendDay: e.target.value })}
                disabled={busy}
              />
            </label>
            <label>
              Send from hour (0–23, India time)
              <input
                type="number"
                min="0"
                max="23"
                step="1"
                value={notify.refillSendHour}
                onChange={(e) => setNotify({ ...notify, refillSendHour: e.target.value })}
                disabled={busy}
              />
            </label>
          </div>

          {refillStatus ? (
            <>
              {refillStatus.configIssues.length > 0 ? (
                <p className="error">
                  Refill reminders cannot be sent yet: {refillStatus.configIssues.join(' ')}
                </p>
              ) : null}
              <p className="settings-section-hint">
                Last scheduler check:{' '}
                {refillStatus.lastRun
                  ? `${new Date(refillStatus.lastRun.at).toLocaleString()} (${refillStatus.lastRun.outcome}, ${refillStatus.lastRun.enqueued} queued)`
                  : 'none since the server started'}
                .
              </p>
              <p className="settings-section-hint">
                Reminders so far — pending {refillStatus.counts.pending + refillStatus.counts.sending},
                sent {refillStatus.counts.sent}, failed {refillStatus.counts.failed}, skipped{' '}
                {refillStatus.counts.skipped}.
              </p>
              {refillStatus.recent.length > 0 ? (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th className="col-center">Month</th>
                        <th>Customer</th>
                        <th>Phone</th>
                        <th className="col-center">Status</th>
                        <th>Note</th>
                      </tr>
                    </thead>
                    <tbody>
                      {refillStatus.recent.map((row) => (
                        <tr key={row.id}>
                          <td className="col-center">{row.period}</td>
                          <td>{row.customerName}</td>
                          <td>{row.recipient}</td>
                          <td className="col-center">{row.status}</td>
                          <td>{row.lastError ?? ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </>
          ) : null}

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

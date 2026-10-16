import { useEffect, useState } from 'react';
import {
  clearNotificationCredentials,
  getNotificationCredentials,
  getNotificationSettings,
  saveNotificationCredentials,
  sendTestNotification,
  updateNotificationSettings,
  type CredentialProviderView,
  type CredentialsView,
  type NotificationChannelStatus,
  type NotificationSettingsView,
  type NotificationState,
} from '../api/admin-api.js';
import { getAdminToken } from '../lib/admin-session.js';
import { ApiError } from '../../api/client.js';

type Channel = 'email' | 'whatsapp';
type SettingsMap = NotificationSettingsView['settings'];

const CHANNELS: Array<{ id: Channel; title: string; provider: string; targetLabel: string }> = [
  { id: 'email', title: 'Email', provider: 'SMTP', targetLabel: 'Test email address' },
  { id: 'whatsapp', title: 'WhatsApp', provider: 'Meta WhatsApp Cloud API', targetLabel: 'Test mobile number' },
];

const EVENTS: Array<{ id: 'signup_otp' | 'welcome'; title: string }> = [
  { id: 'signup_otp', title: 'Signup OTP' },
  { id: 'welcome', title: 'Welcome / Pharmacy Code' },
];

const STATE_LABEL: Record<NotificationState, string> = {
  not_configured: 'Not configured',
  disabled: 'Disabled',
  sandbox: 'Sandbox — logs only',
  live: 'Live',
};

const STATE_COLOR: Record<NotificationState, { bg: string; fg: string }> = {
  not_configured: { bg: '#f1f5f9', fg: '#475569' },
  disabled: { bg: '#f1f5f9', fg: '#475569' },
  sandbox: { bg: '#fef3c7', fg: '#92400e' },
  live: { bg: '#dcfce7', fg: '#166534' },
};

const REASON_LABEL: Record<string, string> = {
  global_mode_sandbox: 'the server has NOTIFY_MODE set to sandbox',
  channel_disabled: 'this channel is disabled',
  channel_mode_sandbox: 'this channel is in sandbox mode',
  event_disabled: 'this event is switched off',
  not_configured: 'the server has no credentials for this channel',
};

const cardStyle = { border: '1px solid #e2e8f0', borderRadius: 12, padding: 16, background: '#fff' } as const;
const buttonStyle = {
  padding: '8px 14px',
  borderRadius: 8,
  border: '1px solid #cbd5e1',
  background: '#fff',
  cursor: 'pointer',
} as const;

interface ConnectionField {
  key: string;
  label: string;
  kind: 'text' | 'number' | 'bool' | 'secret';
  placeholder?: string;
}

const CONNECTION_FIELDS: Record<Channel, ConnectionField[]> = {
  email: [
    { key: 'host', label: 'SMTP host', kind: 'text', placeholder: 'smtp.example.com' },
    { key: 'port', label: 'Port', kind: 'number', placeholder: '587' },
    { key: 'secure', label: 'Use SSL/TLS (usually port 465)', kind: 'bool' },
    { key: 'username', label: 'Username', kind: 'text' },
    { key: 'password', label: 'Password', kind: 'secret' },
    { key: 'from_address', label: 'From address', kind: 'text', placeholder: 'no-reply@example.com' },
    { key: 'from_name', label: 'From name (optional)', kind: 'text' },
  ],
  whatsapp: [
    { key: 'phone_number_id', label: 'Phone number ID', kind: 'text' },
    { key: 'business_account_id', label: 'Business account ID (optional)', kind: 'text' },
    { key: 'access_token', label: 'Access token', kind: 'secret' },
    { key: 'otp_template', label: 'OTP template name', kind: 'text' },
    { key: 'welcome_template', label: 'Welcome template name (optional)', kind: 'text' },
    { key: 'otp_button', label: 'OTP template has a copy-code button', kind: 'bool' },
    { key: 'template_lang', label: 'Template language (optional)', kind: 'text', placeholder: 'en' },
    { key: 'graph_version', label: 'Graph API version (optional)', kind: 'text', placeholder: 'v21.0' },
  ],
};

const SOURCE_LABEL = {
  database: 'Using the details saved here (encrypted)',
  environment: 'Using the server environment (.env)',
  none: 'No connection details yet',
} as const;

function initialDraft(channel: Channel, view: CredentialProviderView): Record<string, string | boolean> {
  const draft: Record<string, string | boolean> = {};
  for (const field of CONNECTION_FIELDS[channel]) {
    const stored = view.fields[field.key];
    if (field.kind === 'bool') {
      // Unset means "default": email secure = off, WhatsApp copy-code button = on.
      draft[field.key] = stored?.value ? stored.value === 'true' : channel === 'whatsapp';
    } else if (field.kind === 'secret') {
      draft[field.key] = '';
    } else {
      draft[field.key] = stored?.value ?? '';
    }
  }
  return draft;
}

/** Connection details for one provider. A saved secret is never shown or returned: the box stays
 *  empty and "Saved" is all the server ever reports. Leaving it blank keeps it; typing replaces it. */
function ConnectionSection(props: {
  channel: Channel;
  view: CredentialProviderView;
  encryptionConfigured: boolean;
  onChanged: (next: CredentialsView) => void;
}) {
  const { channel, view } = props;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Record<string, string | boolean>>(() => initialDraft(channel, view));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(initialDraft(channel, view));
  }, [channel, view]);

  async function save() {
    const token = getAdminToken();
    if (!token) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const fields: Record<string, string | number | boolean | null> = {};
      for (const field of CONNECTION_FIELDS[channel]) {
        const value = draft[field.key];
        if (field.kind === 'secret') {
          if (typeof value === 'string' && value !== '') fields[field.key] = value;
        } else if (field.kind === 'bool') {
          fields[field.key] = value === true;
        } else if (field.kind === 'number') {
          fields[field.key] = typeof value === 'string' && value.trim() !== '' ? Number(value) : null;
        } else {
          fields[field.key] = typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
        }
      }
      props.onChanged(await saveNotificationCredentials(token, channel, fields));
      setMessage('Saved. Secrets are encrypted and are not shown again.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save');
    } finally {
      setBusy(false);
    }
  }

  async function useEnvironment() {
    if (!window.confirm('Remove the details saved here and go back to the server environment (.env) for this channel?')) return;
    const token = getAdminToken();
    if (!token) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      props.onChanged(await clearNotificationCredentials(token, channel));
      setMessage('Saved details removed.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to remove');
    } finally {
      setBusy(false);
    }
  }

  const hasSavedValues = Object.values(view.fields).some((f) => f.configured);

  return (
    <div style={{ borderTop: '1px solid #e2e8f0', marginTop: 12, paddingTop: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13, color: '#334155' }}>
          <strong>Connection:</strong> {SOURCE_LABEL[view.source]}
          {!view.databaseComplete && hasSavedValues ? ' — saved details are incomplete, so they are not used yet' : ''}
        </span>
        <button type="button" style={buttonStyle} onClick={() => setOpen((o) => !o)}>
          {open ? 'Hide' : 'Edit connection'}
        </button>
      </div>

      {open ? (
        <div style={{ marginTop: 12, display: 'grid', gap: 10 }}>
          {!props.encryptionConfigured ? (
            <p style={{ margin: 0, color: '#92400e', fontSize: 13 }}>
              Secrets cannot be saved: the server has no SETTINGS_ENCRYPTION_KEY. Plain fields can still be saved.
            </p>
          ) : null}
          {CONNECTION_FIELDS[channel].map((field) => {
            const stored = view.fields[field.key];
            if (field.kind === 'bool') {
              return (
                <label key={field.key} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14 }}>
                  <input
                    type="checkbox"
                    checked={draft[field.key] === true}
                    disabled={busy}
                    onChange={(e) => setDraft((d) => ({ ...d, [field.key]: e.target.checked }))}
                  />
                  {field.label}
                </label>
              );
            }
            return (
              <label key={field.key} style={{ display: 'grid', gap: 4, fontSize: 13, color: '#475569' }}>
                <span>
                  {field.label}
                  {field.kind === 'secret' && stored?.configured ? (
                    <strong style={{ marginLeft: 8, color: '#166534' }}>Saved ✓</strong>
                  ) : null}
                </span>
                <input
                  type={field.kind === 'secret' ? 'password' : field.kind === 'number' ? 'number' : 'text'}
                  autoComplete={field.kind === 'secret' ? 'new-password' : 'off'}
                  value={String(draft[field.key] ?? '')}
                  disabled={busy}
                  placeholder={
                    field.kind === 'secret'
                      ? stored?.configured
                        ? '•••••••• (leave blank to keep, type to replace)'
                        : 'Not set'
                      : field.placeholder
                  }
                  onChange={(e) => setDraft((d) => ({ ...d, [field.key]: e.target.value }))}
                  style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 14 }}
                />
              </label>
            );
          })}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              disabled={busy}
              onClick={() => void save()}
              style={{ ...buttonStyle, background: '#0f172a', color: '#fff', border: 'none' }}
            >
              {busy ? 'Saving…' : 'Save connection'}
            </button>
            {hasSavedValues ? (
              <button type="button" style={buttonStyle} disabled={busy} onClick={() => void useEnvironment()}>
                Use server environment instead
              </button>
            ) : null}
          </div>
          {message ? <p style={{ margin: 0, fontSize: 13, color: '#166534' }}>{message}</p> : null}
          {error ? <p style={{ margin: 0, fontSize: 13, color: '#b91c1c' }}>{error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

function Toggle(props: { checked: boolean; disabled?: boolean; label: string; onChange: (next: boolean) => void }) {
  return (
    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: props.disabled ? 'default' : 'pointer' }}>
      <input
        type="checkbox"
        checked={props.checked}
        disabled={props.disabled}
        onChange={(e) => props.onChange(e.target.checked)}
        aria-label={props.label}
      />
      <span style={{ fontWeight: 600, color: props.checked ? '#166534' : '#64748b' }}>{props.checked ? 'ON' : 'OFF'}</span>
    </label>
  );
}

export function NotificationsPage() {
  const [view, setView] = useState<NotificationSettingsView | null>(null);
  const [credentials, setCredentials] = useState<CredentialsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [targets, setTargets] = useState<Record<Channel, string>>({ email: '', whatsapp: '' });
  const [testing, setTesting] = useState<Channel | null>(null);
  const [testResult, setTestResult] = useState<Record<Channel, string | null>>({ email: null, whatsapp: null });

  useEffect(() => {
    const token = getAdminToken();
    if (!token) return;
    getNotificationSettings(token)
      .then(setView)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load notification settings'));
    getNotificationCredentials(token)
      .then(setCredentials)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load connection details'));
  }, []);

  /** Saving or clearing connection details can change a channel's status, so refresh it too. */
  async function onCredentialsChanged(next: CredentialsView) {
    setCredentials(next);
    const token = getAdminToken();
    if (token) setView(await getNotificationSettings(token));
  }

  async function save(patch: SettingsMap) {
    const token = getAdminToken();
    if (!token) return;
    setSaving(true);
    setError(null);
    try {
      setView(await updateNotificationSettings(token, patch));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save');
    } finally {
      setSaving(false);
    }
  }

  function changeMode(channel: Channel, mode: 'sandbox' | 'live') {
    if (mode === 'live') {
      const ok = window.confirm(
        `Switch ${channel === 'email' ? 'Email' : 'WhatsApp'} to LIVE?\n\nReal messages may be sent and the provider may charge for them. ` +
          'Nothing is sent unless the server also has NOTIFY_MODE=live and the credentials are configured.',
      );
      if (!ok) return;
    }
    void save({ [`${channel}.mode`]: mode });
  }

  async function runTest(channel: Channel) {
    const token = getAdminToken();
    if (!token) return;
    setTesting(channel);
    setTestResult((prev) => ({ ...prev, [channel]: null }));
    try {
      const result = await sendTestNotification(token, channel, targets[channel]);
      const message = result.sent
        ? 'Test message sent.'
        : `Not sent — ${
            result.reason?.startsWith('delivery_failed')
              ? `the provider rejected it (${result.reason.replace('delivery_failed: ', '')})`
              : (REASON_LABEL[result.reason ?? ''] ?? 'the gate is closed')
          }. It was logged on the server instead.`;
      setTestResult((prev) => ({ ...prev, [channel]: message }));
    } catch (err) {
      setTestResult((prev) => ({ ...prev, [channel]: err instanceof ApiError ? err.message : 'Test failed' }));
    } finally {
      setTesting(null);
    }
  }

  function renderChannel(def: (typeof CHANNELS)[number]) {
    const status: NotificationChannelStatus = view!.status[def.id];
    const color = STATE_COLOR[status.state];
    return (
      <div key={def.id} style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <h2 style={{ margin: 0, fontSize: 16 }}>{def.title}</h2>
          <span style={{ background: color.bg, color: color.fg, borderRadius: 999, padding: '2px 10px', fontSize: 12, fontWeight: 600 }}>
            {STATE_LABEL[status.state]}
          </span>
        </div>
        <dl style={{ display: 'grid', gridTemplateColumns: '110px 1fr', gap: '8px 12px', margin: '12px 0' }}>
          <dt style={{ color: '#64748b' }}>Provider</dt>
          <dd style={{ margin: 0 }}>{def.provider}</dd>
          <dt style={{ color: '#64748b' }}>Credentials</dt>
          <dd style={{ margin: 0 }}>{status.configured ? 'Configured' : 'Not configured'}</dd>
          <dt style={{ color: '#64748b' }}>Enabled</dt>
          <dd style={{ margin: 0 }}>
            <Toggle
              checked={status.enabled}
              disabled={saving}
              label={`${def.title} enabled`}
              onChange={(next) => void save({ [`${def.id}.enabled`]: next })}
            />
          </dd>
          <dt style={{ color: '#64748b' }}>Mode</dt>
          <dd style={{ margin: 0 }}>
            <select
              value={status.mode}
              disabled={saving}
              onChange={(e) => changeMode(def.id, e.target.value as 'sandbox' | 'live')}
              aria-label={`${def.title} mode`}
            >
              <option value="sandbox">Sandbox</option>
              <option value="live">Live</option>
            </select>
          </dd>
        </dl>

        {credentials ? (
          <ConnectionSection
            channel={def.id}
            view={credentials[def.id]}
            encryptionConfigured={credentials.encryptionConfigured}
            onChanged={(next) => void onCredentialsChanged(next)}
          />
        ) : null}

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          <input
            value={targets[def.id]}
            onChange={(e) => setTargets((prev) => ({ ...prev, [def.id]: e.target.value }))}
            placeholder={def.targetLabel}
            aria-label={def.targetLabel}
            style={{ flex: 1, minWidth: 180, padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1' }}
          />
          <button
            type="button"
            style={buttonStyle}
            disabled={testing !== null || targets[def.id].trim().length === 0}
            onClick={() => void runTest(def.id)}
          >
            {testing === def.id ? 'Sending…' : `Send test ${def.id === 'email' ? 'email' : 'WhatsApp'}`}
          </button>
        </div>
        {testResult[def.id] ? <p style={{ margin: '8px 0 0', fontSize: 13, color: '#334155' }}>{testResult[def.id]}</p> : null}
      </div>
    );
  }

  return (
    <div style={{ padding: 24, maxWidth: 960 }}>
      <h1 style={{ margin: '0 0 4px', fontSize: 20 }}>Notifications</h1>
      <p style={{ margin: '0 0 16px', color: '#64748b', fontSize: 14 }}>
        Controls for the messages sent before a pharmacy exists (signup codes and the welcome message).
        Everything starts disabled. When a message is not sent, the signup code is written to the server log instead, so signup still works in development.
      </p>

      {error ? <p style={{ color: '#b91c1c' }}>{error}</p> : null}
      {!view && !error ? <p>Loading…</p> : null}

      {view ? (
        <>
          <div
            style={{
              ...cardStyle,
              marginBottom: 16,
              background: view.status.globalMode === 'live' ? '#f0fdf4' : '#fffbeb',
              fontSize: 14,
            }}
          >
            <strong>Server mode: {view.status.globalMode === 'live' ? 'LIVE' : 'SANDBOX'}</strong> — the <code>NOTIFY_MODE</code> setting on the server is the master switch.
            {view.status.globalMode === 'live'
              ? ' Messages can be sent when a channel and event below are on.'
              : ' While it is sandbox nothing is sent, whatever is switched on below.'}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
            {CHANNELS.map(renderChannel)}
          </div>

          <div style={{ ...cardStyle, marginTop: 16 }}>
            <h2 style={{ margin: '0 0 8px', fontSize: 16 }}>Notification events</h2>
            <div className="table-wrap">
              <table className="admin-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>
                    <th style={{ padding: 8 }}>Event</th>
                    <th style={{ padding: 8 }}>Email</th>
                    <th style={{ padding: 8 }}>WhatsApp</th>
                  </tr>
                </thead>
                <tbody>
                  {EVENTS.map((event) => (
                    <tr key={event.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: 8 }} data-label="Event">{event.title}</td>
                      {CHANNELS.map((channel) => (
                        <td key={channel.id} style={{ padding: 8 }} data-label={channel.title}>
                          <Toggle
                            checked={view.settings[`event.${event.id}.${channel.id}`] === true}
                            disabled={saving}
                            label={`${event.title} by ${channel.title}`}
                            onChange={(next) => void save({ [`event.${event.id}.${channel.id}`]: next })}
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                  <tr>
                    <td style={{ padding: 8, color: '#64748b' }} data-label="Event">Password reset</td>
                    <td style={{ padding: 8, color: '#64748b' }} colSpan={2}>Not available yet — no password-reset message exists.</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <p style={{ margin: '16px 0 0', color: '#64748b', fontSize: 13 }}>
            Connection details can be saved here (secrets are encrypted and never shown again) or come from the server environment (.env) when nothing complete is saved here.
            A message goes out only when all of these are true: server mode is Live, the channel is enabled and set to Live, the event is on, and a connection is configured.
          </p>
        </>
      ) : null}
    </div>
  );
}

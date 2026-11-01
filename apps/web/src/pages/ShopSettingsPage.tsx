import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  getSettings,
  listLogoHistory,
  updateSettings,
  uploadShopLogo,
  type LogoHistoryEntry,
  type ReceiptHeaderConfig,
  type ShopSettings,
} from '../api/pos-api.js';
import { apiRequestBlob, ApiError } from '../api/client.js';
import {
  canConfigureIntegrations,
  WhatsappSettingsSection,
} from '../components/WhatsappSettingsSection.js';
import { EmailSettingsSection } from '../components/EmailSettingsSection.js';
import { LoyaltySettingsSection } from '../components/LoyaltySettingsSection.js';
import { TerminalsSection } from '../components/TerminalsSection.js';
import { UsersSection } from '../components/UsersSection.js';
import { SubscriptionSection } from '../components/SubscriptionSection.js';
import { getAccessToken, userHasPermission } from '../lib/session.js';
import { applyTheme, getStoredTheme, THEMES, type ThemeId } from '../lib/theme.js';

export type SettingsTab = 'info' | 'print' | 'loyalty' | 'whatsapp' | 'email' | 'terminals' | 'users' | 'subscription' | 'theme';

interface ShopSettingsPageProps {
  onBack: () => void;
  onSaved?: (name: string) => void;
  /** Tab to open first (the expiry banner opens Subscription). */
  initialTab?: SettingsTab;
}

// Mirrors the server defaults (header-config.ts) so the form has something
// complete to edit before the first GET resolves, and so a shop that has never
// saved a header still shows the shipped values rather than empty controls.
const DEFAULT_HEADER: ReceiptHeaderConfig = {
  tagline: null,
  email: null,
  website: null,
  documentTitle: 'TAX INVOICE',
  footerNote: 'Thank You! Visit Again.',
  alignment: 'center',
  showLogo: true,
  showAddress: true,
  showPhone: true,
  showEmail: true,
  showWebsite: true,
  showGst: true,
  showDrugLicense: true,
  showPatientBlock: true,
};

// The lines the header can hide, paired with the value each one prints. Driving
// the toggle list from data keeps the checkboxes and the preview in step.
type HeaderToggleKey = {
  [K in keyof ReceiptHeaderConfig]: ReceiptHeaderConfig[K] extends boolean ? K : never;
}[keyof ReceiptHeaderConfig];

const HEADER_TOGGLES: Array<{ key: HeaderToggleKey; label: string }> = [
  { key: 'showLogo', label: 'Logo' },
  { key: 'showAddress', label: 'Address' },
  { key: 'showPhone', label: 'Phone' },
  { key: 'showEmail', label: 'Email' },
  { key: 'showWebsite', label: 'Website' },
  { key: 'showGst', label: 'GST Number' },
  { key: 'showDrugLicense', label: 'Drug Licence' },
  { key: 'showPatientBlock', label: 'Patient / Bill details' },
];

// One past logo. Fetched with the bearer token (an <img src> cannot send it) and held as a
// blob URL that is revoked on unmount.
function LogoHistoryThumb({ token, id }: { token: string; id: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let objectUrl: string | null = null;
    let cancelled = false;
    apiRequestBlob(`/v1/settings/logo/history/${id}`, token)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => {
        // file may be missing on disk; leave the thumbnail empty
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [token, id]);
  return (
    <div className="settings-logo-preview">
      {url ? <img src={url} alt="Past shop logo" /> : <span className="settings-logo-placeholder">?</span>}
    </div>
  );
}

export function ShopSettingsPage({ onBack, onSaved, initialTab = 'info' }: ShopSettingsPageProps) {
  const token = getAccessToken();

  const [settings, setSettings] = useState<ShopSettings | null>(null);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [gstNumber, setGstNumber] = useState('');
  const [drugLicenseNumber, setDrugLicenseNumber] = useState('');
  const [invoicePrefix, setInvoicePrefix] = useState('');
  const [header, setHeader] = useState<ReceiptHeaderConfig>(DEFAULT_HEADER);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [logoPreviewUrl, setLogoPreviewUrl] = useState<string | null>(null);
  const [logoFileName, setLogoFileName] = useState<string | null>(null);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [logoHistory, setLogoHistory] = useState<LogoHistoryEntry[]>([]);
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [theme, setTheme] = useState<ThemeId>(getStoredTheme);
  const logoObjectUrlRef = useRef<string | null>(null);
  const logoInputRef = useRef<HTMLInputElement>(null);

  function setLogoPreviewFromBlob(blob: Blob) {
    if (logoObjectUrlRef.current) URL.revokeObjectURL(logoObjectUrlRef.current);
    const url = URL.createObjectURL(blob);
    logoObjectUrlRef.current = url;
    setLogoPreviewUrl(url);
  }

  useEffect(() => {
    if (!token) return;
    getSettings(token)
      .then((data) => {
        setSettings(data);
        setName(data.name);
        setAddress(data.address ?? '');
        setPhone(data.phone ?? '');
        setGstNumber(data.gstNumber ?? '');
        setDrugLicenseNumber(data.drugLicenseNumber ?? '');
        setInvoicePrefix(data.invoicePrefix);
        setHeader(data.receiptHeader ?? DEFAULT_HEADER);
        if (data.logoPath) {
          apiRequestBlob('/v1/settings/logo', token)
            .then(setLogoPreviewFromBlob)
            .catch(() => {
              // logo file may be missing on disk; ignore and leave preview empty
            });
        }
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load settings'))
      .finally(() => setLoading(false));

    listLogoHistory(token)
      .then(setLogoHistory)
      .catch(() => {
        // history is informational; the form still works without it
      });

    return () => {
      if (logoObjectUrlRef.current) URL.revokeObjectURL(logoObjectUrlRef.current);
    };
  }, [token]);

  async function handleLogoChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !token) return;

    setUploadingLogo(true);
    setError(null);
    setStatus(null);
    try {
      await uploadShopLogo(token, file);
      setLogoPreviewFromBlob(file);
      setLogoFileName(file.name);
      setStatus('Logo updated');
      listLogoHistory(token)
        .then(setLogoHistory)
        .catch(() => {});
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to upload logo');
    } finally {
      setUploadingLogo(false);
    }
  }

  function patchHeader(patch: Partial<ReceiptHeaderConfig>) {
    setHeader((current) => ({ ...current, ...patch }));
  }

  // Empty text fields are sent as null, not "": null is how the renderers are
  // told to print nothing on that line.
  function headerText(value: string): string | null {
    return value.trim() ? value.trim() : null;
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!token) return;

    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      const updated = await updateSettings(token, {
        name,
        address: address || null,
        phone: phone || null,
        gstNumber: gstNumber || null,
        drugLicenseNumber: drugLicenseNumber || null,
        invoicePrefix,
        receiptHeader: header,
      });
      setSettings(updated);
      // Show what the server actually stored, not what was typed.
      setName(updated.name);
      setAddress(updated.address ?? '');
      setPhone(updated.phone ?? '');
      setGstNumber(updated.gstNumber ?? '');
      setDrugLicenseNumber(updated.drugLicenseNumber ?? '');
      setInvoicePrefix(updated.invoicePrefix);
      setHeader(updated.receiptHeader ?? header);
      onSaved?.(updated.name);
      setStatus('Settings saved');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  }

  const showWhatsapp = canConfigureIntegrations();
  const tabs: Array<{ id: SettingsTab; label: string }> = [
    { id: 'info', label: 'Pharmacy Info' },
    { id: 'print', label: 'Print Header' },
    ...(userHasPermission('settings.update') ? [{ id: 'loyalty' as const, label: 'Loyalty' }] : []),
    ...(showWhatsapp ? [{ id: 'whatsapp' as const, label: 'WhatsApp' }] : []),
    ...(showWhatsapp ? [{ id: 'email' as const, label: 'Email report' }] : []),
    ...(userHasPermission('terminals.manage') ? [{ id: 'terminals' as const, label: 'POS Terminals' }] : []),
    ...(userHasPermission('users.manage') ? [{ id: 'users' as const, label: 'Users' }] : []),
    ...(userHasPermission('subscription.manage') ? [{ id: 'subscription' as const, label: 'Subscription' }] : []),
    { id: 'theme', label: 'Theme' },
  ];

  return (
    <div className="pos-shell">
      <header className="pos-header">
        <div>
          <h1>Shop Settings</h1>
          <p>Store identity shown on every invoice</p>
        </div>
        <div className="header-actions">
          <button type="button" className="ghost" onClick={onBack}>
            Back to POS
          </button>
        </div>
      </header>

      <main className="settings-main">
        <section className="panel settings-card">
          {loading ? (
            <p className="muted">Loading…</p>
          ) : (
            <>
            <div className="settings-tabs" role="tablist">
              {tabs.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.id}
                  className={`settings-tab${tab === t.id ? ' active' : ''}`}
                  onClick={() => {
                    setTab(t.id);
                    setStatus(null);
                    setError(null);
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {tab === 'info' || tab === 'print' ? (
            <form onSubmit={handleSubmit} className="settings-form">
              {tab === 'info' ? (
              <>
              <div className="settings-logo-row">
                <div className="settings-logo-preview">
                  {logoPreviewUrl ? (
                    <img src={logoPreviewUrl} alt="Shop logo" />
                  ) : (
                    <span className="settings-logo-placeholder">{name ? name.charAt(0).toUpperCase() : '?'}</span>
                  )}
                </div>
                <div
                  className={`file-upload settings-logo-upload${uploadingLogo ? ' file-upload-busy' : ''}`}
                >
                  <span className="file-upload-label">Shop Logo</span>
                  <input
                    ref={logoInputRef}
                    className="file-upload-input"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    disabled={uploadingLogo}
                    onChange={handleLogoChange}
                  />
                  <div className="file-upload-row">
                    <button
                      type="button"
                      className="file-upload-btn"
                      disabled={uploadingLogo}
                      onClick={() => logoInputRef.current?.click()}
                    >
                      {uploadingLogo ? 'Uploading…' : 'Choose File'}
                    </button>
                    <span className="file-upload-name">
                      {logoFileName ?? (logoPreviewUrl ? 'Current logo' : 'PNG, JPG or WEBP')}
                    </span>
                  </div>
                </div>
              </div>

              {logoHistory.length > 0 && token ? (
                <div className="settings-section">
                  <h3 className="settings-section-title">Logo History</h3>
                  <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
                    {logoHistory.map((entry) => (
                      <li key={entry.id} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                        <LogoHistoryThumb token={token} id={entry.id} />
                        <div>
                          <div>
                            {entry.originalName ?? entry.fileName}
                            {entry.isCurrent ? ' · Current' : ''}
                          </div>
                          <div className="muted">
                            {new Date(entry.uploadedAt).toLocaleString()}
                            {entry.uploadedByName ? ` · ${entry.uploadedByName}` : ''}
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className="settings-section">
                <h3 className="settings-section-title">Store Identity</h3>
                <div className="settings-grid-2">
                  <label>
                    Shop Name
                    <input value={name} onChange={(e) => setName(e.target.value)} disabled={saving} />
                  </label>
                  <label>
                    Invoice Prefix
                    <input
                      value={invoicePrefix}
                      onChange={(e) => setInvoicePrefix(e.target.value)}
                      disabled={saving}
                    />
                  </label>
                </div>
              </div>

              <div className="settings-section">
                <h3 className="settings-section-title">Contact</h3>
                <div className="settings-grid-2">
                  <label>
                    Address
                    <input value={address} onChange={(e) => setAddress(e.target.value)} disabled={saving} />
                  </label>
                  <label>
                    Phone
                    <input value={phone} onChange={(e) => setPhone(e.target.value)} disabled={saving} />
                  </label>
                </div>
              </div>

              <div className="settings-section">
                <h3 className="settings-section-title">Compliance</h3>
                <div className="settings-grid-2">
                  <label>
                    GST Number
                    <input value={gstNumber} onChange={(e) => setGstNumber(e.target.value)} disabled={saving} />
                  </label>
                  <label>
                    Drug License Number
                    <input
                      value={drugLicenseNumber}
                      onChange={(e) => setDrugLicenseNumber(e.target.value)}
                      disabled={saving}
                    />
                  </label>
                </div>
              </div>

              </>
              ) : (
              <div className="settings-section">
                <h3 className="settings-section-title">Print Header</h3>
                <p className="settings-section-hint">
                  These values are what the invoice PDF and the 80mm receipt print at the top of every
                  bill. Leave a field blank to print nothing on that line.
                </p>

                <div className="settings-grid-2">
                  <label>
                    Document Title
                    <input
                      value={header.documentTitle ?? ''}
                      placeholder="TAX INVOICE"
                      onChange={(e) => patchHeader({ documentTitle: headerText(e.target.value) })}
                      disabled={saving}
                    />
                  </label>
                  <label>
                    Header Alignment
                    <select
                      value={header.alignment}
                      onChange={(e) => patchHeader({ alignment: e.target.value === 'left' ? 'left' : 'center' })}
                      disabled={saving}
                    >
                      <option value="center">Centered</option>
                      <option value="left">Left (logo beside name)</option>
                    </select>
                  </label>
                  <label>
                    Tagline
                    <input
                      value={header.tagline ?? ''}
                      placeholder="e.g. Your neighbourhood pharmacy"
                      onChange={(e) => patchHeader({ tagline: headerText(e.target.value) })}
                      disabled={saving}
                    />
                  </label>
                  <label>
                    Email
                    <input
                      value={header.email ?? ''}
                      onChange={(e) => patchHeader({ email: headerText(e.target.value) })}
                      disabled={saving}
                    />
                  </label>
                  <label>
                    Website
                    <input
                      value={header.website ?? ''}
                      onChange={(e) => patchHeader({ website: headerText(e.target.value) })}
                      disabled={saving}
                    />
                  </label>
                  <label>
                    Footer Note
                    <input
                      value={header.footerNote ?? ''}
                      placeholder="Thank You! Visit Again."
                      onChange={(e) => patchHeader({ footerNote: headerText(e.target.value) })}
                      disabled={saving}
                    />
                  </label>
                </div>

                <div className="settings-toggle-grid">
                  {HEADER_TOGGLES.map((toggle) => (
                    <label key={toggle.key} className="settings-toggle">
                      <input
                        type="checkbox"
                        checked={header[toggle.key]}
                        onChange={(e) => patchHeader({ [toggle.key]: e.target.checked } as Partial<ReceiptHeaderConfig>)}
                        disabled={saving}
                      />
                      <span>{toggle.label}</span>
                    </label>
                  ))}
                </div>

                {/* Preview mirrors the printed layout closely enough to judge
                    alignment and which lines survive the toggles — it is not a
                    pixel-exact copy of the PDF renderer. */}
                <div className={`header-preview header-preview-${header.alignment}`}>
                  <span className="header-preview-tag">Preview</span>
                  <div className="header-preview-top">
                    {header.showLogo && logoPreviewUrl ? (
                      <img className="header-preview-logo" src={logoPreviewUrl} alt="" />
                    ) : null}
                    <div className="header-preview-identity">
                      <div className="header-preview-name">{name || 'Shop Name'}</div>
                      {header.tagline ? <div className="header-preview-tagline">{header.tagline}</div> : null}
                      {/* Same labelled lines the A4 renderer prints — address and
                          phone as one sentence, licence and GST on the next. */}
                      <div className="header-preview-contact">
                        {[
                          header.showAddress && address ? `Store Address : ${address}` : '',
                          header.showPhone && phone ? `CONTACT NO:-${phone}` : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      </div>
                      <div className="header-preview-contact">
                        {[header.showEmail ? header.email ?? '' : '', header.showWebsite ? header.website ?? '' : '']
                          .filter(Boolean)
                          .join('   •   ')}
                      </div>
                      <div className="header-preview-contact">
                        {[
                          header.showDrugLicense && drugLicenseNumber
                            ? `Drug License Number : ${drugLicenseNumber}`
                            : '',
                          header.showGst && gstNumber ? `GST : ${gstNumber}` : '',
                        ]
                          .filter(Boolean)
                          .join(', ')}
                      </div>
                      {header.documentTitle ? (
                        <div className="header-preview-doctitle">{header.documentTitle}</div>
                      ) : null}
                    </div>
                  </div>
                  <div className="header-preview-rule" />
                  {/* Bill number and date lead the meta grid on the printed
                      invoice; only the patient rows follow the toggle. */}
                  <div className="header-preview-meta">
                    <span>Bill No.</span>
                    <span>Order Date</span>
                    {header.showPatientBlock ? (
                      <>
                        <span>Patient Name</span>
                        <span>Patient Contact Number</span>
                        <span>Patient Age</span>
                        <span>Address</span>
                        <span>Prescribed By</span>
                      </>
                    ) : null}
                    <span>Total Amount</span>
                  </div>
                </div>
              </div>
              )}

              {status ? <p className="status">{status}</p> : null}
              {error ? <p className="error">{error}</p> : null}

              <div className="settings-footer">
                <button type="submit" disabled={saving}>
                  {saving ? 'Saving…' : 'Save Settings'}
                </button>
              </div>
            </form>
            ) : null}

            {/* Integration credentials live in their own form against their own
                SUPER_ADMIN-gated endpoints, so this screen never fetches a WhatsApp token
                for a user who is not allowed to see one. The server enforces the same
                gate; the tab is also hidden when the user lacks it. */}
            {tab === 'loyalty' && settings && userHasPermission('settings.update') ? (
              <LoyaltySettingsSection initial={settings.loyalty} />
            ) : null}

            {tab === 'whatsapp' && settings && showWhatsapp ? (
              <WhatsappSettingsSection shopName={settings.name} />
            ) : null}

            {tab === 'email' && settings && showWhatsapp ? (
              <EmailSettingsSection shopName={settings.name} />
            ) : null}

            {tab === 'terminals' && userHasPermission('terminals.manage') ? <TerminalsSection /> : null}

            {tab === 'users' && userHasPermission('users.manage') ? <UsersSection /> : null}

            {tab === 'subscription' && userHasPermission('subscription.manage') ? <SubscriptionSection /> : null}

            {tab === 'theme' ? (
              <div className="settings-section">
                <h3 className="settings-section-title">Theme</h3>
                <p className="settings-section-hint">
                  Applies to this browser only and is saved immediately.
                </p>
                <div className="theme-grid">
                  {(Object.keys(THEMES) as ThemeId[]).map((id) => (
                    <button
                      key={id}
                      type="button"
                      className={`theme-card${theme === id ? ' selected' : ''}`}
                      aria-pressed={theme === id}
                      onClick={() => {
                        applyTheme(id);
                        setTheme(id);
                      }}
                    >
                      <span className="theme-card-swatch">
                        {THEMES[id].swatch.map((c) => (
                          <span key={c} style={{ background: c }} />
                        ))}
                      </span>
                      <span className="theme-card-name">
                        {THEMES[id].label}
                        {theme === id ? ' ✓' : ''}
                      </span>
                      <span className="theme-card-desc">{THEMES[id].description}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            </>
          )}
        </section>
      </main>
    </div>
  );
}

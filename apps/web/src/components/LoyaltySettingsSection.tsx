import { useState, type FormEvent } from 'react';
import { formatPaise } from '@retail-pos/shared-utils';
import { updateSettings, type LoyaltySettings } from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { parseRupeesToPaise } from '../lib/checkout.js';
import { getAccessToken } from '../lib/session.js';

interface LoyaltySettingsSectionProps {
  initial: LoyaltySettings;
}

/** Shop Settings → Loyalty (docs/domain/customer-loyalty.md). Its own form against the shared
 *  settings endpoint, sending only the `loyalty` keys so the other tabs' fields are untouched. */
export function LoyaltySettingsSection({ initial }: LoyaltySettingsSectionProps) {
  const token = getAccessToken();
  const [enabled, setEnabled] = useState(initial.enabled);
  const [pointsPer100, setPointsPer100] = useState(String(initial.pointsPer100));
  const [pointValue, setPointValue] = useState((initial.pointValuePaise / 100).toFixed(2));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const pointsNumber = /^\d{1,4}$/.test(pointsPer100.trim()) ? Number(pointsPer100.trim()) : null;
  const pointValuePaise = parseRupeesToPaise(pointValue);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!token) return;
    if (pointsNumber === null || pointValuePaise === null) {
      setError('Enter whole points per ₹100 and a valid rupee value for one point');
      return;
    }
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      const updated = await updateSettings(token, {
        loyalty: { enabled, pointsPer100: pointsNumber, pointValuePaise },
      });
      setEnabled(updated.loyalty.enabled);
      setPointsPer100(String(updated.loyalty.pointsPer100));
      setPointValue((updated.loyalty.pointValuePaise / 100).toFixed(2));
      setStatus('Loyalty settings saved');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save loyalty settings');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="settings-form">
      <div className="settings-section">
        <h3 className="settings-section-title">Loyalty points</h3>
        <p className="settings-section-hint">
          Customers with a name and phone on the bill earn points, and can redeem them as a discount
          on a later bill. Points are taken back if the bill is returned or voided.
        </p>

        <label className="settings-toggle">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          Enable loyalty points
        </label>

        <label>
          Points earned per ₹100 spent
          <input
            inputMode="numeric"
            value={pointsPer100}
            onChange={(e) => setPointsPer100(e.target.value)}
            placeholder="1"
          />
        </label>

        <label>
          Value of one point (₹)
          <input
            inputMode="decimal"
            value={pointValue}
            onChange={(e) => setPointValue(e.target.value)}
            placeholder="1.00"
          />
        </label>

        {pointsNumber !== null && pointValuePaise !== null && pointsNumber > 0 && pointValuePaise > 0 ? (
          <p className="muted">
            Example: a ₹1,000 bill earns {pointsNumber * 10} points, worth{' '}
            {formatPaise(pointsNumber * 10 * pointValuePaise)} on a later bill.
          </p>
        ) : null}
      </div>

      {error ? <p className="error">{error}</p> : null}
      {status ? <p className="success">{status}</p> : null}
      <button type="submit" disabled={saving}>
        {saving ? 'Saving…' : 'Save loyalty settings'}
      </button>
    </form>
  );
}

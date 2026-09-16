import { useEffect, useState } from 'react';
import { getTenant, listPlans, renewLicense, type LicensePlan, type TenantSummary } from '../api/admin-api.js';
import { getAdminToken } from '../lib/admin-session.js';
import { ApiError } from '../../api/client.js';

interface RenewLicensePageProps {
  tenantId: string;
  onDone: () => void;
}

function formatPaise(paise: number): string {
  return `₹${(paise / 100).toLocaleString('en-IN')}`;
}

export function RenewLicensePage({ tenantId, onDone }: RenewLicensePageProps) {
  const [tenant, setTenant] = useState<TenantSummary | null>(null);
  const [plans, setPlans] = useState<LicensePlan[]>([]);
  const [selectedPlan, setSelectedPlan] = useState<string | null>(null);
  const [paymentNote, setPaymentNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const token = getAdminToken();
    if (!token) return;
    Promise.all([getTenant(token, tenantId), listPlans(token)])
      .then(([t, p]) => {
        setTenant(t);
        setPlans(p);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load'));
  }, [tenantId]);

  async function handleRenew() {
    const token = getAdminToken();
    if (!token || !selectedPlan) return;
    setError(null);
    setBusy(true);
    try {
      const updated = await renewLicense(token, tenantId, selectedPlan, paymentNote || undefined);
      setTenant(updated);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Renewal failed');
    } finally {
      setBusy(false);
    }
  }

  if (!tenant) {
    return (
      <div style={{ padding: 24 }}>
        {error ? <p style={{ color: '#b91c1c' }}>{error}</p> : <p>Loading…</p>}
        <button type="button" onClick={onDone}>Back</button>
      </div>
    );
  }

  const renewablePlans = plans.filter((p) => p.renewable);

  return (
    <div style={{ padding: 24, maxWidth: 560 }}>
      <button type="button" onClick={onDone} style={{ marginBottom: 16 }}>← Back to tenant</button>
      <h1 style={{ fontSize: 20 }}>Renew license — {tenant.displayName}</h1>

      {tenant.currentLicense ? (
        <p style={{ color: '#64748b' }}>
          Current expiry: {new Date(tenant.currentLicense.expiresAt).toLocaleString()}
        </p>
      ) : null}

      <p style={{ fontSize: 13, color: '#64748b' }}>
        Payment is collected manually (UPI or cash) outside this app. Select the plan the
        pharmacy paid for, optionally note the payment reference, then confirm.
      </p>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 12 }}>
        {renewablePlans.map((plan) => (
          <label
            key={plan.code}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '10px 14px',
              borderRadius: 8,
              border: selectedPlan === plan.code ? '2px solid #0f172a' : '1px solid #cbd5e1',
              cursor: 'pointer',
            }}
          >
            <span>
              <input
                type="radio"
                name="plan"
                checked={selectedPlan === plan.code}
                onChange={() => setSelectedPlan(plan.code)}
                style={{ marginRight: 8 }}
              />
              {plan.displayName} ({plan.durationDays} days)
            </span>
            <strong>{formatPaise(plan.pricePaise)}</strong>
          </label>
        ))}
      </div>

      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, marginTop: 16 }}>
        Payment reference (optional — e.g. UPI transaction id, "Cash - receipt #1029")
        <input
          type="text"
          value={paymentNote}
          onChange={(e) => setPaymentNote(e.target.value)}
          disabled={busy}
        />
      </label>

      {error ? <p style={{ color: '#b91c1c' }}>{error}</p> : null}

      <div style={{ marginTop: 16 }}>
        <button
          type="button"
          disabled={busy || !selectedPlan}
          onClick={handleRenew}
          style={{ padding: '8px 14px', borderRadius: 8, border: 'none', background: '#0f172a', color: '#fff' }}
        >
          {busy ? 'Renewing…' : 'Confirm renewal'}
        </button>
      </div>
    </div>
  );
}

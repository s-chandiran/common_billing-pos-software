import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../api/client.js';
import {
  cancelRenewalRequest,
  getSubscription,
  submitRenewalRequest,
  type SubscriptionOverview,
} from '../api/pos-api.js';
import { getAccessToken, getRenewalToken } from '../lib/session.js';

function rupees(paise: number): string {
  return `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

/** The deep link opens a UPI app on a phone; on a desktop the VPA and amount below are what the
 *  owner types into their own app. The reference they send back is what the vendor matches. */
function upiLink(vpa: string, payee: string, paise: number): string {
  const params = new URLSearchParams({ pa: vpa, pn: payee, am: (paise / 100).toFixed(2), cu: 'INR', tn: 'Subscription renewal' });
  return `upi://pay?${params.toString()}`;
}

/** Shop Settings → Subscription, and the whole screen an expired pharmacy lands on. Payment is
 *  made outside the app; the vendor confirms it against their bank statement before the licence
 *  is extended, so a submitted request never changes access by itself. */
export function SubscriptionSection() {
  const token = getAccessToken() ?? getRenewalToken() ?? '';
  const [data, setData] = useState<SubscriptionOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [planCode, setPlanCode] = useState('');
  const [reference, setReference] = useState('');
  const [proof, setProof] = useState<File | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await getSubscription(token);
      setData(next);
      setPlanCode((current) => current || next.plans[0]?.code || '');
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load subscription');
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const plan = data?.plans.find((p) => p.code === planCode) ?? null;

  async function handleSubmit() {
    if (!plan) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await submitRenewalRequest(token, plan.code, reference.trim(), proof);
      setReference('');
      setProof(null);
      setNotice('Request sent. Your subscription is extended once the payment is confirmed.');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send the request');
    } finally {
      setBusy(false);
    }
  }

  async function handleCancel(id: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await cancelRenewalRequest(token, id);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not cancel the request');
      await load();
    } finally {
      setBusy(false);
    }
  }

  if (!data) {
    return <div className="settings-section">{error ? <p className="form-error">{error}</p> : <p>Loading…</p>}</div>;
  }

  const lic = data.license;
  const open = data.openRequest;

  return (
    <div className="settings-section">
      <h3 className="settings-section-title">Subscription</h3>
      {lic ? (
        <p className="settings-section-hint">
          {lic.expired
            ? `Your subscription expired on ${new Date(lic.expiresAt).toLocaleDateString()}.`
            : `Your subscription runs until ${new Date(lic.expiresAt).toLocaleDateString()} (${lic.daysRemaining} day${lic.daysRemaining === 1 ? '' : 's'} left).`}{' '}
          Renewing early keeps your remaining days.
        </p>
      ) : null}

      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="form-success">{notice}</p> : null}

      {open ? (
        <div className="settings-card">
          <strong>Waiting for confirmation</strong>
          <p>
            {open.planCode} · {rupees(open.amountPaise)} · reference <code>{open.paymentReference}</code>
          </p>
          <p className="settings-section-hint">
            We check your payment against our bank statement, usually within one working day.
          </p>
          <button type="button" className="ghost" disabled={busy} onClick={() => handleCancel(open.id)}>
            Cancel request
          </button>
        </div>
      ) : !data.upi ? (
        <p className="form-error">Online renewal is not set up yet. Please contact support to renew.</p>
      ) : (
        <div className="settings-card">
          <label>
            Plan
            <select value={planCode} onChange={(e) => setPlanCode(e.target.value)}>
              {data.plans.map((p) => (
                <option key={p.code} value={p.code}>
                  {p.displayName} ({p.durationDays} days) — {rupees(p.pricePaise)}
                </option>
              ))}
            </select>
          </label>

          {plan ? (
            <div style={{ margin: '12px 0' }}>
              <p>
                1. Pay <strong>{rupees(plan.pricePaise)}</strong> by UPI to <strong>{data.upi.payeeName}</strong> —{' '}
                <code>{data.upi.vpa}</code>
              </p>
              <a className="link-button" href={upiLink(data.upi.vpa, data.upi.payeeName, plan.pricePaise)}>
                Open my UPI app
              </a>
              <p style={{ marginTop: 8 }}>2. Enter the UPI transaction reference (UTR) from your payment.</p>
            </div>
          ) : null}

          <label>
            UPI reference (UTR)
            <input
              type="text"
              value={reference}
              maxLength={64}
              onChange={(e) => setReference(e.target.value)}
              placeholder="e.g. 428193746281"
            />
          </label>
          <label>
            Payment screenshot (optional, PNG/JPEG/WEBP/PDF, max 5MB)
            <input type="file" accept="image/png,image/jpeg,image/webp,application/pdf" onChange={(e) => setProof(e.target.files?.[0] ?? null)} />
          </label>
          <button type="button" className="primary" disabled={busy || !plan || reference.trim().length < 6} onClick={handleSubmit}>
            {busy ? 'Sending…' : 'I have paid — send request'}
          </button>
        </div>
      )}

      {data.history.length > 0 ? (
        <>
          <h4>Previous requests</h4>
          <div className="table-wrap">
            <table className="table-card-mobile">
              <thead>
                <tr>
                  <th className="col-center">Date</th>
                  <th>Plan</th>
                  <th className="col-num">Amount</th>
                  <th>Reference</th>
                  <th className="col-center">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.history.map((r) => (
                  <tr key={r.id}>
                    <td className="col-center" data-label="Date">{new Date(r.createdAt).toLocaleDateString()}</td>
                    <td data-label="Plan">{r.planCode}</td>
                    <td className="col-num" data-label="Amount">{rupees(r.amountPaise)}</td>
                    <td data-label="Reference">
                      <code>{r.paymentReference}</code>
                    </td>
                    <td className="col-center" data-label="Status">
                      {r.status}
                      {r.rejectReason ? <div className="settings-section-hint">{r.rejectReason}</div> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
}
